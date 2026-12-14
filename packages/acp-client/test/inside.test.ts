import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { insideRoot, isWithin } from '../src/inside.ts';

let base: string;
let root: string;
let outside: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'ade-inside-'));
  root = join(base, 'worktree');
  outside = join(base, 'outside');
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(outside, 'secret.txt'), 'x');
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

/** A folder link: a junction on Windows (no privilege needed), a symbolic link elsewhere. */
const linkFolder = (target: string, at: string) => symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir');

describe('isWithin', () => {
  it('accepts the root and paths under it, including names that start with two dots', () => {
    expect(isWithin(root, root)).toBe(true);
    expect(isWithin(root, join(root, 'src', 'a.ts'))).toBe(true);
    expect(isWithin(root, join(root, '..notes'))).toBe(true);
    expect(isWithin(root, join(root, '..', 'outside'))).toBe(false);
    expect(isWithin(root, outside)).toBe(false);
  });
});

describe('insideRoot', () => {
  it('resolves relative and absolute paths inside the worktree', async () => {
    expect(await insideRoot(root, 'src/a.ts')).toBe(join(root, 'src', 'a.ts'));
    expect(await insideRoot(root, join(root, 'new', 'deep', 'b.ts'))).toBe(join(root, 'new', 'deep', 'b.ts'));
    expect(await insideRoot(root, '..notes')).toBe(join(root, '..notes'));
  });

  it('refuses paths that climb out with ..', async () => {
    expect(await insideRoot(root, '../outside/secret.txt')).toBeNull();
    expect(await insideRoot(root, join(outside, 'secret.txt'))).toBeNull();
  });

  it('refuses a path through a folder link that points out of the worktree', async () => {
    linkFolder(outside, join(root, 'escape'));
    expect(await insideRoot(root, 'escape/secret.txt')).toBeNull();
    expect(await insideRoot(root, 'escape/new-file.txt')).toBeNull();
    expect(await insideRoot(root, 'escape/new/deep.txt')).toBeNull();
  });

  it('accepts a link that stays inside the worktree', async () => {
    linkFolder(join(root, 'src'), join(root, 'alias'));
    expect(await insideRoot(root, 'alias/a.ts')).toBe(join(root, 'alias', 'a.ts'));
  });

  it('refuses a dangling link, since writing through it would create its target outside', async () => {
    linkFolder(join(outside, 'not-yet'), join(root, 'dangling'));
    expect(await insideRoot(root, 'dangling')).toBeNull();
    expect(await insideRoot(root, 'dangling/x.txt')).toBeNull();
  });

  it('skips the file system when told to (a remote folder)', async () => {
    linkFolder(outside, join(root, 'escape'));
    expect(await insideRoot(root, 'escape/secret.txt', false)).toBe(join(root, 'escape', 'secret.txt'));
    expect(await insideRoot(root, '../x', false)).toBeNull();
  });
});
