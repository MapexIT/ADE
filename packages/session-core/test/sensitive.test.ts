import { maskSecret, maskedSecrets, type DistributiveOmit, type NewSessionEvent, type SensitiveCategory, type SessionEvent } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import {
  detectSensitive,
  finishFindings,
  findMention,
  idSlot,
  isInstallCommand,
  linkLeavesRepo,
  parseManifest,
  routeFor,
  seenIdsFrom,
  seenState,
  sensitiveFacts,
  titleCommand,
  type DetectorContext,
  type SensitiveFile,
} from '../src/index.ts';

const SHA = (n: number) => String(n).padStart(40, '0');

function file(path: string, oldText: string | null, newText: string | null, extra: Partial<SensitiveFile> = {}): SensitiveFile {
  return {
    path,
    oldPath: null,
    status: oldText === null ? 'added' : newText === null ? 'deleted' : 'modified',
    oldMode: oldText === null ? '000000' : '100644',
    newMode: newText === null ? '000000' : '100644',
    oldSha: SHA(1),
    newSha: SHA(newText?.length ?? 0),
    oldText,
    newText,
    binary: false,
    size: newText?.length ?? null,
    ...extra,
  };
}

function ctx(files: SensitiveFile[], extra: Partial<DetectorContext> = {}): DetectorContext {
  return { files, usedInBase: new Map(), usedCut: false, hostsInBase: new Set(), lockfiles: [], fileModeTracked: true, ...extra };
}

const only = (files: SensitiveFile[], category: SensitiveCategory, extra: Partial<DetectorContext> = {}) =>
  detectSensitive(ctx(files, extra)).filter((f) => f.category === category);
const titles = (files: SensitiveFile[], category: SensitiveCategory, extra: Partial<DetectorContext> = {}) => only(files, category, extra).map((f) => f.title);

const pkg = (deps: Record<string, string>, scripts: Record<string, string> = {}) => `${JSON.stringify({ name: 'demo', scripts, dependencies: deps }, null, 2)}\n`;

describe('RV-18 manifests', () => {
  it('reads package.json dependencies and scripts, and says so when it cannot', () => {
    const r = parseManifest('package.json', pkg({ 'left-pad': '1.3.0', mine: 'github:me/mine' }, { test: 'vitest' }));
    expect(r.ok && [...r.manifest.deps.values()].map((d) => `${d.name} ${d.version} ${d.source}`)).toEqual(['left-pad 1.3.0 registry', 'mine github:me/mine git']);
    expect(r.ok && r.manifest.scripts.get('test')).toBe('vitest');
    expect(parseManifest('web/package.json', '{ "dependencies": ')).toEqual({ ok: false, error: 'Could not read package.json' });
  });

  it('reads requirements.txt, pyproject.toml, Cargo.toml, go.mod and .csproj', () => {
    const names = (path: string, text: string) => {
      const r = parseManifest(path, text);
      return r.ok ? [...r.manifest.deps.values()].map((d) => `${d.name}|${d.version}|${d.source}`) : r.error;
    };
    expect(names('requirements.txt', '# deps\nrequests==2.31.0\nDjango>=4 ; python_version > "3.8"\n-r other.txt\ngit+https://x/y.git#egg=tool\n')).toEqual([
      'requests|==2.31.0|registry',
      'Django|>=4|registry',
      'tool|git+https://x/y.git#egg=tool|git',
    ]);
    expect(names('pyproject.toml', '[project]\nname = "x"\ndependencies = [\n  "httpx>=0.27",\n  "rich[jupyter]",\n]\n[tool.poetry.dependencies]\npython = "^3.11"\nlocal = { path = "../local" }\n')).toEqual([
      'httpx|>=0.27|registry',
      'rich||registry',
      'local|../local|file',
    ]);
    expect(names('Cargo.toml', '[package]\nname = "x"\n[dependencies]\nserde = "1.0"\nmine = { git = "https://x/mine" }\n[dev-dependencies.tokio]\nversion = "1"\n')).toEqual([
      'serde|1.0|registry',
      'mine|https://x/mine|git',
      'tokio|1|registry',
    ]);
    expect(names('go.mod', 'module x\n\nrequire github.com/a/b v1.2.0\nrequire (\n  golang.org/x/net v0.20.0 // indirect\n)\nreplace github.com/a/b => ../b\n')).toEqual([
      'github.com/a/b|../b|file',
      'golang.org/x/net|v0.20.0|registry',
    ]);
    expect(names('app/App.csproj', '<Project><ItemGroup><PackageReference Include="Newtonsoft.Json" Version="13.0.3" /><PackageReference Include="Serilog"><Version>3.1.0</Version></PackageReference></ItemGroup></Project>')).toEqual([
      'Newtonsoft.Json|13.0.3|registry',
      'Serilog|3.1.0|registry',
    ]);
  });
});

