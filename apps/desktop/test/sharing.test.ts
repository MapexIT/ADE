import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseExport, type ImportDecision, type ImportPreview } from '@ade/contracts';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { relativeDir, scrubber } from '../src/host/sharing.ts';
import { removeTemp } from './cleanup.ts';

let root: string;

const GH_TOKEN = `ghp_${'A1b2C3d4'.repeat(5)}`;
const API_KEY = `sk-ant-${'x9Y8z7W6'.repeat(4)}`;

const WORKFLOW = `name: Lint and review
nodes:
  - { id: lint, type: command, run: [node, -e, "require('fs').writeFileSync('ran.txt', 'yes')"] }
  - { id: check, type: gate, question: "Looks right?" }
edges:
  - { from: lint, to: check }
`;

async function makeRepo(name: string) {
  const repo = join(root, name);
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'init'], { cwd: repo });
  return repo;
}

function makeHost(name: string) {
  return createHost({ userData: join(root, `${name}-data`), node: { command: process.execPath, args: [] }, nodeEnv: {}, homeDir: join(root, 'home') });
}

const hosts: Host[] = [];
async function workspace(name: string) {
  const repo = await makeRepo(name);
  const host = makeHost(name);
  hosts.push(host);
  const ws = await host.handlers['workspace.open']({ path: repo });
  // The workspace's own spelling of the folder (Windows can hand out short 8.3 names for the temp folder).
  return { repo: ws.rootPath, host, ws };
}

/** Seeds every kind, with secrets and local paths where a careless exporter would leak them. */
async function seed(host: Host, workspaceId: string, repo: string) {
  mkdirSync(join(repo, '.ade', 'workflows'), { recursive: true });
  writeFileSync(join(repo, '.ade', 'workflows', 'lint.yaml'), WORKFLOW);
  await host.handlers['commands.save']({
    workspaceId,
    commands: [
      { id: 'c1', name: 'Deploy', command: `curl -H "Authorization: token ${GH_TOKEN}" https://example.invalid` },
      { id: 'c2', name: 'Logs', command: `tail -f ${join(repo, 'logs', 'app.log')}` },
    ],
  });
  host.repos.runs.saveUser({ workspaceId, name: 'Web tests', command: ['pnpm', 'test'], cwd: join(repo, 'apps', 'web') });
  await host.handlers['lessons.adopt']({ workspaceId, key: 'manual', lesson: { text: 'Use pnpm, never npm.', route: 'first-prompt', pattern: 'npm *' } });
  host.repos.settings.set(`lessons.${workspaceId}`, [
    ...host.repos.settings.get<object[]>(`lessons.${workspaceId}`, []),
    { id: 'l2', text: `The key is ${API_KEY}`, route: 'first-prompt', pattern: null, enabled: false, occasions: [{ sessionId: 's', agentId: 'fake', ts: '2026-11-30T10:00:00.000Z', origin: 'user', text: 'private sentence' }], createdAt: '2026-11-30T10:00:00.000Z', lastSentAt: null, sent: 4, notFollowed: 1, lastNotFollowedAt: null },
  ]);
  await host.handlers['rules.save']({ workspaceId, rules: [{ id: 'r1', decision: 'allow', kind: 'read', pattern: '*' }] });
  await host.handlers['promptBoard.save']({ workspaceId, boxes: [{ id: 'b1', title: 'Context', text: 'We use React.', x: 10, y: 10, w: 320, h: 200, selected: true }] });
  // Things that must never leave: connector tokens, environment secrets, transcripts.
  host.setCredentials({ github: GH_TOKEN, shortcut: API_KEY, telegram: GH_TOKEN });
  await host.handlers['envSets.save']({ workspaceId, sets: [{ id: 'e1', name: 'Prod', vars: [{ name: 'TOKEN', value: GH_TOKEN, secret: false }] }] });
}

const ALL = ['workflow', 'runConfig', 'command', 'lesson', 'rule', 'promptBox'] as const;
const decide = (p: ImportPreview, pick: (i: ImportPreview['items'][number]) => ImportDecision['resolution']) => p.items.map((i) => ({ index: i.index, resolution: pick(i) }));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ade-share-'));
});

