import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { isUtf8Text } from '../src/host/services.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;

const LATIN1 = Buffer.from('caf\xe9 cr\xe8me\n', 'latin1');
const BINARY = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0xff, 0x00]);

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-editor-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  host = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
  await host.handlers['workspace.open']({ path: repo });
});

afterEach(async () => {
  await host.dispose();
  removeTemp(root);
});

describe('isUtf8Text', () => {
  it('accepts UTF-8 text, a BOM included, and rejects a NUL byte or invalid UTF-8', () => {
    expect(isUtf8Text(Buffer.from('plain text, café, ✓\n', 'utf8'))).toBe(true);
    expect(isUtf8Text(Buffer.from('﻿with a BOM\n', 'utf8'))).toBe(true);
    expect(isUtf8Text(Buffer.alloc(0))).toBe(true);
    expect(isUtf8Text(LATIN1)).toBe(false);
    expect(isUtf8Text(BINARY)).toBe(false);
    expect(isUtf8Text(Buffer.from('a\0b', 'utf8'))).toBe(false);
  });
});

describe('ED-01: files that are not UTF-8 text', () => {
  it('are read with notText and never saved over', async () => {
    for (const [name, bytes] of [['latin1.txt', LATIN1], ['image.png', BINARY]] as const) {
      const file = join(repo, name);
      writeFileSync(file, bytes);
      const read = await host.handlers['files.read']({ path: file });
      expect(read.notText).toBe(true);
      await expect(host.handlers['files.write']({ path: file, content: read.content, expectedMtimeMs: read.mtimeMs })).rejects.toMatchObject({
        code: 'not_text',
        message: 'This file is not UTF-8 text, so ADE does not save over it.',
      });
      expect(readFileSync(file).equals(bytes)).toBe(true);
    }
  });

  it('UTF-8 text still reads without the flag and saves, and a new file can be written', async () => {
    const file = join(repo, 'notes.txt');
    writeFileSync(file, 'café\n');
    const read = await host.handlers['files.read']({ path: file });
    expect(read.notText).toBeUndefined();
    expect(await host.handlers['files.write']({ path: file, content: 'crème\n', expectedMtimeMs: read.mtimeMs })).toMatchObject({ ok: true });
    expect(readFileSync(file, 'utf8')).toBe('crème\n');
    // Deleted by the agent while it was open: a save asks first instead of bringing it back.
    const again = await host.handlers['files.read']({ path: file });
    rmSync(file);
    expect(await host.handlers['files.write']({ path: file, content: 'x\n', expectedMtimeMs: again.mtimeMs })).toEqual({ ok: false, conflict: true });
    expect(existsSync(file)).toBe(false);
    expect(await host.handlers['files.write']({ path: join(repo, 'new.txt'), content: 'new\n', expectedMtimeMs: null })).toMatchObject({ ok: true });
  });
});