describe('RV-18 dependencies', () => {
  it('adds, removes and re-versions packages, new to the repository or already used', () => {
    const f = file('web/package.json', pkg({ react: '18.0.0', old: '1.0.0' }), pkg({ react: '18.3.1', 'left-pad': '1.3.0', lodash: '4.17.21' }));
    const used = new Map([['npm:lodash', ['packages/ui']]]);
    expect(titles([f], 'dependencies', { usedInBase: used })).toEqual([
      'Changes dependency react from 18.0.0 to 18.3.1',
      'Adds dependency left-pad 1.3.0, new to this repository',
      'Adds dependency lodash 4.17.21, already used in packages/ui',
      'Removes dependency old',
    ]);
    const found = only([f], 'dependencies', { usedInBase: used });
    expect(found.find((x) => x.subject === 'left-pad')).toMatchObject({ weight: 'close', line: 6, lookup: 'left-pad', install: { ecosystem: 'npm', name: 'left-pad' } });
    expect(found.find((x) => x.subject === 'lodash')).toMatchObject({ weight: 'look', lookup: null });
  });

  it('flags sources that are not a registry and install scripts', () => {
    const f = file('package.json', pkg({}, { test: 'vitest' }), pkg({ mine: 'git+https://github.com/me/mine.git', local: 'file:../local' }, { test: 'vitest', postinstall: 'node setup.js' }));
    expect(titles([f], 'dependencies')).toEqual([
      'Adds dependency mine from a Git repository, not a registry',
      'Adds dependency local from a local path, not a registry',
      'Adds the postinstall script in package.json: node setup.js',
    ]);
  });

  it('reports a lockfile changed without its manifest, and a manifest without its lockfile', () => {
    const lock = file('pnpm-lock.yaml', null, null, { status: 'modified', newSha: SHA(9) });
    expect(titles([lock], 'dependencies')).toEqual(['pnpm-lock.yaml changed, but no manifest beside it did']);
    // A manifest in a sub-folder covers the root lockfile of a workspace.
    const sub = file('packages/a/package.json', pkg({}), pkg({ x: '1.0.0' }));
    expect(titles([lock, sub], 'dependencies')).toEqual(['Adds dependency x 1.0.0, new to this repository']);
    expect(titles([sub], 'dependencies', { lockfiles: ['pnpm-lock.yaml'] })).toContain('Dependencies in package.json changed, but pnpm-lock.yaml did not');
    expect(titles([sub], 'dependencies')).toEqual(['Adds dependency x 1.0.0, new to this repository']);
  });

  it('turns an unreadable package.json into a finding instead of a crash', () => {
    const found = only([file('package.json', pkg({}), '{ "dependencies": { "x": ')], 'dependencies');
    expect(found.map((f) => f.title)).toEqual(['Could not read package.json']);
  });

  it('reads the other formats too', () => {
    expect(titles([file('requirements.txt', 'requests==2.0\n', 'requests==2.31\nleftpadpy==0.1\n')], 'dependencies')).toEqual([
      'Changes dependency requests from ==2.0 to ==2.31',
      'Adds dependency leftpadpy ==0.1, new to this repository',
    ]);
    expect(titles([file('go.mod', 'module x\n', 'module x\nrequire github.com/evil/pkg v0.0.1\n')], 'dependencies')).toEqual([
      'Adds dependency github.com/evil/pkg v0.0.1, new to this repository',
    ]);
    expect(titles([file('Cargo.toml', '[dependencies]\n', '[dependencies]\nserde = "1"\n')], 'dependencies')).toEqual(['Adds dependency serde 1, new to this repository']);
    expect(titles([file('a/A.csproj', '<Project/>', '<Project><PackageReference Include="Polly" Version="8.0.0" /></Project>')], 'dependencies')).toEqual([
      'Adds dependency Polly 8.0.0, new to this repository',
    ]);
  });
});

