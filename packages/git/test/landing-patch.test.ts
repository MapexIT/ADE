import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { blobContent, blobsAt, git, keepBlobs, mergeInto, operationInProgress, statusPaths, workingBlobs, writeBlob } from '../src/index.ts';

let root: string;
let repo: string;

async function initRepo(autocrlf: 'true' | 'false') {
  mkdirSync(repo, { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'Test'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  await git(['config', 'core.autocrlf', autocrlf], { cwd: repo });
}

const lines = (...xs: string[]) => xs.join('\n') + '\n';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ade-landing-'));
  repo = join(root, 'repo');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe.each(['true', 'false'] as const)('RV-22 Git helpers with core.autocrlf %s', (autocrlf) => {
  const eol = autocrlf === 'true' ? '\r\n' : '\n';
  const disk = (s: string) => s.replace(/\n/g, eol);

  beforeEach(async () => {
    await initRepo(autocrlf);
    writeFileSync(join(repo, 'a.txt'), disk(lines('1', '2', '3', '4', '5', '6', '7', '8', '9')));
    writeFileSync(join(repo, 'b.txt'), disk('b\n'));
    await git(['add', '-A'], { cwd: repo });
    await git(['commit', '-q', '-m', 'init'], { cwd: repo });
  });

  it('hashes working files the way Git stores them, and reads blobs in a commit', async () => {
    const head = await blobsAt(repo, 'HEAD', ['a.txt', 'b.txt', 'none.txt']);
    const working = await workingBlobs(repo, ['a.txt', 'b.txt', 'none.txt']);
    expect(working.get('a.txt')).toBe(head.get('a.txt'));
    expect(working.get('b.txt')).toBe(head.get('b.txt'));
    expect(working.get('none.txt')).toBeNull();
    expect(head.get('none.txt')).toBeNull();
  });

  it('lists changed, untracked and deleted paths with HEAD and the branch', async () => {
    writeFileSync(join(repo, 'a.txt'), disk(lines('changed')));
    rmSync(join(repo, 'b.txt'));
    mkdirSync(join(repo, 'dir'));
    writeFileSync(join(repo, 'dir', 'new file.txt'), 'n');
    const s = await statusPaths(repo);
    expect(s.branch).toBe('main');
    expect(s.head).toBe((await git(['rev-parse', 'HEAD'], { cwd: repo })).trim());
    expect(s.entries.sort((x, y) => x.path.localeCompare(y.path))).toEqual([
      { path: 'a.txt', exists: true },
      { path: 'b.txt', exists: false },
      { path: 'dir/new file.txt', exists: true },
    ]);
  });

  it('keeps written blobs reachable and puts a file back to one through the filters, without staging', async () => {
    writeFileSync(join(repo, 'a.txt'), disk(lines('1', 'TWO', '3', '4', '5', '6', '7', '8', '9')));
    const after = (await workingBlobs(repo, ['a.txt'], true)).get('a.txt')!;
    const before = (await blobsAt(repo, 'HEAD', ['a.txt'])).get('a.txt')!;
    const kept = await keepBlobs(repo, [{ path: 'after/a.txt', sha: after }, { path: 'before/a.txt', sha: before }], 'ADE landing');
    expect((await blobsAt(repo, kept, ['after/a.txt'])).get('after/a.txt')).toBe(after);
    expect((await blobContent(repo, after))!.toString()).toContain('TWO');

    await writeBlob(repo, 'a.txt', before);
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe(disk(lines('1', '2', '3', '4', '5', '6', '7', '8', '9')));
    await writeBlob(repo, 'a.txt', after);
    expect((await workingBlobs(repo, ['a.txt'])).get('a.txt')).toBe(after);
    await writeBlob(repo, 'new/dir/c.txt', before);
    expect(existsSync(join(repo, 'new', 'dir', 'c.txt'))).toBe(true);
    await writeBlob(repo, 'new/dir/c.txt', null);
    expect(existsSync(join(repo, 'new'))).toBe(false);
    expect(await git(['diff', '--cached', '--name-only'], { cwd: repo })).toBe('');
    await expect(writeBlob(repo, '../outside.txt', before)).rejects.toThrow(/not inside/);
  });

  it('takes one change out of a file that changed since, keeping the other lines, or leaves markers', async () => {
    const before = (await blobsAt(repo, 'HEAD', ['a.txt'])).get('a.txt')!;
    writeFileSync(join(repo, 'a.txt'), disk(lines('1', 'TWO', '3', '4', '5', '6', '7', '8', '9')));
    const after = (await workingBlobs(repo, ['a.txt'], true)).get('a.txt')!;
    // The user edits another line since: reversing keeps their line.
    writeFileSync(join(repo, 'a.txt'), disk(lines('1', 'TWO', '3', '4', '5', '6', '7', '8', 'NINE')));
    expect(await mergeInto(repo, 'a.txt', after, before)).toBe(0);
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe(disk(lines('1', '2', '3', '4', '5', '6', '7', '8', 'NINE')));
    // The user edits the landed line itself: conflict markers, still nothing staged.
    writeFileSync(join(repo, 'a.txt'), disk(lines('1', 'TWO!', '3', '4', '5', '6', '7', '8', '9')));
    expect(await mergeInto(repo, 'a.txt', after, before)).toBe(1);
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toContain('<<<<<<< yours');
    expect(await mergeInto(repo, 'a.txt', null, before)).toBeNull();
    expect(await git(['diff', '--cached', '--name-only'], { cwd: repo })).toBe('');
  });
});

it('RV-22: says when a merge is in progress in the checkout', async () => {
  await initRepo('false');
  writeFileSync(join(repo, 'a.txt'), 'a\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo });
  expect(await operationInProgress(repo)).toBeNull();
  const head = (await git(['rev-parse', 'HEAD'], { cwd: repo })).trim();
  writeFileSync(join(repo, '.git', 'MERGE_HEAD'), `${head}\n`);
  expect(await operationInProgress(repo)).toMatch(/merge is in progress/);
});
