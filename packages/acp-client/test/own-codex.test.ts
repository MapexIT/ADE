import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { bundledCodexVersion, codexModelEnv, codexProgram, openCodeModelEnv, ownCodex } from '../src/runtimes.ts';

const windows = process.platform === 'win32';
const exe = windows ? 'codex.exe' : 'codex';

describe('ST-09 which Codex runs', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ade-own-codex-')));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const file = (...parts: string[]) => {
    const path = join(dir, ...parts);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '');
    return path;
  };
  const at = (version: string | null, path: string) => ({ id: 'codex' as const, path, version });

  // An npm install: the script, the program in the package for this platform, and what npm puts on PATH.
  const pkg = join('node_modules', '@openai', 'codex');
  const script = file(pkg, 'bin', 'codex.js');
  const platformPkg = join(pkg, 'node_modules', '@openai', `codex-${process.platform}-${process.arch}`);
  writeFileSync(file(platformPkg, 'package.json'), '{"name":"@openai/codex"}');
  const program = file(platformPkg, 'vendor', 'some-target', 'bin', exe);
  const onPath = join(dir, windows ? 'codex.cmd' : 'codex');
  if (windows) writeFileSync(onPath, '"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*');
  else {
    chmodSync(script, 0o755);
    symlinkSync(script, onPath);
  }

  it('runs the program behind an npm install that is as new as the shipped one', () => {
    expect(ownCodex(at('codex-cli 0.171.0', onPath), '0.170.0', {})).toBe(program);
    expect(ownCodex(at('codex-cli 0.170.0', onPath), '0.170.0', {})).toBe(program);
  });

  it('runs an install that is a program of its own', () => {
    const own = file('standalone', exe);
    expect(ownCodex(at('codex-cli 0.171.0', own), '0.170.0', {})).toBe(own);
  });

  it('keeps the shipped one for an older, unreadable or missing install, and leaves a path the user set alone', () => {
    expect(ownCodex(at('codex-cli 0.163.0', onPath), '0.170.0', {})).toBeNull();
    expect(ownCodex(at('unknown', onPath), '0.170.0', {})).toBeNull();
    expect(ownCodex(at(null, onPath), '0.170.0', {})).toBeNull();
    expect(ownCodex(null, '0.170.0', {})).toBeNull();
    expect(ownCodex(at('codex-cli 0.171.0', onPath), null, {})).toBeNull();
    expect(ownCodex(at('codex-cli 0.171.0', join(dir, 'gone.cmd')), '0.170.0', {})).toBeNull();
    expect(ownCodex(at('codex-cli 0.171.0', onPath), '0.170.0', { CODEX_PATH: 'x' })).toBeNull();
  });

  it('finds the program in the package itself, or none', () => {
    const older = file('older', 'bin', 'codex.js');
    expect(codexProgram(older, 'linux', 'none')).toBeNull();
    const inside = file('older', 'vendor', 'some-target', 'bin', 'codex');
    expect(codexProgram(older, 'linux', 'none')).toBe(inside);
  });

  it('reads the shipped version and finds the shipped program as the installed adapter lays them out', () => {
    const adapter = createRequire(resolve('apps/desktop/package.json')).resolve('@agentclientprotocol/codex-acp/package.json');
    const entry = join(dirname(adapter), 'dist', 'index.js');
    expect(bundledCodexVersion(entry)).toMatch(/^\d+\.\d+\.\d+/);
    expect(codexProgram(realpathSync(createRequire(entry).resolve('@openai/codex/bin/codex.js')))).toMatch(/codex(\.exe)?$/);
  });
});

describe('ST-09 models the user added, at the start of a CLI', () => {
  const list = [{ id: 'openrouter/a/b', name: 'AB' }, { id: 'plain', name: '' }];

  it('starts Codex on the chosen one and keeps the rest of the configuration the user set', () => {
    expect(codexModelEnv({ list, chosen: null }, {})).toEqual({});
    expect(JSON.parse(codexModelEnv({ list, chosen: 'x' }, { CODEX_CONFIG: '{"model":"y","z":1}' }).CODEX_CONFIG!)).toEqual({ model: 'x', z: 1 });
    expect(codexModelEnv({ list, chosen: 'x' }, { CODEX_CONFIG: 'not json' })).toEqual({});
  });

  it('adds them to the providers of OpenCode, next to what the user configured there', () => {
    const set = { model: 'm', provider: { openrouter: { options: { o: 1 }, models: { c: {} } } } };
    expect(JSON.parse(openCodeModelEnv({ list, chosen: null }, { OPENCODE_CONFIG_CONTENT: JSON.stringify(set) }).OPENCODE_CONFIG_CONTENT!)).toEqual({
      model: 'm',
      provider: { openrouter: { options: { o: 1 }, models: { c: {}, 'a/b': { name: 'AB' } } } },
    });
    expect(openCodeModelEnv({ list, chosen: null }, { OPENCODE_CONFIG_CONTENT: '{ // comment' })).toEqual({});
  });
});