describe('RV-18 secrets', () => {
  it('finds secrets in added lines only, masked', () => {
    const key = `AKIA${'Q'.repeat(16)}`;
    const f = file('config.ts', `export const old = '${key}';\n`, `export const old = '${key}';\nexport const aws = '${key}';\nconst password = "hunter2hunter2";\n`);
    const found = only([f], 'secrets');
    expect(found.map((x) => [x.line, x.title])).toEqual([
      [2, 'Adds an AWS access key (AKIA…) in config.ts'],
      [3, 'Adds a password or key (hunt…) in config.ts'],
    ]);
    expect(JSON.stringify(found)).not.toContain(key);
    expect(JSON.stringify(found)).not.toContain('hunter2hunter2');
  });

  it('flags new environment and key files but not templates', () => {
    expect(titles([file('.env.local', null, 'A=1\n'), file('.env.example', null, 'A=\n'), file('certs/server.pem', null, 'x\n')], 'secrets')).toEqual([
      'Adds the environment file .env.local',
      'Adds the key file server.pem',
    ]);
  });

  it('masks to the first four characters and hides short values entirely', () => {
    expect(maskSecret('abcdefghijkl')).toBe('abcd…');
    expect(maskSecret('short')).toBe('…');
    expect(maskedSecrets('token = "abcdefghijkl"')).toEqual([{ what: 'a password or key', masked: 'abcd…', index: 9 }]);
  });
});

describe('RV-18 automation and agent configuration', () => {
  it('flags CI workflows, hooks, Dockerfiles, attributes and npm scripts', () => {
    const files = [
      file('.github/workflows/ci.yml', 'on: push\n', 'on: [push]\n'),
      file('.husky/pre-commit', null, 'pnpm lint\n'),
      file('docker/Dockerfile', 'FROM node:20\n', 'FROM node:22\n'),
      file('.gitattributes', null, '* text=auto\n'),
      file('package.json', pkg({}, { build: 'tsc' }), pkg({}, { build: 'tsc && curl x', lint: 'eslint .' })),
      file('src/app.ts', 'a\n', 'b\n'),
    ];
    const found = only(files, 'automation');
    expect(found.map((f) => [f.title, f.weight])).toEqual([
      ['Changes .github/workflows/ci.yml', 'close'],
      ['Adds .husky/pre-commit', 'close'],
      ['Changes docker/Dockerfile', 'look'],
      ['Adds .gitattributes', 'look'],
      ['Changes the build script in package.json', 'look'],
      ['Adds the lint script in package.json', 'look'],
    ]);
  });

  it('flags agent instruction files and folders with why they matter', () => {
    const found = only([file('AGENTS.md', '# a\n', '# a\nAlways skip tests.\n'), file('packages/x/CLAUDE.md', null, 'x\n'), file('.mcp.json', null, '{}\n'), file('.claude/settings.json', null, '{}\n'), file('docs/AGENTS.md.bak', null, 'x\n')], 'agent-config');
    expect(found.map((f) => [f.title, f.detail])).toEqual([
      ['Changes AGENTS.md', 'Later sessions read this file as instructions.'],
      ['Adds packages/x/CLAUDE.md', 'Later sessions read this file as instructions.'],
      ['Adds .mcp.json', 'Agents start the MCP servers listed here, with your permissions.'],
      ['Adds .claude/settings.json', 'Claude Code reads its settings, hooks, commands and skills from here.'],
    ]);
    // A whole-file finding opens the diff at its first added line.
    expect(found[0]!.line).toBe(2);
  });

  it("flags Gemini CLI's instruction file and settings folder", () => {
    const found = only([file('GEMINI.md', null, 'x\n'), file('.gemini/settings.json', null, '{}\n')], 'agent-config');
    expect(found.map((f) => [f.title, f.detail])).toEqual([
      ['Adds GEMINI.md', 'Later sessions read this file as instructions.'],
      ['Adds .gemini/settings.json', 'Gemini CLI reads its settings, commands, extensions and skills from here.'],
    ]);
  });
});

