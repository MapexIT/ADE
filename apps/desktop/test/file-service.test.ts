import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileService, insideRoot } from '../src/host/services.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let files: FileService;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ade-files-'));
  mkdirSync(join(root, 'repo', '..cache'), { recursive: true });
  writeFileSync(join(root, 'repo', '..env.example'), 'A=1\n');
  writeFileSync(join(root, 'repo', '..cache', 'x.txt'), 'x\n');
  writeFileSync(join(root, 'outside.txt'), 'no\n');
  const repos = { workspaces: { list: () => [{ id: 'w', rootPath: join(root, 'repo') }] }, sessions: { list: () => [] } };
  files = new FileService(repos as never, {} as never);
});
afterEach(() => removeTemp(root));

describe('ED-01 files inside a workspace', () => {
  it('opens files whose names start with two dots, and still refuses paths outside', async () => {
    // Before the fix any relative path starting with ".." counted as outside, so these could not be opened.
    expect((await files.read(join(root, 'repo', '..env.example'))).content).toBe('A=1\n');
    expect((await files.read(join(root, 'repo', '..cache', 'x.txt'))).content).toBe('x\n');
    await expect(files.read(join(root, 'outside.txt'))).rejects.toThrow(/outside every workspace/);
    await expect(files.read(join(root, 'repo', '..', 'outside.txt'))).rejects.toThrow(/outside every workspace/);
  });

  it('refuses a folder (and so a FIFO or a device) instead of reading it (hunt 7)', async () => {
    await expect(files.read(join(root, 'repo', '..cache'))).rejects.toMatchObject({ code: 'not_file' });
  });

  it.skipIf(process.platform !== 'win32')('refuses UNC and device paths before touching them (hunt 7)', async () => {
    for (const p of ['\\\\attacker.invalid\\share\\x.txt', '//attacker.invalid/share/x.txt', '\\\\?\\C:\\x.txt', '\\\\.\\pipe\\x']) {
      await expect(files.read(p)).rejects.toMatchObject({ code: 'forbidden' });
    }
  });

  it('reads a relative path as inside only without a .. segment', () => {
    expect(insideRoot('')).toBe(true);
    expect(insideRoot('..env')).toBe(true);
    expect(insideRoot(`a${sep}b`)).toBe(true);
    expect(insideRoot('..')).toBe(false);
    expect(insideRoot(`..${sep}x`)).toBe(false);
  });
});
