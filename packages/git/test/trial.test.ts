import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWorktree, git, keepEditsIn, snapshot, trialPreflight, trialRestore, trialWrite, TrialWriteError } from '../src/index.ts';

let root: string;
let repo: string;
let wt: string;
let base: string;

async function initRepo() {
  mkdirSync(repo, { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'Test'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  await git(['config', 'core.autocrlf', 'false'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  writeFileSync(join(repo, 'keep.txt'), 'keep\n');
  writeFileSync(join(repo, 'crlf.txt'), 'line one\r\nline two\r\n');
  writeFileSync(join(repo, 'gone.txt'), 'the session deletes me\n');
  writeFileSync(join(repo, 'b.txt'), 'one\ntwo\nthree\nfour\nfive\nsix\n');
  writeFileSync(join(repo, '.gitignore'), 'node_modules/\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'initial'], { cwd: repo });
  base = (await git(['rev-parse', 'HEAD'], { cwd: repo })).trim();
}

/** The session's worktree changes README.md, adds new.txt and deletes gone.txt; returns its checkpoint. */
async function sessionChange(extra: Record<string, string> = {}): Promise<string> {
  writeFileSync(join(wt, 'README.md'), '# Demo\nFrom the session\n');
  writeFileSync(join(wt, 'new.txt'), 'new from the session\n');
  unlinkSync(join(wt, 'gone.txt'));
  for (const [p, c] of Object.entries(extra)) {
    mkdirSync(join(wt, p, '..'), { recursive: true });
    writeFileSync(join(wt, p), c);
  }
  return snapshot(wt, null, 'checkpoint');
}

/** HEAD, the branch and the index (entries and file bytes) of the checkout. */
async function invariants() {
  const index = join(repo, '.git', 'index');
  return {
    head: (await git(['rev-parse', 'HEAD'], { cwd: repo })).trim(),
    branch: (await git(['symbolic-ref', 'HEAD'], { cwd: repo })).trim(),
    stage: await git(['ls-files', '--stage'], { cwd: repo }),
    indexBytes: createHash('sha256').update(readFileSync(index)).digest('hex'),
    commits: (await git(['rev-list', '--count', '--branches'], { cwd: repo })).trim(),
  };
}

/** Every non-ignored file of the checkout with its bytes. */
function files(dir: string, names: string[]): Record<string, string | null> {
  return Object.fromEntries(names.map((n) => [n, existsSync(join(dir, n)) ? readFileSync(join(dir, n)).toString('latin1') : null]));
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-trial-'));
  repo = join(root, 'repo');
  wt = join(root, 'worktrees', 'session');
  await initRepo();
  await createWorktree({ repo, baseCommit: base, branch: 'agent/try', path: wt });
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});

describe('RV-26 trial preflight', () => {
  it('writes clean files directly and lists nothing as a conflict', async () => {
    const cp = await sessionChange();
    const plan = await trialPreflight(repo, base, cp);
    expect(plan.files).toEqual([
      { path: 'README.md', change: 'modified' },
      { path: 'gone.txt', change: 'deleted' },
      { path: 'new.txt', change: 'added' },
    ]);
    expect(plan.conflicts).toEqual([]);
    expect(plan.direct).toEqual(['README.md', 'gone.txt', 'new.txt']);
  });

  it("lists files that conflict with the checkout's own uncommitted and untracked changes, and writes nothing", async () => {
    const cp = await sessionChange();
    writeFileSync(join(repo, 'README.md'), '# Mine\n');
    writeFileSync(join(repo, 'new.txt'), 'my own untracked file\n');
    const before = files(repo, ['README.md', 'new.txt', 'gone.txt']);
    const plan = await trialPreflight(repo, base, cp);
    expect(plan.conflicts.map((c) => c.path)).toEqual(['README.md', 'new.txt']);
    expect(plan.conflicts[0]!.reason).toBe('Your checkout has uncommitted changes in this file.');
    expect(plan.direct).toEqual(['gone.txt']);
    expect(files(repo, ['README.md', 'new.txt', 'gone.txt'])).toEqual(before);
  });

  it('applies the patch of a file whose checkout moved on, and refuses one that no longer applies', async () => {
    writeFileSync(join(wt, 'b.txt'), 'ONE\ntwo\nthree\nfour\nfive\nsix\n');
    writeFileSync(join(wt, 'keep.txt'), 'kept by the session\n');
    const cp = await snapshot(wt, null, 'checkpoint');
    writeFileSync(join(repo, 'b.txt'), 'one\ntwo\nthree\nfour\nfive\nSIX\n');
    writeFileSync(join(repo, 'keep.txt'), 'kept by a later commit\n');
    await git(['commit', '-q', '-am', 'later'], { cwd: repo });
    const plan = await trialPreflight(repo, base, cp);
    expect(plan.patched).toEqual(['b.txt']);
    expect(plan.conflicts).toEqual([{ path: 'keep.txt', reason: 'This file changed in your checkout since the session started, and the change does not apply.' }]);
    await trialWrite(repo, base, cp, { ...plan, patched: plan.patched });
    expect(readFileSync(join(repo, 'b.txt'), 'utf8')).toBe('ONE\ntwo\nthree\nfour\nfive\nSIX\n');
  });
  it('patches a file named like a pattern without touching the files the pattern would match', async () => {
    writeFileSync(join(repo, '[ab].txt'), 'one\ntwo\nthree\nfour\nfive\nsix\n');
    writeFileSync(join(repo, 'a.txt'), 'a\n');
    await git(['add', '-A'], { cwd: repo });
    await git(['commit', '-q', '-m', 'pattern names'], { cwd: repo });
    const from = (await git(['rev-parse', 'HEAD'], { cwd: repo })).trim();
    const other = join(root, 'worktrees', 'pattern');
    await createWorktree({ repo, baseCommit: from, branch: 'agent/pattern', path: other });
    writeFileSync(join(other, '[ab].txt'), 'ONE\ntwo\nthree\nfour\nfive\nsix\n');
    writeFileSync(join(other, 'a.txt'), 'A\n');
    const cp = await snapshot(other, null, 'checkpoint');
    writeFileSync(join(repo, '[ab].txt'), 'one\ntwo\nthree\nfour\nfive\nSIX\n');
    await git(['commit', '-q', '-am', 'later'], { cwd: repo });
    const plan = await trialPreflight(repo, from, cp);
    expect(plan.patched).toEqual(['[ab].txt']);
    expect(plan.direct).toEqual(['a.txt']);
    await trialWrite(repo, from, cp, plan);
    expect(readFileSync(join(repo, '[ab].txt'), 'utf8')).toBe('ONE\ntwo\nthree\nfour\nfive\nSIX\n');
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('A\n');
  });
});

describe('RV-26 trial write and restore', () => {
  it('keeps HEAD, the branch and the index as they were, and commits nothing', async () => {
    const cp = await sessionChange();
    const before = await invariants();
    const snap = await snapshot(repo, 'refs/ade/trials/test/snapshot', 'trial snapshot', true);
    const plan = await trialPreflight(repo, base, cp);
    await trialWrite(repo, base, cp, plan);
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe('# Demo\nFrom the session\n');
    expect(existsSync(join(repo, 'gone.txt'))).toBe(false);
    expect(await invariants()).toEqual(before);
    expect(await git(['diff', '--cached', '--name-only'], { cwd: repo })).toBe('');
    const now = await snapshot(repo, null, 'now', true);
    await trialRestore(repo, snap, [...plan.files.map((f) => f.path), ...(await git(['diff', '--name-only', '-z', snap, now], { cwd: repo })).split('\0').filter(Boolean)]);
    expect(await invariants()).toEqual(before);
  });

  it('restores the checkout byte for byte, untracked and deleted files included', async () => {
    const cp = await sessionChange();
    // The checkout's own state before the trial: an untracked file, a deleted tracked file and CRLF bytes.
    writeFileSync(join(repo, 'notes.txt'), 'untracked\r\nnotes\n');
    unlinkSync(join(repo, 'keep.txt'));
    const names = ['README.md', 'keep.txt', 'crlf.txt', 'gone.txt', 'new.txt', 'notes.txt', 'b.txt'];
    const before = files(repo, names);
    const snap = await snapshot(repo, null, 'trial snapshot', true);
    const plan = await trialPreflight(repo, base, cp);
    expect(plan.conflicts).toEqual([]);
    await trialWrite(repo, base, cp, plan);
    expect(files(repo, names)['new.txt']).toBe('new from the session\n');
    const res = await trialRestore(repo, snap, plan.files.map((f) => f.path));
    expect(res.failed).toEqual([]);
    expect(files(repo, names)).toEqual(before);
  });

  it('names the file a write failed on, and the snapshot rolls every written file back', async () => {
    const cp = await sessionChange({ 'blocker/inner.txt': 'cannot be written\n' });
    // The preflight finds nothing in the way...
    const plan = await trialPreflight(repo, base, cp);
    expect(plan.conflicts).toEqual([]);
    // ...then a file appears where the trial needs a folder, so the write of blocker/inner.txt fails on every
    // platform (as a file locked on Windows does), and the user's file is never removed to make room.
    writeFileSync(join(repo, 'blocker'), 'a file, not a folder\n');
    const names = ['README.md', 'gone.txt', 'new.txt', 'blocker'];
    const before = files(repo, names);
    const snap = await snapshot(repo, null, 'trial snapshot', true);
    expect((await trialPreflight(repo, base, cp)).conflicts).toEqual([{ path: 'blocker/inner.txt', reason: 'A file in your checkout is where this path needs a folder.' }]);
    const err = await trialWrite(repo, base, cp, plan).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TrialWriteError);
    expect((err as TrialWriteError).path).toBe('blocker/inner.txt');
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe('# Demo\nFrom the session\n'); // written before the failure
    const res = await trialRestore(repo, snap, plan.files.map((f) => f.path));
    expect(res.failed).toEqual([]);
    expect(files(repo, names)).toEqual(before);
  });
});

describe('RV-26 keeping checkout edits in the session', () => {
  it('writes edits into the worktree when it still has the file as the trial showed it, and refuses otherwise', async () => {
    const cp = await sessionChange();
    const plan = await trialPreflight(repo, base, cp);
    await trialWrite(repo, base, cp, plan);
    const after = await snapshot(repo, null, 'after', false);
    writeFileSync(join(repo, 'keep.txt'), 'edited in the checkout\n');
    writeFileSync(join(repo, 'README.md'), '# Demo\nFrom the session\nAnd from me\n');
    const ok = await keepEditsIn(wt, repo, after, ['keep.txt', 'README.md']);
    expect(ok).toEqual({ written: ['keep.txt', 'README.md'], refused: [] });
    expect(readFileSync(join(wt, 'keep.txt'), 'utf8')).toBe('edited in the checkout\n');
    expect(readFileSync(join(wt, 'README.md'), 'utf8')).toBe('# Demo\nFrom the session\nAnd from me\n');

    writeFileSync(join(wt, 'b.txt'), 'the agent changed this meanwhile\n');
    writeFileSync(join(repo, 'b.txt'), 'and so did I\n');
    const refused = await keepEditsIn(wt, repo, after, ['b.txt']);
    expect(refused).toEqual({ written: [], refused: ['b.txt'] });
    expect(readFileSync(join(wt, 'b.txt'), 'utf8')).toBe('the agent changed this meanwhile\n');
  });
});