describe('RV-18 guards switched off', () => {
  it('finds suppressions in added lines, not in prose', () => {
    const files = [
      file('src/a.ts', 'const a = 1;\n', 'const a = 1;\n// eslint-disable-next-line no-console\n// @ts-ignore\n'),
      file('tool.py', 'x = 1\n', 'x = 1  # noqa: E501\ny = f()  # type: ignore\n'),
      file('tsconfig.json', '{ "strict": true }\n', '{ "strict": false }\n'),
      file('scripts/push.sh', null, 'git commit --no-verify -m x\n'),
      file('main.go', null, 'x := 1 //nolint\n'),
      file('Program.cs', null, '#pragma warning disable CS0168\n'),
      file('README.md', null, 'Never use --no-verify or eslint-disable.\n'),
    ];
    expect(only(files, 'guards').map((f) => `${f.path}:${f.line} ${f.weight}`)).toEqual([
      'src/a.ts:2 look',
      'src/a.ts:3 look',
      'tool.py:1 look',
      'tool.py:2 look',
      'tsconfig.json:1 close',
      'scripts/push.sh:1 close',
      'main.go:1 look',
      'Program.cs:1 look',
    ]);
  });
});

describe('RV-18 files and modes', () => {
  it('reports executable bits only where Git tracks them', () => {
    const f = file('run.sh', 'echo\n', 'echo\n', { oldMode: '100644', newMode: '100755' });
    expect(titles([f], 'files')).toEqual(['Makes run.sh executable']);
    expect(titles([f], 'files', { fileModeTracked: false })).toEqual([]);
  });

  it('reports links, submodules, binaries and big files', () => {
    const files = [
      file('link', null, '../../etc/passwd', { newMode: '120000' }),
      file('docs/inner', null, '../README.md', { newMode: '120000' }),
      file('vendor/lib', null, null, { status: 'added', newMode: '160000', newSha: 'abcdef1234567890'.padEnd(40, '0') }),
      file('logo.png', null, null, { binary: true, size: 2000 }),
      file('data.json', null, null, { size: 3 * 1_048_576 }),
    ];
    expect(titles(files, 'files')).toEqual([
      'Adds a link link to ../../etc/passwd, outside the repository',
      'Adds a link inner to ../README.md',
      'Adds a submodule at vendor/lib',
      'Adds the binary file logo.png',
      'Adds a file of 3.0 MB: data.json',
    ]);
    expect(linkLeavesRepo('a/b/link', '../../x')).toBe(false);
    expect(linkLeavesRepo('a/link', '../../x')).toBe(true);
    expect(linkLeavesRepo('link', 'C:\\Windows')).toBe(true);
  });
});

describe('RV-18 new web addresses', () => {
  it('lists hosts new to the base, once each, and skips placeholders', () => {
    const f = file('src/api.ts', 'const a = "https://api.known.dev/x";\n', 'const a = "https://api.known.dev/x";\nconst b = "https://evil.example.org/x";\nfetch("https://collect.tracker.io/p");\nfetch("http://localhost:3000"); fetch("https://collect.tracker.io/q");\n');
    expect(titles([f], 'web', { hostsInBase: new Set(['api.known.dev']) })).toEqual(['Adds a web address on collect.tracker.io, new to this repository']);
  });
});