afterEach(async () => {
  for (const h of hosts.splice(0)) await h.dispose();
  removeTemp(root);
});

describe('sharing by export and import (HI-15)', () => {
  it('exports every kind without secrets, tokens, transcripts or local paths', async () => {
    const { host, ws, repo } = await workspace('a');
    await seed(host, ws.id, repo);
    const counts = await host.handlers['sharing.counts']({ workspaceId: ws.id });
    expect(counts).toEqual({ workflow: 1, runConfig: 1, command: 2, lesson: 2, rule: 1, promptBox: 1, skill: 0 });
    const out = await host.handlers['sharing.export']({ workspaceId: ws.id, kinds: [...ALL] });
    expect(out.count).toBe(8);
    expect(out.fileName).toMatch(/^ade-export-\d{4}-\d{2}-\d{2}\.json$/);
    for (const leak of [GH_TOKEN, API_KEY, repo, repo.replace(/\\/g, '/'), root, 'private sentence', 'TOKEN']) expect(out.content).not.toContain(leak);
    expect(out.content).not.toContain('\r');
    const parsed = parseExport(out.content);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const items = parsed.envelope.items;
    expect(items.find((i) => i.kind === 'runConfig')).toEqual({ kind: 'runConfig', name: 'Web tests', command: ['pnpm', 'test'], cwd: 'apps/web' });
    expect(items.find((i) => i.kind === 'command' && i.name === 'Logs')).toMatchObject({ command: expect.stringMatching(/^tail -f \.[\\/]logs[\\/]app\.log$/) });
    expect(items.find((i) => i.kind === 'lesson' && !i.enabled)).toEqual({ kind: 'lesson', text: 'The key is [redacted]', route: 'first-prompt', pattern: null, enabled: false });
    expect(items.find((i) => i.kind === 'workflow')).toMatchObject({ name: 'Lint and review', file: 'lint.yaml' });
  });

  it('round-trips into another workspace and machine, running nothing', async () => {
    const a = await workspace('a');
    await seed(a.host, a.ws.id, a.repo);
    const { content } = await a.host.handlers['sharing.export']({ workspaceId: a.ws.id, kinds: [...ALL] });

    const b = await workspace('b');
    const preview = await b.host.handlers['sharing.preview']({ workspaceId: b.ws.id, content });
    expect(preview.items.every((i) => i.conflict === null)).toBe(true);
    // The preview changes nothing.
    expect(existsSync(join(b.repo, '.ade'))).toBe(false);
    const result = await b.host.handlers['sharing.import']({ workspaceId: b.ws.id, content, decisions: decide(preview, () => 'add') });
    expect(result).toEqual({ added: 8, replaced: 0, skipped: 0 });

    expect(readFileSync(join(b.repo, '.ade', 'workflows', 'lint.yaml'), 'utf8')).toContain('Lint and review');
    expect((await b.host.handlers['workflows.list']({ workspaceId: b.ws.id })).filter((w) => w.source === 'repository').map((w) => w.name)).toEqual(['Lint and review']);
    expect((await b.host.handlers['commands.list']({ workspaceId: b.ws.id })).map((c) => c.name)).toEqual(['Deploy', 'Logs']);
    expect(b.host.repos.runs.configs(b.ws.id).filter((c) => c.source === 'user')).toMatchObject([{ name: 'Web tests', cwd: 'apps/web' }]);
    const lessons = await b.host.handlers['lessons.list']({ workspaceId: b.ws.id });
    expect(lessons.map((l) => [l.text, l.sent, l.occasions.length])).toEqual([['Use pnpm, never npm.', 0, 0], ['The key is [redacted]', 0, 0]]);
    expect(await b.host.handlers['rules.list']({ workspaceId: b.ws.id })).toMatchObject([{ decision: 'allow', kind: 'read', pattern: '*' }]);
    expect(await b.host.handlers['promptBoard.get']({ workspaceId: b.ws.id })).toMatchObject([{ title: 'Context', text: 'We use React.', selected: false }]);

    // Nothing ran: no workflow run, no run history, and the command step's file is not there.
    expect(await b.host.handlers['workflows.runs']({ workspaceId: b.ws.id })).toEqual([]);
    expect(await b.host.handlers['runs.history']({ workspaceId: b.ws.id })).toEqual([]);
    expect(existsSync(join(b.repo, 'ran.txt'))).toBe(false);
    expect((await b.host.handlers['audit.list']({ workspaceId: b.ws.id })).some((e) => e.action === 'sharing.imported')).toBe(true);
  });

  it('resolves conflicts per item: keep both, replace and skip', async () => {
    const { host, ws, repo } = await workspace('a');
    await seed(host, ws.id, repo);
    const { content } = await host.handlers['sharing.export']({ workspaceId: ws.id, kinds: ['workflow', 'command', 'rule', 'lesson'] });
    // The local copies drift from the file.
    await host.handlers['rules.save']({ workspaceId: ws.id, rules: [{ id: 'r1', decision: 'deny', kind: 'read', pattern: '*' }] });
    await host.handlers['commands.save']({ workspaceId: ws.id, commands: [{ id: 'c1', name: 'deploy', command: 'echo local' }, { id: 'c2', name: 'Logs', command: 'echo logs' }] });

    const preview = await host.handlers['sharing.preview']({ workspaceId: ws.id, content });
    expect(preview.items.map((i) => [i.kind, i.name, i.conflict, i.canKeepBoth, i.renamed])).toEqual([
      ['workflow', 'Lint and review', 'Lint and review', true, 'Lint and review (imported)'],
      ['command', 'Deploy', 'deploy', true, 'Deploy (imported)'],
      ['command', 'Logs', 'Logs', true, 'Logs (imported)'],
      ['lesson', 'Use pnpm, never npm.', 'Use pnpm, never npm.', false, null],
      ['lesson', 'The key is [redacted]', null, false, null],
      ['rule', 'Allow read: *', 'Deny read: *', false, null],
    ]);
    const choice: Record<string, ImportDecision['resolution']> = { 'Lint and review': 'keep-both', Deploy: 'replace', Logs: 'skip', 'Use pnpm, never npm.': 'keep-both', 'The key is [redacted]': 'add', 'Allow read: *': 'replace' };
    const result = await host.handlers['sharing.import']({ workspaceId: ws.id, content, decisions: decide(preview, (i) => choice[i.name]!) });
    // Keep both is not offered for a lesson, so that one is skipped rather than duplicated.
    expect(result).toEqual({ added: 2, replaced: 2, skipped: 2 });

    expect(readdirSync(join(repo, '.ade', 'workflows')).sort()).toEqual(['lint-and-review-imported.yaml', 'lint.yaml']);
    expect((await host.handlers['workflows.list']({ workspaceId: ws.id })).filter((w) => w.source === 'repository').map((w) => w.name).sort()).toEqual(['Lint and review', 'Lint and review (imported)']);
    expect(await host.handlers['commands.list']({ workspaceId: ws.id })).toEqual([
      { id: 'c1', name: 'Deploy', command: expect.stringContaining('[redacted]') },
      { id: 'c2', name: 'Logs', command: 'echo logs' },
    ]);
    expect(await host.handlers['rules.list']({ workspaceId: ws.id })).toEqual([{ id: 'r1', decision: 'allow', kind: 'read', pattern: '*' }]);
    expect((await host.handlers['lessons.list']({ workspaceId: ws.id })).map((l) => l.text)).toEqual(['Use pnpm, never npm.', `The key is ${API_KEY}`, 'The key is [redacted]']);

    // A second keep both picks the next free name.
    const again = await host.handlers['sharing.preview']({ workspaceId: ws.id, content });
    expect(again.items[0]!.renamed).toBe('Lint and review (imported 2)');
  });

  it('exports chosen workflows only, templates included, and missing decisions skip', async () => {
    const { host, ws, repo } = await workspace('a');
    await seed(host, ws.id, repo);
    const list = await host.handlers['workflows.list']({ workspaceId: ws.id });
    const template = list.find((w) => w.source === 'template')!;
    const out = await host.handlers['sharing.export']({ workspaceId: ws.id, kinds: ['workflow'], workflowIds: [template.id] });
    expect(out.count).toBe(1);
    expect(out.fileName).toMatch(/^ade-[a-z0-9-]+-\d{4}-\d{2}-\d{2}\.json$/);
    const result = await host.handlers['sharing.import']({ workspaceId: ws.id, content: out.content, decisions: [] });
    expect(result).toEqual({ added: 0, replaced: 0, skipped: 1 });
  });

  it('a file that would pass a limit imports nothing at all', async () => {
    const { host, ws } = await workspace('a');
    const items = [
      { kind: 'lesson', text: 'Use pnpm.', route: 'first-prompt', pattern: null, enabled: true },
      { kind: 'command', name: 'One', command: 'echo one' },
      ...Array.from({ length: 201 }, (_, i) => ({ kind: 'rule', decision: 'allow', toolKind: 'read', pattern: `f${i}` })),
    ];
    const content = JSON.stringify({ format: 'ade-export', version: 1, exportedAt: new Date().toISOString(), items });
    await expect(host.handlers['sharing.import']({ workspaceId: ws.id, content, decisions: items.map((_, index) => ({ index, resolution: 'add' as const })) })).rejects.toThrow(/limit of 200 workspace rules.*Nothing was imported/);
    expect(await host.handlers['commands.list']({ workspaceId: ws.id })).toEqual([]);
  });

  it('refuses invalid files and invalid workflows before changing anything', async () => {
    const { host, ws, repo } = await workspace('a');
    await expect(host.handlers['sharing.preview']({ workspaceId: ws.id, content: '{"format":"other"}' })).rejects.toMatchObject({ code: 'invalid_export', message: 'This file is not an ADE export.' });
    await expect(host.handlers['sharing.preview']({ workspaceId: ws.id, content: '{"format":"ade-export","version":2,"items":[]}' })).rejects.toMatchObject({ message: 'Version 2 is newer than this ADE supports. Update ADE and try again.' });
    const bad = JSON.stringify({ format: 'ade-export', version: 1, exportedAt: new Date().toISOString(), items: [
      { kind: 'command', name: 'Fine', command: 'echo fine' },
      { kind: 'workflow', name: 'Broken', file: 'broken.yaml', definition: { nodes: [{ id: 'Bad Id', type: 'gate' }] } },
    ] });
    await expect(host.handlers['sharing.import']({ workspaceId: ws.id, content: bad, decisions: [{ index: 0, resolution: 'add' }, { index: 1, resolution: 'add' }] })).rejects.toMatchObject({ message: expect.stringContaining('Item 2 ("Broken") cannot be imported. It is not a valid workflow') });
    expect(await host.handlers['commands.list']({ workspaceId: ws.id })).toEqual([]);
    expect(existsSync(join(repo, '.ade'))).toBe(false);
  });
});

describe('sharing helpers', () => {
  it('makes run folders workspace-relative, and never absolute', () => {
    const r = join(root, 'repo');
    expect(relativeDir(r, '.')).toBe('.');
    expect(relativeDir(r, join(r, 'apps', 'web'))).toBe('apps/web');
    expect(relativeDir(r, join(root, 'elsewhere'))).toBe('.');
    expect(relativeDir(r, 'packages/x')).toBe('packages/x');
  });

  it('scrubs both slash styles and secrets in nested values', () => {
    const scrub = scrubber([['C:\\Users\\someone\\repo', '.'], ['C:\\Users\\someone', '~']]);
    expect(scrub({ a: ['C:/Users/someone/repo/x', 'C:\\Users\\someone\\.npmrc', `token=${GH_TOKEN}`], n: 3 })).toEqual({ a: ['./x', '~\\.npmrc', 'token=[redacted]'], n: 3 });
  });
});
