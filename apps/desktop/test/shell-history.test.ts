import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Runner } from '../src/host/connectors.ts';
import { newestMatching, parseBashHistory, parsePsReadLine, readTail, ShellHistory } from '../src/host/shell-history.ts';

describe("SM-11: the shells' own saved history", () => {
  it('reads PSReadLine history, joining backtick-continued lines', () => {
    expect(parsePsReadLine('﻿git status\r\nGet-ChildItem `\r\n  -Recurse\r\n\r\nls\r\n')).toEqual(['git status', 'Get-ChildItem \n  -Recurse', 'ls']);
  });

  it('reads bash history, leaving out timestamp lines', () => {
    expect(parseBashHistory('#1733312345\nls -la\n\nmake test\n')).toEqual(['ls -la', 'make test']);
  });

  it('lists matches newest first, each once', () => {
    expect(newestMatching(['git pull', 'ls', 'git status', 'git pull'], 'GIT', 10)).toEqual(['git pull', 'git status']);
    expect(newestMatching(['a1', 'a2', 'a3'], 'a', 2)).toEqual(['a3', 'a2']);
  });

  it('asks each PowerShell for its HistorySavePath once, and finds bash history in $HISTFILE', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ade-shellhist-'));
    const ps = join(dir, 'ConsoleHost_history.txt');
    const bash = join(dir, 'bash_history');
    writeFileSync(ps, 'npm run build\r\ngit status\r\n');
    writeFileSync(bash, 'git log\nnpm test\n');
    const run = vi.fn<Runner>(async () => ({ code: 0, stdout: `${ps}\r\n`, stderr: '' }));
    const h = new ShellHistory({ readTail, run, powershells: () => ['powershell'], env: { HISTFILE: bash }, platform: 'win32', home: dir });
    const found = await h.search('git');
    expect(found.map((e) => [e.source, e.command])).toEqual([
      ['powershell', 'git status'],
      ['bash', 'git log'],
    ]);
    expect(found[0]!.runs[0]).toMatchObject({ cwd: null, sessionId: null, exitCode: null });
    await h.search('npm');
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![1]).toEqual(expect.arrayContaining(['-NoProfile', '-NonInteractive']));
    expect(run.mock.calls[0]![1].at(-1)).toContain('(Get-PSReadLineOption).HistorySavePath');
  });

  it("falls back to PSReadLine's default file and ~/.bash_history, and finds nothing in missing files", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ade-shellhist-'));
    const readTailSpy = vi.fn(async (_path: string, _max: number) => null);
    const h = new ShellHistory({ readTail: readTailSpy, run: async () => ({ code: 1, stdout: '', stderr: '' }), powershells: () => ['pwsh'], env: {}, platform: 'linux', home: dir });
    expect(await h.search('')).toEqual([]);
    expect(readTailSpy.mock.calls.map((c) => c[0])).toEqual([join(dir, '.local', 'share', 'powershell', 'PSReadLine', 'ConsoleHost_history.txt'), join(dir, '.bash_history')]);
  });

  it('reads only the end of a long file, from the first whole line', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ade-shellhist-'));
    const f = join(dir, 'h');
    writeFileSync(f, 'first-long-line\nsecond\nthird\n');
    expect((await readTail(f, 12))?.text).toBe('third\n');
    expect(await readTail(join(dir, 'missing'), 10)).toBeNull();
  });
});