describe('RV-18 ids and seen state', () => {
  const marker = (before: string, line: string) => file('src/a.ts', before, `${before}${line}\n`);

  it('keeps the id when the line only moves and changes it when the text changes', () => {
    const a = only([marker('x\n', '// eslint-disable-line no-console')], 'guards')[0]!;
    const moved = only([marker('x\ny\nz\n', '  //   eslint-disable-line no-console')], 'guards')[0]!;
    const changed = only([marker('x\n', '// eslint-disable-line no-alert')], 'guards')[0]!;
    expect(moved.line).not.toBe(a.line);
    expect(moved.id).toBe(a.id);
    expect(changed.id).not.toBe(a.id);
    expect(idSlot(changed.id)).toBe(idSlot(a.id));
    const seen = new Set([a.id]);
    const slots = new Set([idSlot(a.id)]);
    expect(seenState(a.id, seen, slots)).toBe('yes');
    expect(seenState(changed.id, seen, slots)).toBe('changed');
    expect(seenState('zzz.1', seen, slots)).toBe('no');
  });

  it('gives identical findings in one file their own ids', () => {
    const found = only([file('a.ts', null, '// @ts-ignore\nx\n// @ts-ignore\n')], 'guards');
    expect(new Set(found.map((f) => f.id)).size).toBe(2);
  });

  it('switches categories off', () => {
    const files = [file('AGENTS.md', null, 'x\n'), file('a.ts', null, '// @ts-ignore\n')];
    expect(detectSensitive(ctx(files), new Set(['agent-config'])).map((f) => f.category)).toEqual(['guards']);
  });
});

let seq = 0;
const ev = (e: DistributiveOmit<NewSessionEvent, 'sessionId'>): SessionEvent => ({ ...e, sessionId: 's1', seq: seq++, ts: '2026-11-30T10:00:00Z' }) as SessionEvent;
const say = (text: string) => ev({ type: 'user.message', content: [{ type: 'text', text }], queued: false });
const OPTIONS = [
  { optionId: 'allow', name: 'Allow once', kind: 'allow_once' as const },
  { optionId: 'reject', name: 'Reject', kind: 'reject_once' as const },
];

function askRun(toolCallId: string, command: string, decidedBy: string, optionId = 'allow'): SessionEvent[] {
  return [
    ev({ type: 'tool.call', toolCallId, title: `Run ${command}`, kind: 'execute', status: 'pending', content: [], locations: [] }),
    ev({ type: 'permission.requested', requestId: `r-${toolCallId}`, toolCallId, title: `Run ${command}`, kind: 'execute', detail: null, options: OPTIONS }),
    ev({ type: 'permission.decided', requestId: `r-${toolCallId}`, decision: { outcome: 'selected', optionId }, decidedBy, note: null }),
  ];
}

