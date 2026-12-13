import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  applyToCheckout,
  blobContent,
  blobSizes,
  bringChanges,
  changedBlobs,
  changedEntries,
  changedFiles,
  checkpointRef,
  commitFiles,
  createWorktree,
  discardWorktree,
  fileAt,
  git,
  ignoredPaths,
  isGitRepo,
  presentInCommit,
  restorePaths,
  restoreSnapshot,
  revParse,
  slugify,
  snapshot,
  tracksFileMode,
  treePaths,
  treeSizes,
} from '../src/index.ts';

const ID = { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.invalid' };

let root: string;
let repo: string;
let wt: string;

async function initRepo() {
  mkdirSync(repo, { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'Test'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  await git(['config', 'core.autocrlf', 'false'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  writeFileSync(join(repo, 'keep.txt'), 'keep\n');
  writeFileSync(join(repo, 'crlf.txt'), 'line one\r\nline two\r\n');
  writeFileSync(join(repo, '.gitignore'), 'node_modules/\n');
  writeFileSync(join(repo, 'image.bin'), Buffer.from([0, 1, 2, 3, 0, 255]));
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'initial'], { cwd: repo, env: ID });
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-git-'));
  repo = join(root, 'repo');
  wt = join(root, 'worktrees', 'demo', 'session-1');
  await initRepo();
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});

async function newWorktree() {
  const base = await revParse(repo, 'HEAD');
  await createWorktree({ repo, baseCommit: base, branch: 'agent/session-1', path: wt });
  return base;
}

describe('ignoredPaths (RV-16)', () => {
  it('lists the ignored paths, including one with spaces', async () => {
    writeFileSync(join(repo, '.gitignore'), 'node_modules/\n*.log\nmy dir/\n');
    expect(await ignoredPaths(repo, ['node_modules/a.js', 'src/a.ts', 'debug.log', 'my dir/x y.txt'])).toEqual(['node_modules/a.js', 'debug.log', 'my dir/x y.txt']);
  });

  it('returns nothing when none is ignored (exit 1) or the list is empty', async () => {
    expect(await ignoredPaths(repo, ['src/a.ts', 'keep.txt'])).toEqual([]);
    expect(await ignoredPaths(repo, [])).toEqual([]);
  });
});

describe('worktrees', () => {
  it('creates a worktree on a new branch outside the repository', async () => {
    const base = await newWorktree();
    expect(await isGitRepo(wt)).toBe(true);
    expect(await revParse(wt, 'HEAD')).toBe(base);
    expect((await git(['branch', '--list', 'agent/session-1'], { cwd: repo })).trim()).toContain('agent/session-1');
  });

  it('brings uncommitted and untracked changes from the checkout', async () => {
    writeFileSync(join(repo, 'keep.txt'), 'changed\n');
    writeFileSync(join(repo, 'new.txt'), 'untracked\n');
    await newWorktree();
    const res = await bringChanges(repo, wt);
    expect(readFileSync(join(wt, 'keep.txt'), 'utf8')).toBe('changed\n');
    expect(readFileSync(join(wt, 'new.txt'), 'utf8')).toBe('untracked\n');
    expect(res.files.sort()).toEqual(['keep.txt', 'new.txt']);
  });

  it('slugifies titles for branch names', () => {
    expect(slugify('Fix login redirect!')).toBe('fix-login-redirect');
    expect(slugify('***')).toBe('session');
  });

  it('keeps accented words whole', () => {
    expect(slugify('Título')).toBe('titulo');
    expect(slugify('Crème brûlée für Ångström')).toBe('creme-brulee-fur-angstrom');
    expect(slugify('Ｆｕｌｌ width')).toBe('full-width');
  });
});

describe('checkpoints and diffs', () => {
  it('snapshots without touching the branch or the index, and diffs per turn', async () => {
    const base = await newWorktree();
    const start0 = await snapshot(wt, checkpointRef('s1', 0));
    writeFileSync(join(wt, 'a.txt'), 'a\n');
    const end0 = await snapshot(wt, checkpointRef('s1', 1));
    writeFileSync(join(wt, 'b.txt'), 'b\n');
    rmSync(join(wt, 'keep.txt'));
    const end1 = await snapshot(wt, checkpointRef('s1', 2));

    expect(await revParse(wt, 'HEAD')).toBe(base);
    expect((await git(['status', '--porcelain'], { cwd: wt })).trim()).not.toBe('');
    expect((await git(['diff', '--cached', '--name-only'], { cwd: wt })).trim()).toBe('');
    expect(await revParse(repo, checkpointRef('s1', 2))).toBe(end1);

    const turn0 = await changedFiles(wt, start0, end0);
    expect(turn0.map((c) => [c.path, c.status])).toEqual([['a.txt', 'added']]);
    const turn1 = await changedFiles(wt, end0, end1);
    expect(turn1.map((c) => [c.path, c.status]).sort()).toEqual([
      ['b.txt', 'added'],
      ['keep.txt', 'deleted'],
    ]);
    const all = await changedFiles(wt, base, end1);
    expect(all.map((c) => c.path).sort()).toEqual(['a.txt', 'b.txt', 'keep.txt']);
  });

  it('sees a same-size edit made in the same second as the index was written (racy clean)', async () => {
    // Git re-reads a file whose size and times match its index entry only when the entry is at least as new
    // as the index file. The snapshot works on a copy of the index, so the copy must keep the original's time.
    await git(['config', 'core.trustctime', 'false'], { cwd: repo });
    const past = new Date('2020-01-01T00:00:00Z');
    const readme = join(repo, 'README.md');
    utimesSync(readme, past, past);
    await git(['update-index', '--refresh'], { cwd: repo });
    writeFileSync(readme, '# Agnt\n');
    utimesSync(readme, past, past);
    utimesSync(join(repo, '.git', 'index'), past, past);
    const c = await snapshot(repo, null);
    expect((await fileAt(repo, c, 'README.md'))?.toString('utf8')).toBe('# Agnt\n');
  });

  it('ignores ignored files in snapshots', async () => {
    await newWorktree();
    mkdirSync(join(wt, 'node_modules'));
    writeFileSync(join(wt, 'node_modules', 'x.js'), 'x');
    const c = await snapshot(wt, null);
    expect(await fileAt(wt, c, 'node_modules/x.js')).toBeNull();
  });

  it('reports renames and binary files', async () => {
    const base = await newWorktree();
    await git(['mv', 'README.md', 'DOCS.md'], { cwd: wt });
    writeFileSync(join(wt, 'image.bin'), Buffer.from([0, 9, 9, 9, 0]));
    const c = await snapshot(wt, null);
    const changes = await changedFiles(wt, base, c);
    expect(changes.find((x) => x.path === 'DOCS.md')).toMatchObject({ status: 'renamed', oldPath: 'README.md' });
    expect(changes.find((x) => x.path === 'image.bin')?.status).toBe('binary');
  });

  it('counts the lines of a file whose name holds a tab', async () => {
    const base = await revParse(repo, 'HEAD');
    const blob = (await git(['hash-object', '-w', '--stdin'], { cwd: repo, input: 'one\ntwo\n' })).trim();
    // Only in the index and the commit: Windows cannot hold such a name on disk, Linux can.
    await git(['-c', 'core.protectNTFS=false', 'update-index', '--add', '--cacheinfo', `100644,${blob},a\tb.txt`], { cwd: repo });
    await git(['-c', 'core.protectNTFS=false', 'commit', '-q', '-m', 'tab'], { cwd: repo, env: ID });
    const changes = await changedFiles(repo, base, 'HEAD');
    expect(changes).toEqual([expect.objectContaining({ path: 'a\tb.txt', status: 'added', additions: 2, deletions: 0 })]);
  });

  it('undoes a turn, including deleting files the checkpoint lacks and keeping CRLF', async () => {
    await newWorktree();
    const turn1End = await snapshot(wt, null);
    writeFileSync(join(wt, 'crlf.txt'), 'replaced\n');
    writeFileSync(join(wt, 'added-later.txt'), 'x');
    rmSync(join(wt, 'keep.txt'));
    await restoreSnapshot(wt, turn1End);
    expect(readFileSync(join(wt, 'crlf.txt'), 'utf8')).toBe('line one\r\nline two\r\n');
    expect(existsSync(join(wt, 'added-later.txt'))).toBe(false);
    expect(readFileSync(join(wt, 'keep.txt'), 'utf8')).toBe('keep\n');
  });
});

describe('restorePaths (CN-10)', () => {
  it('puts back only the named paths, deletes ones the checkpoint lacks and keeps the index', async () => {
    await newWorktree();
    mkdirSync(join(wt, 'a'), { recursive: true });
    writeFileSync(join(wt, 'a', 'one.txt'), 'one\n');
    const start = await snapshot(wt, null);
    writeFileSync(join(wt, 'keep.txt'), 'changed\n');
    writeFileSync(join(wt, 'a', 'one.txt'), 'changed\n');
    mkdirSync(join(wt, 'b', 'deep'), { recursive: true });
    writeFileSync(join(wt, 'b', 'deep', 'two.txt'), 'new\n');
    rmSync(join(wt, 'crlf.txt'));

    const out = await restorePaths(wt, start, ['keep.txt', 'b/deep/two.txt', 'crlf.txt', '../escape.txt']);
    expect(out.restored).toEqual(['keep.txt', 'b/deep/two.txt', 'crlf.txt']);
    expect(out.failed.map((f) => f.path)).toEqual(['../escape.txt']);
    expect(readFileSync(join(wt, 'keep.txt'), 'utf8')).toBe('keep\n');
    expect(readFileSync(join(wt, 'crlf.txt'), 'utf8')).toBe('line one\r\nline two\r\n');
    expect(existsSync(join(wt, 'b'))).toBe(false);
    expect(readFileSync(join(wt, 'a', 'one.txt'), 'utf8')).toBe('changed\n');
    expect((await git(['diff', '--cached', '--name-only'], { cwd: wt })).trim()).toBe('');
  });

  it('puts back a file named in another case when Git ignores case, instead of deleting it', async () => {
    await newWorktree();
    await git(['config', 'core.ignorecase', 'true'], { cwd: repo });
    mkdirSync(join(wt, 'src'));
    writeFileSync(join(wt, 'src', 'a.ts'), 'start\n');
    const start = await snapshot(wt, null);
    writeFileSync(join(wt, 'src', 'a.ts'), 'changed\n');
    // An agent reported the file as `Src/A.ts`; on Windows that is the same file.
    const out = await restorePaths(wt, start, ['Src/A.ts']);
    expect(out).toEqual({ restored: ['Src/A.ts'], failed: [] });
    expect(readFileSync(join(wt, 'src', 'a.ts'), 'utf8')).toBe('start\n');
  });

  it('refuses an unknown commit without deleting anything', async () => {
    await newWorktree();
    await expect(restorePaths(wt, '0000000000000000000000000000000000000000', ['keep.txt'])).rejects.toThrow();
    expect(existsSync(join(wt, 'keep.txt'))).toBe(true);
  });
});

describe('review fingerprints', () => {
  const FINGERPRINT = /^[0-7]{6} [0-7]{6} [0-9a-f]{40,64} [0-9a-f]{40,64}$/;

  it('identifies added, modified, deleted, renamed and binary files by both sides of their diff', async () => {
    const base = await newWorktree();
    writeFileSync(join(wt, 'added.txt'), 'new\n');
    writeFileSync(join(wt, 'keep.txt'), 'changed\n');
    rmSync(join(wt, 'crlf.txt'));
    await git(['mv', 'README.md', 'DOCS.md'], { cwd: wt });
    writeFileSync(join(wt, 'image.bin'), Buffer.from([0, 9, 9, 9, 0]));
    const c = await snapshot(wt, null);
    const blobs = await changedBlobs(wt, base, c);
    // Keys match changedFiles exactly, including the new path of a rename.
    expect([...blobs.keys()].sort()).toEqual((await changedFiles(wt, base, c)).map((f) => f.path).sort());
    expect(blobs.has('DOCS.md')).toBe(true);
    expect(blobs.has('README.md')).toBe(false);
    for (const value of blobs.values()) expect(value).toMatch(FINGERPRINT);

    const [, , addedOld, addedNew] = blobs.get('added.txt')!.split(' ');
    expect(addedOld).toMatch(/^0+$/);
    expect((await blobContent(wt, addedNew!))?.toString('utf8')).toBe('new\n');
    const [, , deletedOld, deletedNew] = blobs.get('crlf.txt')!.split(' ');
    expect(deletedNew).toMatch(/^0+$/);
    expect((await blobContent(wt, deletedOld!))?.toString('utf8')).toBe('line one\r\nline two\r\n');
    const [, , renameOld, renameNew] = blobs.get('DOCS.md')!.split(' ');
    expect(renameOld).toBe(renameNew);
    expect((await blobContent(wt, blobs.get('keep.txt')!.split(' ')[3]!))?.toString('utf8')).toBe('changed\n');
  });

  it('is stable for unchanged content and changes when either side changes', async () => {
    const base = await newWorktree();
    writeFileSync(join(wt, 'keep.txt'), 'one\n');
    const first = await changedBlobs(wt, base, await snapshot(wt, null));
    const again = await changedBlobs(wt, base, await snapshot(wt, null));
    expect(again.get('keep.txt')).toBe(first.get('keep.txt'));
    writeFileSync(join(wt, 'keep.txt'), 'two\n');
    const second = await changedBlobs(wt, base, await snapshot(wt, null));
    expect(second.get('keep.txt')).not.toBe(first.get('keep.txt'));
    writeFileSync(join(wt, 'keep.txt'), 'one\n');
    const back = await snapshot(wt, null);
    expect((await changedBlobs(wt, base, back)).get('keep.txt')).toBe(first.get('keep.txt'));
    // A moved base (as after a rebase) changes the old side.
    const otherBase = await snapshot(repo, null);
    writeFileSync(join(repo, 'keep.txt'), 'moved\n');
    const movedBase = await snapshot(repo, null);
    expect(otherBase).not.toBe(movedBase);
    expect((await changedBlobs(wt, movedBase, back)).get('keep.txt')).not.toBe(first.get('keep.txt'));
  });

  it('notices a mode-only change', async () => {
    const base = await newWorktree();
    // Linux trusts the file's own permission bits (core.fileMode); Windows only has the index bit.
    chmodSync(join(wt, 'keep.txt'), 0o755);
    await git(['update-index', '--chmod=+x', 'keep.txt'], { cwd: wt });
    const blobs = await changedBlobs(wt, base, await snapshot(wt, null));
    expect(blobs.get('keep.txt')?.split(' ').slice(0, 2)).toEqual(['100644', '100755']);
  });

  it('reads blobs, and returns null for the zero id or an unknown blob', async () => {
    await newWorktree();
    const sha = (await git(['rev-parse', 'HEAD:keep.txt'], { cwd: wt })).trim();
    expect((await blobContent(wt, sha))?.toString('utf8')).toBe('keep\n');
    expect(await blobContent(wt, '0'.repeat(40))).toBeNull();
    expect(await blobContent(wt, 'f'.repeat(40))).toBeNull();
  });
});

describe('landing', () => {
  it('applies selected files to the checkout as uncommitted changes', async () => {
    const base = await newWorktree();
    writeFileSync(join(wt, 'one.txt'), 'one\n');
    writeFileSync(join(wt, 'two.txt'), 'two\n');
    const c = await snapshot(wt, null);
    await applyToCheckout(wt, repo, base, c, ['one.txt']);
    expect(readFileSync(join(repo, 'one.txt'), 'utf8')).toBe('one\n');
    expect(existsSync(join(repo, 'two.txt'))).toBe(false);
    expect(await revParse(repo, 'HEAD')).toBe(base);
  });

  it('commits selected files on the session branch', async () => {
    const base = await newWorktree();
    writeFileSync(join(wt, 'one.txt'), 'one\n');
    writeFileSync(join(wt, 'two.txt'), 'two\n');
    const head = await commitFiles(wt, ['one.txt'], 'Land one file');
    expect(head).not.toBe(base);
    expect(await revParse(repo, 'agent/session-1')).toBe(head);
    expect((await git(['status', '--porcelain'], { cwd: wt })).trim()).toBe('?? two.txt');
  });

  it('discards a session and keeps the final patch', async () => {
    const base = await newWorktree();
    await snapshot(wt, checkpointRef('s1', 0));
    writeFileSync(join(wt, 'gone.txt'), 'bye\n');
    const patchPath = join(root, 'patches', 's1.patch');
    const saved = await discardWorktree({ repo, worktree: wt, branch: 'agent/session-1', baseCommit: base, sessionId: 's1', patchPath });
    expect(saved).toBe(patchPath);
    expect(readFileSync(patchPath, 'utf8')).toContain('gone.txt');
    expect(existsSync(wt)).toBe(false);
    expect((await git(['branch', '--list', 'agent/session-1'], { cwd: repo })).trim()).toBe('');
    expect((await git(['for-each-ref', 'refs/ade/'], { cwd: repo })).trim()).toBe('');
  });

  it('RV-07: a three-way apply that would conflict is refused with the checkout and index untouched', async () => {
    const base = await newWorktree();
    writeFileSync(join(wt, 'keep.txt'), 'theirs\n');
    writeFileSync(join(wt, 'README.md'), '# Demo from the agent\n');
    const c = await snapshot(wt, null);
    // The checkout moved on: keep.txt changed in a commit, and README.md has a staged change of its own.
    writeFileSync(join(repo, 'keep.txt'), 'mine\n');
    await git(['commit', '-q', '-am', 'mine'], { cwd: repo, env: ID });
    writeFileSync(join(repo, 'other.txt'), 'staged\n');
    await git(['add', 'other.txt'], { cwd: repo });
    const indexPath = join(repo, '.git', 'index');
    const before = { index: readFileSync(indexPath), keep: readFileSync(join(repo, 'keep.txt')), readme: readFileSync(join(repo, 'README.md')) };
    await expect(applyToCheckout(wt, repo, base, c, ['keep.txt', 'README.md'])).rejects.toThrow('Your checkout changed this file too: keep.txt. Nothing was applied.');
    expect(readFileSync(indexPath).equals(before.index)).toBe(true);
    expect(readFileSync(join(repo, 'keep.txt')).equals(before.keep)).toBe(true);
    expect(readFileSync(join(repo, 'README.md')).equals(before.readme)).toBe(true);
    expect((await git(['ls-files', '-u'], { cwd: repo })).trim()).toBe('');
  });

  it('RV-07: a three-way apply that merges cleanly still lands', async () => {
    const lines = (change: Record<number, string>) => Array.from({ length: 12 }, (_, i) => change[i] ?? `line ${i}`).join('\n') + '\n';
    writeFileSync(join(repo, 'long.txt'), lines({}));
    await git(['add', 'long.txt'], { cwd: repo });
    await git(['commit', '-q', '-m', 'long'], { cwd: repo, env: ID });
    const base = await newWorktree();
    writeFileSync(join(wt, 'long.txt'), lines({ 10: 'agent' }));
    const c = await snapshot(wt, null);
    writeFileSync(join(repo, 'long.txt'), lines({ 8: 'mine' }));
    await git(['commit', '-q', '-am', 'mine'], { cwd: repo, env: ID });
    // Line 8 is in the patch's context, so a plain apply fails; the three-way merge keeps both changes.
    expect(await applyToCheckout(wt, repo, base, c, ['long.txt'])).toBe('three-way');
    expect(readFileSync(join(repo, 'long.txt'), 'utf8')).toBe(lines({ 8: 'mine', 10: 'agent' }));
  });

  it('RV-07: an uncommitted change in the checkout is named and nothing is applied', async () => {
    const base = await newWorktree();
    writeFileSync(join(wt, 'keep.txt'), 'theirs\n');
    writeFileSync(join(wt, 'README.md'), '# Demo from the agent\n');
    const c = await snapshot(wt, null);
    writeFileSync(join(repo, 'keep.txt'), 'mine, not committed\n');
    await expect(applyToCheckout(wt, repo, base, c, ['keep.txt', 'README.md'])).rejects.toThrow('Your checkout changed this file too: keep.txt. Nothing was applied.');
    expect(readFileSync(join(repo, 'keep.txt'), 'utf8')).toBe('mine, not committed\n');
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe('# Demo\n');
  });

  it('RV-07: a file name with glob characters selects only that file', async () => {
    const base = await newWorktree();
    writeFileSync(join(wt, 'a.txt'), 'a\n');
    writeFileSync(join(wt, '[ab].txt'), 'glob\n');
    const c = await snapshot(wt, null);
    await applyToCheckout(wt, repo, base, c, ['[ab].txt']);
    expect(readFileSync(join(repo, '[ab].txt'), 'utf8')).toBe('glob\n');
    expect(existsSync(join(repo, 'a.txt'))).toBe(false);
    await commitFiles(wt, ['[ab].txt'], 'Land the odd name');
    expect((await git(['ls-tree', '-r', '--name-only', 'agent/session-1'], { cwd: repo })).split('\n')).not.toContain('a.txt');
    expect((await git(['status', '--porcelain'], { cwd: wt })).trim()).toBe('?? a.txt');
  });

  it('RV-08: a separate repository with no commit is copied beside the patch, and the rest is in the patch', async () => {
    const base = await newWorktree();
    writeFileSync(join(wt, 'work.txt'), 'my work\n');
    mkdirSync(join(wt, 'vendor', 'lib'), { recursive: true });
    await git(['init', '-q'], { cwd: join(wt, 'vendor', 'lib') });
    writeFileSync(join(wt, 'vendor', 'lib', 'untracked.txt'), 'nested\n');
    const patchPath = join(root, 'patches', 's1.patch');
    const saved = await discardWorktree({ repo, worktree: wt, branch: 'agent/session-1', baseCommit: base, sessionId: 's1', patchPath });
    expect(saved).toBe(patchPath);
    const patch = readFileSync(patchPath, 'utf8');
    expect(patch).toContain('work.txt');
    expect(patch).toContain('separate Git repositories');
    expect(patch).toContain('  vendor/lib');
    expect(patch).not.toContain('untracked.txt');
    expect(readFileSync(join(root, 'patches', 's1-repos', 'vendor', 'lib', 'untracked.txt'), 'utf8')).toBe('nested\n');
    expect(existsSync(join(root, 'patches', 's1-repos', 'vendor', 'lib', '.git'))).toBe(true);
    expect(existsSync(wt)).toBe(false);
    // The note at the top does not stop the patch from applying.
    await git(['apply', '--check', patchPath], { cwd: repo });
  });

  it('RV-08: discarding a worktree that is already gone removes the rest without a patch', async () => {
    const base = await newWorktree();
    rmSync(wt, { recursive: true, force: true });
    const saved = await discardWorktree({ repo, worktree: wt, branch: 'agent/session-1', baseCommit: base, sessionId: 's1', patchPath: join(root, 'patches', 's1.patch') });
    expect(saved).toBeNull();
    expect((await git(['branch', '--list', 'agent/session-1'], { cwd: repo })).trim()).toBe('');
  });

  it.skipIf(process.platform !== 'win32')('RV-08: a locked file stops the discard before anything is removed', async () => {
    const base = await newWorktree();
    writeFileSync(join(wt, 'work.txt'), 'my work\n');
    const locked = join(wt, 'locked.txt');
    writeFileSync(locked, 'locked\n');
    const holder = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', `$f = [IO.File]::Open($env:ADE_LOCKED, 'Open', 'Read', 'None'); Write-Output locked; Start-Sleep -Seconds 60; $f.Close()`],
      { env: { ...process.env, ADE_LOCKED: locked }, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    try {
      await new Promise<void>((done, fail) => {
        holder.stdout.on('data', () => done());
        holder.on('exit', () => fail(new Error('the lock holder exited')));
      });
      const patchPath = join(root, 'patches', 's1.patch');
      const trash = join(root, 'trash');
      await expect(discardWorktree({ repo, worktree: wt, branch: 'agent/session-1', baseCommit: base, sessionId: 's1', patchPath, trashDir: trash })).rejects.toThrow(/could not read locked\.txt/);
      expect(readFileSync(join(wt, 'work.txt'), 'utf8')).toBe('my work\n');
      expect(existsSync(locked)).toBe(true);
      expect(existsSync(trash)).toBe(false);
      expect((await git(['branch', '--list', 'agent/session-1'], { cwd: repo })).trim()).not.toBe('');
    } finally {
      holder.kill();
      await new Promise((done) => (holder.exitCode !== null ? done(null) : holder.on('exit', done)));
    }
  }, 30_000);

  it('RV-08: discarding again finishes a worktree an earlier discard left half removed, and keeps its patch', async () => {
    const base = await newWorktree();
    writeFileSync(join(wt, 'left.txt'), 'left behind\n');
    const patchPath = join(root, 'patches', 's1.patch');
    mkdirSync(join(root, 'patches'));
    writeFileSync(patchPath, 'the patch the first discard kept\n');
    // What `git worktree remove --force` leaves when it stops on a file it cannot delete: the record is gone, and
    // so is the worktree's `.git`, but other files are still there.
    rmSync(join(wt, '.git'));
    await git(['worktree', 'prune'], { cwd: repo });
    const saved = await discardWorktree({ repo, worktree: wt, branch: 'agent/session-1', baseCommit: base, sessionId: 's1', patchPath });
    expect(saved).toBe(patchPath);
    expect(readFileSync(patchPath, 'utf8')).toBe('the patch the first discard kept\n');
    expect(existsSync(wt)).toBe(false);
    expect((await git(['branch', '--list', 'agent/session-1'], { cwd: repo })).trim()).toBe('');
  });

  it.skipIf(process.platform !== 'win32')('RV-08: a file nothing can delete stops the discard in words, and a second discard finishes it', async () => {
    const base = await newWorktree();
    writeFileSync(join(wt, 'work.txt'), 'my work\n');
    const held = join(wt, 'held.txt');
    writeFileSync(held, 'held\n');
    // Readable, so the patch is kept, but neither deletable nor movable while the holder runs.
    const holder = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', `$f = [IO.File]::Open($env:ADE_HELD, 'Open', 'Read', 'Read'); Write-Output held; Start-Sleep -Seconds 60; $f.Close()`],
      { env: { ...process.env, ADE_HELD: held }, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const patchPath = join(root, 'patches', 's1.patch');
    const trash = join(root, 'trash');
    try {
      await new Promise<void>((done, fail) => {
        holder.stdout.on('data', () => done());
        holder.on('exit', () => fail(new Error('the holder exited')));
      });
      await expect(discardWorktree({ repo, worktree: wt, branch: 'agent/session-1', baseCommit: base, sessionId: 's1', patchPath, trashDir: trash })).rejects.toThrow(/could not delete everything in .*Close the program/);
      expect(readFileSync(patchPath, 'utf8')).toContain('my work');
    } finally {
      holder.kill();
      await new Promise((done) => (holder.exitCode !== null ? done(null) : holder.on('exit', done)));
    }
    const saved = await discardWorktree({ repo, worktree: wt, branch: 'agent/session-1', baseCommit: base, sessionId: 's1', patchPath, trashDir: trash });
    expect(saved).toBe(patchPath);
    expect(readFileSync(patchPath, 'utf8')).toContain('my work');
    expect(existsSync(wt)).toBe(false);
    expect((await git(['branch', '--list', 'agent/session-1'], { cwd: repo })).trim()).toBe('');
  }, 60_000);

  it('PL-13: with a trash folder, moves the worktree aside and Git forgets it', async () => {
    const base = await newWorktree();
    await snapshot(wt, checkpointRef('s1', 0));
    await snapshot(wt, checkpointRef('s1', 1));
    writeFileSync(join(wt, 'gone.txt'), 'bye\n');
    const trash = join(root, 'trash');
    let moved: string | null = null;
    const saved = await discardWorktree({
      repo,
      worktree: wt,
      branch: 'agent/session-1',
      baseCommit: base,
      sessionId: 's1',
      patchPath: join(root, 'patches', 's1.patch'),
      trashDir: trash,
      onTrashed: (m) => (moved = m),
    });
    expect(saved).not.toBeNull();
    expect(existsSync(wt)).toBe(false);
    expect(moved).not.toBeNull();
    expect(existsSync(join(moved!, 'gone.txt'))).toBe(true);
    expect(await git(['worktree', 'list', '--porcelain'], { cwd: repo })).not.toContain('session-1');
    expect((await git(['branch', '--list', 'agent/session-1'], { cwd: repo })).trim()).toBe('');
    expect((await git(['for-each-ref', 'refs/ade/'], { cwd: repo })).trim()).toBe('');
  });
});

describe('sensitive-change helpers (RV-18)', () => {
  it('lists changed files with both modes, renames with their old path', async () => {
    const base = await newWorktree();
    await git(['mv', 'README.md', 'DOCS.md'], { cwd: wt });
    writeFileSync(join(wt, 'added.txt'), 'new\n');
    rmSync(join(wt, 'crlf.txt'));
    const now = await snapshot(wt, null);
    const entries = await changedEntries(wt, base, now);
    const by = new Map(entries.map((e) => [e.path, e]));
    expect(by.get('DOCS.md')).toMatchObject({ oldPath: 'README.md', status: 'R', oldMode: '100644', newMode: '100644' });
    expect(by.get('added.txt')).toMatchObject({ oldPath: null, status: 'A', oldMode: '000000', newMode: '100644' });
    expect(by.get('added.txt')!.oldSha).toMatch(/^0+$/);
    expect(by.get('crlf.txt')).toMatchObject({ status: 'D', newMode: '000000' });
    const sizes = await blobSizes(wt, entries.map((e) => e.newSha));
    expect(sizes.get(by.get('added.txt')!.newSha)).toBe(4);
    expect(sizes.size).toBe(2);
  });

  it('reports an executable bit, and says whether Git tracks file modes', async () => {
    const base = await newWorktree();
    await git(['config', 'core.fileMode', 'true'], { cwd: wt });
    expect(await tracksFileMode(wt)).toBe(true);
    // Set the bit in the index the way Git records it on every platform.
    await git(['update-index', '--chmod=+x', 'keep.txt'], { cwd: wt });
    const tree = (await git(['write-tree'], { cwd: wt })).trim();
    const now = (await git(['commit-tree', tree, '-p', base, '-m', 'x'], { cwd: wt, env: ID })).trim();
    expect((await changedEntries(wt, base, now)).find((e) => e.path === 'keep.txt')).toMatchObject({ oldMode: '100644', newMode: '100755' });
    await git(['config', 'core.fileMode', 'false'], { cwd: wt });
    expect(await tracksFileMode(wt)).toBe(false);
  });

  it('lists a commit’s files and finds which words appear in it', async () => {
    const base = await revParse(repo, 'HEAD');
    expect((await treePaths(repo, base)).sort()).toEqual(['.gitignore', 'README.md', 'crlf.txt', 'image.bin', 'keep.txt']);
    writeFileSync(join(repo, 'urls.txt'), 'see https://Docs.Known.dev/x\n');
    await git(['add', '-A'], { cwd: repo });
    await git(['commit', '-q', '-m', 'urls'], { cwd: repo, env: ID });
    const head = await revParse(repo, 'HEAD');
    expect(await presentInCommit(repo, head, ['docs.known.dev', 'evil.example.org'])).toEqual(new Set(['docs.known.dev']));
    expect(await presentInCommit(repo, head, ['nothing.here'])).toEqual(new Set());
    expect(await presentInCommit(repo, head, [])).toEqual(new Set());
  });

  it('PL-15: lists every blob of a commit with its size', async () => {
    mkdirSync(join(repo, 'deep dir', 'sub'), { recursive: true });
    writeFileSync(join(repo, 'deep dir', 'sub', 'ten.txt'), '0123456789');
    await git(['add', '-A'], { cwd: repo });
    await git(['commit', '-q', '-m', 'sizes'], { cwd: repo, env: ID });
    const sizes = await treeSizes(repo, await revParse(repo, 'HEAD'));
    expect(sizes.map((s) => s.path).sort()).toEqual((await treePaths(repo, 'HEAD')).sort());
    expect(sizes.find((s) => s.path === 'deep dir/sub/ten.txt')).toEqual({ path: 'deep dir/sub/ten.txt', bytes: 10 });
    expect(sizes.find((s) => s.path === 'README.md')!.bytes).toBe(7);
  });
});
