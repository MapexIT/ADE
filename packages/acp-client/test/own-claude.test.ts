import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { bundledClaudeVersion, ownClaude } from '../src/runtimes.ts';

describe('ST-09 which Claude Code runs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ade-own-claude-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'claude.exe');
  writeFileSync(path, '');
  const at = (version: string | null, p = path) => ({ id: 'claude-code' as const, path: p, version });

  it('runs the installed one when it is as new as the shipped one, so its models are the ones on offer', () => {
    expect(ownClaude(at('2.1.355 (Claude Code)'), '2.1.328', {})).toBe(path);
    expect(ownClaude(at('2.1.328 (Claude Code)'), '2.1.328', {})).toBe(path);
  });

  it('keeps the shipped one for an older, unreadable or missing install', () => {
    expect(ownClaude(at('2.1.300 (Claude Code)'), '2.1.328', {})).toBeNull();
    expect(ownClaude(at('unknown'), '2.1.328', {})).toBeNull();
    expect(ownClaude(at(null), '2.1.328', {})).toBeNull();
    expect(ownClaude(null, '2.1.328', {})).toBeNull();
    expect(ownClaude(at('2.1.355'), null, {})).toBeNull();
  });

  it('leaves a path the user set alone, and never names a script behind an npm shim', () => {
    expect(ownClaude(at('2.1.355'), '2.1.328', { CLAUDE_CODE_EXECUTABLE: 'x' })).toBeNull();
    const shim = join(dir, 'claude.cmd');
    writeFileSync(join(dir, 'cli.js'), '');
    writeFileSync(shim, '"%_prog%"  "%dp0%\\cli.js" %*');
    expect(ownClaude(at('2.1.355', shim), '2.1.328', {})).toBeNull();
  });

  it('reads the shipped version from the installed adapter', () => {
    const pkg = createRequire(resolve('apps/desktop/package.json')).resolve('@agentclientprotocol/claude-agent-acp/package.json');
    expect(bundledClaudeVersion(join(dirname(pkg), 'dist', 'index.js'))).toMatch(/^\d+\.\d+\.\d+/);
  });
});
