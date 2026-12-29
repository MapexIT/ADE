import { dirname, join, resolve, sep } from 'node:path';
import { lstat, rm, rmdir, stat, tempDir } from './fs.ts';
import { PATCH_FLAGS, RAW_CONFIG, rawEnv, statusPaths, workingBlobs, blobsAt, writeBlob, type BlobId } from './repo.ts';
import { git, GitError } from './runner.ts';

/**
 * RV-26 Try in checkout: the Git side. A trial writes a session's changes (from its base commit to a checkpoint)
 * into the user's checkout as working-tree changes only: no command here touches HEAD, the branch or the checkout's
 * index (every index used is a temporary one), and nothing is committed on a branch. The checkout's state before a
 * trial is a raw snapshot (`snapshot(..., raw = true)`), which `trialRestore` puts back byte for byte.
 */

export type TrialFileChange = 'added' | 'modified' | 'deleted';

export interface TrialPlanFile {
  path: string;
  change: TrialFileChange;
}

export interface TrialPlan {
  /** Every file the change touches, sorted by path. */
  files: TrialPlanFile[];
  /** Files that cannot be written without mixing with the checkout's own changes. A trial with any is refused. */
  conflicts: { path: string; reason: string }[];
  /** Files whose working copy is exactly the session's base: written as the checkpoint has them. */
  direct: string[];
  /** Files whose working copy is clean but differs from the session's base (HEAD moved): the file's patch applies. */
  patched: string[];
}

/** A file the trial could not write; the caller rolls the checkout back to its snapshot. */
export class TrialWriteError extends Error {
  readonly path: string;
  constructor(path: string, message: string) {
    super(`Could not write ${path}: ${message}`);
    this.name = 'TrialWriteError';
    this.path = path;
  }
}

interface RawEntry {
  path: string;
  change: TrialFileChange;
  fromMode: string;
  toMode: string;
  fromBlob: BlobId;
  toBlob: BlobId;
}

const NULL_SHA = /^0+$/;