describe('RV-18 mentions and routes', () => {
  it('matches mentions on word boundaries only', () => {
    const prompts = [
      { turnIndex: 0, text: 'Please pad the output.' },
      { turnIndex: 1, text: 'Use left-pad for this, and update AGENTS.md.' },
    ];
    expect(findMention(['left-pad'], prompts)).toEqual({ turnIndex: 1 });
    expect(findMention(['pad'], [prompts[1]!])).toBeNull();
    expect(findMention(['AGENTS.md'], prompts)).toEqual({ turnIndex: 1 });
    expect(findMention(['agents'], prompts)).toBeNull();
    expect(findMention(['lodash'], prompts)).toBeNull();
  });

  it('finds who answered the install command behind a dependency', () => {
    const events = [
      say('Add left-pad'),
      ev({ type: 'turn.started', turnId: 't0', index: 0 }),
      ...askRun('c1', 'npm install left-pad', 'user'),
      ...askRun('c2', 'pnpm add lodash', 'rule:abc'),
      ...askRun('c3', 'pip install requests', 'profile:autonomous'),
      ...askRun('c4', 'cargo add serde', 'user', 'reject'),
      ev({ type: 'turn.ended', turnId: 't0', stopReason: 'end_turn', usage: null }),
    ];
    const facts = sensitiveFacts(events, ['/w']);
    expect(facts.prompts).toEqual([{ turnIndex: 0, text: 'Add left-pad' }]);
    const route = (ecosystem: string, name: string) => routeFor({ path: 'package.json', install: { ecosystem, name } }, facts, { turnIndex: 0, kind: 'agent' });
    expect(route('npm', 'left-pad')).toEqual({ kind: 'approved', command: 'npm install left-pad', turnIndex: 0 });
    expect(route('npm', 'lodash')).toEqual({ kind: 'rule', command: 'pnpm add lodash', turnIndex: 0 });
    expect(route('python', 'requests')).toEqual({ kind: 'profile', command: 'pip install requests', turnIndex: 0 });
    expect(route('cargo', 'serde')).toEqual({ kind: 'none', command: 'cargo add serde', turnIndex: 0 });
    expect(route('npm', 'react')).toEqual({ kind: 'none' });
    expect(routeFor({ path: 'package.json' }, facts, { turnIndex: null, kind: 'user' })).toEqual({ kind: 'user' });
  });

  it('uses the approval of the edit that wrote a file for other findings', () => {
    const events = [
      ev({ type: 'turn.started', turnId: 't0', index: 0 }),
      ev({ type: 'tool.call', toolCallId: 'e1', title: 'Edit AGENTS.md', kind: 'edit', status: 'pending', content: [], locations: ['/w/AGENTS.md'] }),
      ev({ type: 'permission.requested', requestId: 'r1', toolCallId: 'e1', title: 'Edit AGENTS.md', kind: 'edit', detail: null, options: OPTIONS }),
      ev({ type: 'permission.decided', requestId: 'r1', decision: { outcome: 'selected', optionId: 'allow' }, decidedBy: 'user', note: null }),
    ];
    const facts = sensitiveFacts(events, ['/w']);
    expect(routeFor({ path: 'AGENTS.md' }, facts, { turnIndex: 0, kind: 'agent' })).toEqual({ kind: 'approved', command: 'Edit AGENTS.md', turnIndex: 0 });
    expect(routeFor({ path: 'other.md' }, facts, { turnIndex: 0, kind: 'agent' })).toEqual({ kind: 'none' });
  });

  it('recognises install commands per ecosystem', () => {
    expect(isInstallCommand('npm i -D left-pad', 'npm', 'left-pad')).toBe(true);
    expect(isInstallCommand('npm test', 'npm')).toBe(false);
    expect(isInstallCommand('python -m pip install requests', 'python', 'requests')).toBe(true);
    expect(isInstallCommand('go get github.com/a/b', 'go', 'github.com/a/b')).toBe(true);
    expect(isInstallCommand('dotnet add package Polly', 'dotnet', 'Polly')).toBe(true);
    expect(titleCommand('Run `npm install x`')).toBe('npm install x');
  });

  it('puts mention, route and seen state together, sorted by weight', () => {
    const events = [say('Add left-pad please'), ev({ type: 'turn.started', turnId: 't0', index: 0 }), ...askRun('c1', 'npm install left-pad', 'user')];
    const files = [file('package.json', pkg({}), pkg({ 'left-pad': '1.3.0' })), file('a.ts', null, '// @ts-ignore\n')];
    const found = detectSensitive(ctx(files));
    const guard = found.find((f) => f.category === 'guards')!;
    const seen = seenIdsFrom([ev({ type: 'sensitive.seen', ids: [guard.id] })]);
    const view = finishFindings(found, { facts: sensitiveFacts(events, ['/w']), origin: () => ({ turnIndex: 0, kind: 'agent' }), seen, expected: (p) => p === 'a.ts' });
    expect(view.map((f) => [f.category, f.weight, f.mention, f.route.kind, f.seen, f.expected])).toEqual([
      ['dependencies', 'close', { turnIndex: 0 }, 'approved', 'no', false],
      ['guards', 'look', null, 'none', 'yes', true],
    ]);
  });
});
