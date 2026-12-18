import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyToCheckout, bringChanges, commitFiles, createWorktree, diffId, diffPatch, discardWorktree, git, ignoredAt, restoreFiles, restoreSnapshot, revParse, runGitOp, snapshot, workingDiffText } from '../src/index.ts';

let root: string;
let repo: string;
let wt: string;
let base: string;

const write = (dir: string, path: string, text: string | Buffer) => {
  mkdirSync(join(dir, path, '..'), { recursive: true });
  writeFileSync(join(dir, path), text);
};
const read = (dir: string, path: string) => readFileSync(join(dir, path), 'utf8');

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-hunt-'));
  repo = join(root, 'repo');
  wt = join(root, 'worktrees', 'one');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  for (const [k, v] of [['user.name', 'Test'], ['user.email', 't@example.invalid'], ['core.autocrlf', 'false']]) await git(['config', k!, v!], { cwd: repo });
  write(repo, 'a.txt', Array.from({ length: 12 }, (_, i) => `line ${i + 1}\n`).join(''));
  write(repo, 'b.txt', 'b\n');
  write(repo, '.gitignore', '.env\ncache/\n');
  write(repo, 'sub/.gitignore', '*.local\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'initial'], { cwd: repo });
  base = await revParse(repo, 'HEAD');
  await createWorktree({ repo, baseCommit: base, branch: 'agent/one', path: wt });
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));

describe("the user's ignored files", () => {
  it('stay when a session changed .gitignore and the snapshot comes back', async () => {
    write(repo, '.env', 'KEY=value\n');
    write(repo, 'cache/x.bin', 'x');
    write(repo, 'sub/my.local', 'mine\n');
    const before = await snapshot(repo, null, 'before', true);
    write(repo, '.gitignore', '# nothing\n');
    write(repo, 'sub/.gitignore', '');
    write(repo, 'new.txt', 'from the agent\n');
    await restoreSnapshot(repo, before, true);
    expect(read(repo, '.env')).toBe('KEY=value\n');
    expect(existsSync(join(repo, 'cache/x.bin'))).toBe(true);
    expect(existsSync(join(repo, 'sub/my.local'))).toBe(true);
    expect(existsSync(join(repo, 'new.txt'))).toBe(false);
    expect(read(repo, '.gitignore')).toBe('.env\ncache/\n');
    expect(await ignoredAt(repo, before, ['.env', 'cache/x.bin', 'sub/my.local', 'my.local', 'new.txt', 'a.txt'])).toEqual(new Set(['.env', 'cache/x.bin', 'sub/my.local']));
  });

  it('stay when single files are put back', async () => {
    write(repo, '.env', 'KEY=value\n');
    const before = await snapshot(repo, null, 'before', true);
    write(repo, '.gitignore', '');
    write(repo, 'new.txt', 'x');
    await restoreFiles(repo, before, ['.gitignore', '.env', 'new.txt']);
    expect(read(repo, '.env')).toBe('KEY=value\n');
    expect(existsSync(join(repo, 'new.txt'))).toBe(false);
  });
});

describe("the user's diff settings", () => {
  it.each([
    ['diff.noprefix', 'true'],
    ['color.ui', 'always'],
    ['diff.mnemonicPrefix', 'true'],
    ['diff.external', 'echo'],
  ])('%s does not change a patch ADE applies', async (key, value) => {
    write(wt, 'sub/deep.txt', 'new\n');
    write(wt, 'a.txt', read(wt, 'a.txt').replace('line 2\n', 'line two\n'));
    const to = await snapshot(wt, null);
    await git(['config', key, value], { cwd: repo });
    expect((await diffPatch(wt, base, to)).toString()).toContain('+++ b/sub/deep.txt');
    await applyToCheckout(wt, repo, base, to, ['a.txt', 'sub/deep.txt']);
    expect(read(repo, 'sub/deep.txt')).toBe('new\n');
    expect(existsSync(join(repo, 'deep.txt'))).toBe(false);
    const other = join(root, 'worktrees', 'two');
    await createWorktree({ repo, baseCommit: base, branch: 'agent/two', path: other });
    await bringChanges(repo, other);
    expect(read(other, 'a.txt')).toContain('line two');
  });
});