/** `git diff --raw --no-renames` between two commits: every path with its modes and blobs. */
async function rawDiff(cwd: string, from: string, to: string): Promise<RawEntry[]> {
  const tokens = (await git(['diff', '--raw', '--no-renames', '--no-abbrev', '-z', from, to], { cwd })).split('\0');
  const out: RawEntry[] = [];
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const meta = tokens[i]!;
    const path = tokens[i + 1]!;
    if (!meta.startsWith(':') || !path) continue;
    const [fromMode = '', toMode = '', fromSha = '', toSha = '', status = ''] = meta.slice(1).split(' ');
    out.push({
      path,
      change: status.startsWith('A') ? 'added' : status.startsWith('D') ? 'deleted' : 'modified',
      fromMode,
      toMode,
      fromBlob: NULL_SHA.test(fromSha) ? null : fromSha,
      toBlob: NULL_SHA.test(toSha) ? null : toSha,
    });
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** The files changed between two commits, as a trial lists them (no renames: a rename is a delete and an add). */
export async function trialChanges(cwd: string, from: string, to: string): Promise<TrialPlanFile[]> {
  return (await rawDiff(cwd, from, to)).map(({ path, change }) => ({ path, change }));
}

/**
 * The files changed between two commits with the content each has at `to`: `<mode>:<blob id>`, or `deleted`. Two
 * listings of the same file agree exactly when its bytes and mode did not change in between (RV-26 Throw away).
 */
export async function trialChangesWithHash(cwd: string, from: string, to: string): Promise<(TrialPlanFile & { hash: string })[]> {
  return (await rawDiff(cwd, from, to)).map(({ path, change, toMode, toBlob }) => ({ path, change, hash: toBlob ? `${toMode}:${toBlob}` : 'deleted' }));
}

async function filePatch(cwd: string, from: string, to: string, path: string): Promise<Buffer> {
  // `--literal-pathspecs`: a file named `[ab].txt` must not also pull in the patches of `a.txt` and `b.txt`.
  return git(['--literal-pathspecs', 'diff', ...PATCH_FLAGS, '--binary', '--no-renames', '--full-index', from, to, '--', path], { cwd, binary: true });
}

const gitMessage = (err: unknown) => (err instanceof GitError ? err.stderr.trim().split('\n')[0] || err.message : (err as Error).message);

/**
 * Why a file cannot be written at `path` without removing something of the user's: a folder is at the path, or a
 * file is where one of its folders should be. Null when nothing is in the way. (`checkout-index -f` would remove
 * either, so this is checked before every write.)
 */
async function inTheWay(root: string, path: string): Promise<string | null> {
  const full = resolve(root, path);
  if ((await stat(full).catch(() => null))?.isDirectory()) return 'A folder is at this path in your checkout.';
  for (let dir = dirname(full); dir.startsWith(root + sep); dir = dirname(dir)) {
    const st = await stat(dir).catch(() => null);
    if (st && !st.isDirectory()) return 'A file in your checkout is where this path needs a folder.';
    if (st) break;
  }
  return null;
}

/**
 * The preflight: which files a trial of `from`..`to` would write into `checkout`, and which conflict with the
 * checkout's own uncommitted changes (tracked or untracked) or no longer apply because the checkout moved on. Reads
 * only: nothing is written, the index included.
 */
export async function trialPreflight(checkout: string, from: string, to: string): Promise<TrialPlan> {
  const entries = await rawDiff(checkout, from, to);
  const files = entries.map(({ path, change }) => ({ path, change }));
  const conflicts: TrialPlan['conflicts'] = [];
  const direct: string[] = [];
  const candidates: RawEntry[] = [];
  if (!entries.length) return { files, conflicts, direct, patched: [] };
  const status = await statusPaths(checkout);
  const dirty = new Set(status.entries.map((e) => e.path));
  const working = await workingBlobs(checkout, entries.map((e) => e.path));
  for (const e of entries) {
    if (e.fromMode === '160000' || e.toMode === '160000') {
      conflicts.push({ path: e.path, reason: 'A submodule change cannot be tried in your checkout.' });
      continue;
    }
    if (dirty.has(e.path)) {
      conflicts.push({ path: e.path, reason: 'Your checkout has uncommitted changes in this file.' });
      continue;
    }
    const blocked = e.change === 'deleted' ? null : await inTheWay(resolve(checkout), e.path);
    if (blocked) {
      conflicts.push({ path: e.path, reason: blocked });
      continue;
    }
    const now = working.get(e.path) ?? null;
    if (now === e.fromBlob) direct.push(e.path);
    else candidates.push(e);
  }
  const patched: string[] = [];
  for (const e of candidates) {
    try {
      await git(['apply', '--check', '--whitespace=nowarn', '-'], { cwd: checkout, input: await filePatch(checkout, from, to, e.path) });
      patched.push(e.path);
    } catch {
      conflicts.push({
        path: e.path,
        reason: e.change === 'added' ? 'A file is already at this path in your checkout.' : 'This file changed in your checkout since the session started, and the change does not apply.',
      });
    }
  }
  return { files, conflicts, direct, patched };
}

/** Deletes a file and the folders it leaves empty, up to `root`. */
async function removeFile(root: string, full: string): Promise<void> {
  await rm(full, { force: true }).catch((err: NodeJS.ErrnoException) => {
    // Linux: a file is where one of its folders would be, so there is no file at this path to delete.
    if (err.code !== 'ENOTDIR') throw err;
  });
  for (let dir = dirname(full); dir.startsWith(root + sep); dir = dirname(dir)) {
    if (!(await rmdir(dir).then(() => true, () => false))) break;
  }
}

function inside(root: string, path: string): string {
  const full = resolve(root, path);
  if (!full.startsWith(root + sep) || path.includes('\0')) throw new TrialWriteError(path, 'the path is not inside the checkout.');
  return full;
}

/**
 * Writes a preflighted trial: `direct` files as `to` has them (through a temporary index, so the checkout's own
 * filters, line endings and file modes apply, as a checkout would write them), deletions removed, and `patched`
 * files by applying their patch to the working file only. One file at a time, so a failure names the file; the
 * first failure throws a `TrialWriteError` and the caller restores the snapshot. Never touches the real index.
 */
export async function trialWrite(checkout: string, from: string, to: string, plan: Pick<TrialPlan, 'files' | 'direct' | 'patched'>): Promise<void> {
  const root = resolve(checkout);
  const change = new Map(plan.files.map((f) => [f.path, f.change]));
  const dir = await tempDir(root, 'ade-trial-');
  try {
    const env = { GIT_INDEX_FILE: join(dir, 'index') };
    await git(['read-tree', to], { cwd: root, env });
    for (const path of plan.direct) {
      const full = inside(root, path);
      try {
        if (change.get(path) === 'deleted') await removeFile(root, full);
        else {
          const blocked = await inTheWay(root, path);
          if (blocked) throw new Error(blocked);
          await git(['checkout-index', '-f', '--', path.replace(/\\/g, '/')], { cwd: root, env });
        }
      } catch (err) {
        throw new TrialWriteError(path, gitMessage(err));
      }
    }
    for (const path of plan.patched) {
      inside(root, path);
      try {
        await git(['apply', '--whitespace=nowarn', '-'], { cwd: root, input: await filePatch(root, from, to, path) });
      } catch (err) {
        throw new TrialWriteError(path, gitMessage(err));
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Puts the checkout back to a raw snapshot, byte for byte: `paths` (what changed since, plus every file the trial
 * wrote, which may be ignored and so missing from a snapshot) go back to the snapshot's bytes and modes, and those
 * the snapshot lacks are deleted with the folders they leave empty. One file at a time, so one locked file does not
 * stop the rest; failures are returned by path. Never touches the real index.
 */
export async function trialRestore(checkout: string, snapshotCommit: string, paths: readonly string[]): Promise<{ restored: string[]; failed: { path: string; message: string }[] }> {
  const root = resolve(checkout);
  const restored: string[] = [];
  const failed: { path: string; message: string }[] = [];
  const unique = [...new Set(paths)].sort();
  if (!unique.length) return { restored, failed };
  const kept = await blobsAt(root, snapshotCommit, unique);
  const dir = await tempDir(root, 'ade-trial-');
  try {
    const env = { GIT_INDEX_FILE: join(dir, 'index'), ...(await rawEnv(root)) };
    await git(['read-tree', snapshotCommit], { cwd: root, env });
    for (const path of unique) {
      try {
        const full = inside(root, path);
        if (kept.get(path) === null) await removeFile(root, full);
        else await git([...RAW_CONFIG, 'checkout-index', '-f', '--', path.replace(/\\/g, '/')], { cwd: root, env });
        restored.push(path);
      } catch (err) {
        failed.push({ path, message: gitMessage(err) });
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return { restored, failed };
}

/**
 * Stop's "Keep as my edits in the session": the checkout's edits made during the trial go into the session's
 * worktree. `before` is a normalised snapshot of the checkout taken right after the trial wrote its files. A file
 * the worktree still has as it was then takes the checkout's version (through the worktree's own filters); a file
 * that changed in the worktree too is refused, and when any is, nothing is written. Never touches either index.
 */
export async function keepEditsIn(worktree: string, checkout: string, before: string, paths: readonly string[]): Promise<{ written: string[]; refused: string[] }> {
  const now = await workingBlobs(checkout, paths, true);
  const then = await blobsAt(checkout, before, paths);
  const there = await workingBlobs(worktree, paths);
  const write: string[] = [];
  const refused: string[] = [];
  for (const path of paths) {
    const wt = there.get(path) ?? null;
    const target = now.get(path) ?? null;
    if (wt === target) continue;
    if (wt === (then.get(path) ?? null)) write.push(path);
    else refused.push(path);
  }
  if (refused.length) return { written: [], refused };
  for (const path of write) {
    const link = (await lstat(join(checkout, path)).catch(() => null))?.isSymbolicLink();
    await writeBlob(worktree, path, now.get(path) ?? null, link ? { mode: '120000' } : {});
  }
  return { written: write, refused };
}
