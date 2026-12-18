import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_AGENT_READ, readAgentFile } from '../src/acp-session.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ade-read-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('fs/read_text_file (hunt 7)', () => {
  it('reads a regular file, whole or by lines', async () => {
    writeFileSync(join(dir, 'a.txt'), 'one\ntwo\nthree\n');
    expect(await readAgentFile(join(dir, 'a.txt'), 'a.txt')).toBe('one\ntwo\nthree\n');
    expect(await readAgentFile(join(dir, 'a.txt'), 'a.txt', 2, 1)).toBe('two');
  });

  it('refuses a folder and a file over the limit', async () => {
    mkdirSync(join(dir, 'sub'));
    await expect(readAgentFile(join(dir, 'sub'), 'sub')).rejects.toThrow(/not a regular file/);
    writeFileSync(join(dir, 'big.bin'), '');
    truncateSync(join(dir, 'big.bin'), MAX_AGENT_READ + 1);
    await expect(readAgentFile(join(dir, 'big.bin'), 'big.bin')).rejects.toThrow(/larger than 5 MB/);
  });

  it.skipIf(process.platform === 'win32')('refuses a FIFO instead of blocking on it', async () => {
    execFileSync('mkfifo', [join(dir, 'pipe')], { windowsHide: true });
    await expect(readAgentFile(join(dir, 'pipe'), 'pipe')).rejects.toThrow(/not a regular file/);
  });
});