describe('files Git cannot take', () => {
  it('a repository with no commit inside the worktree does not stop a checkpoint', async () => {
    mkdirSync(join(wt, 'inner'));
    await git(['init', '-q'], { cwd: join(wt, 'inner') });
    write(wt, 'new.txt', 'x\n');
    const c = await snapshot(wt, null);
    expect((await git(['ls-tree', '-r', '--name-only', c], { cwd: wt })).split('\n')).toContain('new.txt');
  });

  it.runIf(process.platform === 'win32')('a file called nul does not stop a checkpoint or a discard', async () => {
    writeFileSync(`\\\\?\\${join(wt, 'nul')}`, 'oops');
    write(wt, 'new.txt', 'x\n');
    const c = await snapshot(wt, null);
    expect((await git(['ls-tree', '-r', '--name-only', c], { cwd: wt })).split('\n')).toContain('new.txt');
    const patchPath = join(root, 'final.patch');
    await discardWorktree({ repo, worktree: wt, branch: 'agent/one', baseCommit: base, sessionId: 's', patchPath });
    expect(readFileSync(patchPath, 'utf8')).toContain('new.txt');
    expect(existsSync(wt)).toBe(false);
  });

  it('a repository inside the worktree is named and nothing lands', async () => {
    const inner = join(wt, 'inner');
    mkdirSync(inner);
    await git(['init', '-q'], { cwd: inner });
    write(inner, 'x.txt', 'x');
    await git(['add', '-A'], { cwd: inner });
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'x'], { cwd: inner });
    const to = await snapshot(wt, null);
    await expect(applyToCheckout(wt, repo, base, to, ['inner'])).rejects.toThrow(/inner is a Git repository of its own/);
    expect(existsSync(join(repo, 'inner'))).toBe(false);
  });
});

describe('commitFiles', () => {
  it('takes a move and a delete the agent staged itself', async () => {
    await git(['mv', 'a.txt', 'moved.txt'], { cwd: wt });
    await git(['rm', '-q', 'b.txt'], { cwd: wt });
    const c = await commitFiles(wt, ['a.txt', 'moved.txt', 'b.txt'], 'Land', base);
    const names = (await git(['ls-tree', '-r', '--name-only', c], { cwd: wt })).split('\n');
    expect(names).toContain('moved.txt');
    expect(names).not.toContain('a.txt');
    expect(names).not.toContain('b.txt');
  });

  it("gives the agent's own commit when it committed everything", async () => {
    write(wt, 'b.txt', 'changed\n');
    await git(['commit', '-q', '-am', 'by the agent'], { cwd: wt });
    const head = await revParse(wt, 'HEAD');
    expect(await commitFiles(wt, ['b.txt'], 'Land', base)).toBe(head);
  });
});

describe('landing after another session', () => {
  it('merges with changes nobody committed yet, and writes nothing when they clash', async () => {
    write(wt, 'a.txt', read(wt, 'a.txt').replace('line 7\n', 'line seven\n'));
    const to = await snapshot(wt, null);
    write(repo, 'a.txt', read(repo, 'a.txt').replace('line 5\n', 'line five\n'));
    const index = readFileSync(join(repo, '.git', 'index'));
    await applyToCheckout(wt, repo, base, to, ['a.txt']);
    expect(read(repo, 'a.txt')).toContain('line five\nline 6\nline seven\n');
    expect(readFileSync(join(repo, '.git', 'index')).equals(index)).toBe(true);

    write(repo, 'a.txt', read(wt, 'a.txt').replace('line seven', 'line SEVEN'));
    const mine = read(repo, 'a.txt');
    await expect(applyToCheckout(wt, repo, base, to, ['a.txt'])).rejects.toThrow(/changed this file too: a\.txt\. Nothing was applied/);
    expect(read(repo, 'a.txt')).toBe(mine);
  });
});

describe('single lines of a file that is not UTF-8', () => {
  it('are staged and discarded byte for byte', async () => {
    const latin = (s: string) => Buffer.from(s, 'latin1');
    write(repo, 'l.txt', latin('café\none\ntwo\n'));
    await git(['add', 'l.txt'], { cwd: repo });
    await git(['commit', '-q', '-m', 'latin'], { cwd: repo });
    write(repo, 'l.txt', latin('café\nöne\ntwo\nthree é\n'));
    const diff = await workingDiffText(repo, 'l.txt', false);
    const at = diff.split('\n').findIndex((l) => l.startsWith('+three'));
    await runGitOp({ kind: 'lines', path: 'l.txt', action: 'stage', lines: [at], diffId: diffId(diff) }, { cwd: repo });
    expect((await git(['cat-file', 'blob', ':l.txt'], { cwd: repo, binary: true })).equals(latin('café\none\ntwo\nthree é\n'))).toBe(true);
  });
});

describe('many files at once', () => {
  it('lands more paths than a Windows command line holds', async () => {
    const dir = 'a-folder-with-a-rather-long-name/and-one-more-inside-it';
    const files = Array.from({ length: 450 }, (_, i) => `${dir}/a-generated-file-with-a-long-name-${i}.txt`);
    for (const f of files) write(wt, f, `${f}\n`);
    const to = await snapshot(wt, null, 'now');
    expect(await applyToCheckout(wt, repo, base, to, files)).toBe('clean');
    expect(existsSync(join(repo, files[449]!))).toBe(true);
    await commitFiles(wt, files, 'Land many', base);
    expect((await git(['diff', '--name-only', base, 'HEAD'], { cwd: wt })).trim().split('\n')).toHaveLength(450);
  }, 60_000);
});
