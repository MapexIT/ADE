import { copyDir, copyFile, lstat, mkdir, outputPath, readFile, rename, rm, rmdir, stat, tempDir, unlink, utimes, writeFile } from './fs.ts';
import { basename, dirname, join, resolve, sep } from 'node:path';
import type { FileChange } from '@ade/contracts';
import { insideFolder } from './guard.ts';
import { CHECKPOINT_IDENTITY, git, GitError } from './runner.ts';
import { listWorktrees } from './state.ts';

export async function isGitRepo(path: string): Promise<boolean> {
  try {
    return (await git(['rev-parse', '--is-inside-work-tree'], { cwd: path })).trim() === 'true';
  } catch {
    return false;
  }
}

export async function repoRoot(path: string): Promise<string> {
  return outputPath(path, (await git(['rev-parse', '--show-toplevel'], { cwd: path })).trim());
}

export async function revParse(cwd: string, ref: string): Promise<string> {
  return (await git(['rev-parse', '--verify', `${ref}^{commit}`], { cwd })).trim();
}

export async function currentBranch(cwd: string): Promise<string | null> {
  const out = (await git(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd })).trim();
  return out === 'HEAD' ? null : out;
}

/** Turns free text into a safe branch slug (`Fix login redirect` -> `fix-login-redirect`). */
export function slugify(text: string, max = 40): string {
  const slug = text
    .toLowerCase()
    .normalize('NFKD')
    // Drop the accents NFKD split off, so `Título` becomes `titulo`, not `ti-tulo`.
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
  return slug || 'session';
}

export interface WorktreeSpec {
  repo: string;
  baseCommit: string;
  branch: string;
  path: string;
  /**
   * Link the worktree and the repository with relative paths (Git 2.48+), so Git inside WSL can follow the
   * link that Git for Windows wrote (CN-07).
   */
  relativePaths?: boolean;
}

/** `git worktree add -b <branch> <path> <base>`. The worktree lives outside the repository folder (CN-01). */
export async function createWorktree(spec: WorktreeSpec): Promise<void> {
  await mkdir(dirname(spec.path), { recursive: true });
  const relative = spec.relativePaths ? ['--relative-paths'] : [];
  await git(['worktree', 'add', ...relative, '-b', spec.branch, spec.path, spec.baseCommit], { cwd: spec.repo });
}

/**
 * Has Git forget the worktrees of `repo` whose folders are gone and were inside one of `within` (ADE's own folders, or
 * the path of one worktree), one by one. Never a plain `git worktree prune`: that would also forget the user's own
 * worktrees whose folder is missing for a while, on a drive that is not connected for example. Locked ones stay.
 */
export async function forgetWorktrees(repo: string, within: readonly string[]): Promise<void> {
  const list = await listWorktrees(repo).catch(() => []);
  for (const w of list.slice(1)) {
    const path = outputPath(repo, w.path);
    if (!w.missing || w.locked !== null || !within.some((f) => insideFolder(path, f))) continue;
    await git(['worktree', 'remove', '--force', path], { cwd: repo }).catch(() => undefined);
  }
}

/**
 * CN-11: adds the worktree again after a start that was cut off (ADE closed before or during `worktree add`). A stale
 * record of it is forgotten first; a branch the first try already made is checked out as it is, otherwise the
 * branch is made from `baseCommit` as `createWorktree` does.
 */
export async function restoreWorktree(spec: WorktreeSpec): Promise<void> {
  await forgetWorktrees(spec.repo, [spec.path]);
  const exists = await git(['rev-parse', '--verify', '--quiet', `refs/heads/${spec.branch}`], { cwd: spec.repo }).then(
    () => true,
    () => false,
  );
  if (!exists) return createWorktree(spec);
  await mkdir(dirname(spec.path), { recursive: true });
  const relative = spec.relativePaths ? ['--relative-paths'] : [];
  await git(['worktree', 'add', ...relative, spec.path, spec.branch], { cwd: spec.repo });
}

/** The repository's shared Git folder (objects and refs), as an absolute path. Worktree commits write here. */
export async function gitCommonDir(cwd: string): Promise<string> {
  return outputPath(cwd, (await git(['rev-parse', '--git-common-dir'], { cwd })).trim());
}

/** Deletes every ref under `prefix` (for example `refs/ade/checkpoints/<session>/`). */
export async function deleteRefs(repo: string, prefix: string): Promise<void> {
  const refs = (await git(['for-each-ref', '--format=%(refname)', prefix], { cwd: repo })).split('\n').filter(Boolean);
  // PL-13: one process for every ref, not one each.
  if (refs.length) await git(['update-ref', '--stdin'], { cwd: repo, input: refs.map((r) => `delete ${r}\n`).join('') });
}

/** Puts `files` back to how they were in `commit`, deleting the ones it lacks. Never touches the index. */
export async function restoreFiles(cwd: string, commit: string, files: string[]): Promise<void> {
  const own = await ignoredAt(cwd, commit, files);
  const entries = await entriesAt(cwd, commit, files);
  for (const f of files) {
    if (own.has(f)) continue;
    const content = await fileAt(cwd, commit, f);
    const full = join(cwd, f);
    if (content === null) await unlink(full).catch(() => undefined);
    else {
      const entry = entries.get(f);
      if (entry && (await needsGit(full, entry.mode))) await placeEntry(cwd, f, entry);
      if (entry?.mode === LINK) continue;
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, content);
    }
  }
}

const LINK = '120000';
const EXECUTABLE = '100755';
interface TreeEntry {
  mode: string;
  sha: string;
}

/** The files among `paths` in a commit's tree, each with its mode. */
async function entriesAt(cwd: string, commit: string, paths: readonly string[]): Promise<Map<string, TreeEntry>> {
  const out = new Map<string, TreeEntry>();
  for (const part of portions([...paths])) {
    if (!part.length) continue;
    const text = await git(['--literal-pathspecs', 'ls-tree', '-z', '--full-tree', commit, '--', ...part.map((p) => p.replace(/\\/g, '/'))], { cwd }).catch(() => '');
    for (const line of text.split('\0')) {
      const m = /^(\d+) blob ([0-9a-f]+)\t([\s\S]*)$/.exec(line);
      if (m) out.set(m[3]!, { mode: m[1]!, sha: m[2]! });
    }
  }
  return out;
}

/** Writing the bytes is not enough: it goes through a symbolic link that is there, and makes neither a link nor a program. */
async function needsGit(full: string, mode: string): Promise<boolean> {
  const there = await lstat(full).catch(() => null);
  return mode === LINK || !!there?.isSymbolicLink() || (mode === EXECUTABLE && !(there?.isFile() && process.platform === 'win32'));
}

/** Git itself puts one entry in the folder, as a checkout does: a link as a link, a program as one. Not in the index. */
async function placeEntry(cwd: string, path: string, entry: TreeEntry): Promise<void> {
  const dir = await tempDir(cwd, 'ade-index-');
  try {
    const env = { GIT_INDEX_FILE: join(dir, 'index') };
    await git(['update-index', '--add', '-z', '--index-info'], { cwd, env, input: `${entry.mode} ${entry.sha}\t${path.replace(/\\/g, '/')}\0` });
    // From the top folder: `-a` leaves out what is above the folder it runs in.
    await git(['checkout-index', '-a', '-f'], { cwd, env });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * CN-10 "Put back": restores each path to how it was in `commit`, one at a time so one locked file does not stop
 * the rest. Content goes through the worktree's own filters and line-ending rules (`cat-file --filters`), like a
 * checkout, and a path the commit lacks is deleted (with folders it leaves empty). Never touches the index. Paths
 * are relative to `cwd` with `/`; one that would leave `cwd` is refused.
 */
export async function restorePaths(cwd: string, commit: string, paths: string[]): Promise<{ restored: string[]; failed: { path: string; message: string }[] }> {
  const root = resolve(cwd);
  const restored: string[] = [];
  const failed: { path: string; message: string }[] = [];
  // Throws when Git or the commit is missing, so a failed lookup below can only mean "not in the commit".
  await git(['rev-parse', '--verify', '--quiet', `${commit}^{commit}`], { cwd: root });
  // On a file system that ignores case (Git's core.ignorecase), `Src/a.ts` is the file the commit has as `src/a.ts`;
  // a lookup in the commit is exact, so the commit's own spelling is found first. Otherwise the file would be deleted.
  let spelled: Map<string, string> | null | undefined;
  const commitSpelling = async (p: string): Promise<string | null> => {
    if (spelled === undefined) {
      const ignoreCase = (await git(['config', '--bool', 'core.ignorecase'], { cwd: root, okCodes: [1] }).catch(() => '')).trim() === 'true';
      spelled = ignoreCase ? new Map((await treePaths(root, commit)).map((t) => [t.toLowerCase(), t])) : null;
    }
    return spelled?.get(p.toLowerCase()) ?? null;
  };
  for (const path of paths) {
    const full = resolve(root, path);
    if (!full.startsWith(root + sep) || path.includes('\0')) {
      failed.push({ path, message: 'The path is not inside the worktree.' });
      continue;
    }
    try {
      const typeOf = (p: string) =>
        git(['cat-file', '-t', `${commit}:${p}`], { cwd: root })
          .then((t) => t.trim())
          .catch(() => null);
      let gitPath = path.replace(/\\/g, '/');
      let type = await typeOf(gitPath);
      if (type === null) {
        const other = await commitSpelling(gitPath);
        if (other && other !== gitPath) {
          gitPath = other;
          type = await typeOf(gitPath);
        }
      }
      const spec = `${commit}:${gitPath}`;
      if (type === 'blob') {
        const content = await git(['cat-file', '--filters', spec], { cwd: root, binary: true });
        const target = resolve(root, gitPath);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, content);
      } else if (type === null) {
        await rm(full, { force: true });
        for (let dir = dirname(full); dir.startsWith(root + sep); dir = dirname(dir)) {
          if (!(await rmdir(dir).then(() => true, () => false))) break;
        }
      } else throw new Error(`It is a ${type} at that checkpoint, not a file.`);
      restored.push(path);
    } catch (err) {
      failed.push({ path, message: err instanceof GitError ? err.stderr.trim() || err.message : (err as Error).message });
    }
  }
  return { restored, failed };
}

export async function removeWorktree(repo: string, path: string, branch: string | null, trashDir?: string): Promise<string | null> {
  // PL-13: with a trash folder (on the same drive), the worktree is moved there at once and Git forgets it; the
  // caller deletes the moved folder later, so closing never waits for thousands of files (node_modules) to go.
  if (trashDir) {
    const moved = join(trashDir, `${basename(path)}-${Date.now().toString(36)}`);
    const ok = await mkdir(trashDir, { recursive: true })
      .then(() => rename(path, moved))
      .then(
        () => true,
        () => false,
      );
    if (ok) {
      await forgetWorktrees(repo, [path]);
      if (branch) await git(['branch', '-D', branch], { cwd: repo }).catch(() => undefined);
      return moved;
    }
  }
  try {
    await git(['worktree', 'remove', '--force', path], { cwd: repo });
  } catch (err) {
    // Already gone from disk, or Git stopped on a file it could not delete (it forgets the worktree all the same):
    // delete what is left, then prune the stale record.
    if (!(err instanceof GitError)) throw err;
    // A process stopped a moment ago (the session's agent) can still hold the folder on Windows: try a few times.
    let left: Error | null = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, 500 * attempt));
      left = await rm(path, { recursive: true, force: true }).then(
        () => null,
        (e: Error) => e,
      );
      if (!left) break;
    }
    await forgetWorktrees(repo, [path]);
    if (left) {
      // Git no longer knows the folder, so the branch can go now and a second try only has the folder left to delete.
      if (branch) await git(['branch', '-D', branch], { cwd: repo }).catch(() => undefined);
      throw new Error(`ADE could not delete everything in ${path} (${left.message.split('\n')[0]}). Close the program that has a file open in it, then try again.`);
    }
  }
  if (branch) await git(['branch', '-D', branch], { cwd: repo }).catch(() => undefined);
  return null;
}

/**
 * True when `worktree` is a folder Git no longer reads as a worktree: its `.git` is gone, or points at a worktree
 * record that is gone. That is what an earlier removal leaves when it stopped on a file it could not delete.
 */
async function halfRemoved(worktree: string): Promise<boolean> {
  if (!(await stat(join(worktree, '.git')).then(() => true, () => false))) return true;
  return git(['rev-parse', '--git-dir'], { cwd: worktree }).then(
    () => false,
    (err: unknown) => err instanceof GitError && /not a git repository/i.test(err.stderr),
  );
}

/** Untracked files that are not ignored, relative to `cwd`. */
export async function untrackedFiles(cwd: string): Promise<string[]> {
  const out = await git(['ls-files', '--others', '--exclude-standard', '-z'], { cwd });
  return out.split('\0').filter(Boolean);
}

/** RV-16: which of `paths` (relative to `cwd`, forward slashes) Git ignores. Exit code 1 means none. */
export async function ignoredPaths(cwd: string, paths: string[]): Promise<string[]> {
  if (!paths.length) return [];
  const out = await git(['check-ignore', '-z', '--stdin'], { cwd, input: `${paths.join('\0')}\0`, okCodes: [1] });
  return out.split('\0').filter(Boolean);
}

/**
 * For every diff ADE applies or keeps as a patch: the user's own diff settings (an external tool, colours, no or other
 * prefixes, a submodule log) would make it one `git apply` cannot read, or reads as another file.
 */
export const PATCH_FLAGS = ['--no-color', '--no-ext-diff', '--no-textconv', '--submodule=short', '--src-prefix=a/', '--dst-prefix=b/'];

/** CN-03: apply the checkout's uncommitted and untracked changes to a new worktree. */
export async function bringChanges(fromRepo: string, toWorktree: string): Promise<{ files: string[] }> {
  const patch = await git(['diff', ...PATCH_FLAGS, 'HEAD', '--binary'], { cwd: fromRepo, binary: true });
  if (patch.length > 0) await git(['apply', '--whitespace=nowarn', '-'], { cwd: toWorktree, input: patch });
  const untracked = await untrackedFiles(fromRepo);
  for (const f of untracked) {
    await mkdir(dirname(join(toWorktree, f)), { recursive: true });
    await copyFile(join(fromRepo, f), join(toWorktree, f));
  }
  const changed = (await git(['diff', 'HEAD', '--name-only', '-z'], { cwd: fromRepo })).split('\0').filter(Boolean);
  return { files: [...changed, ...untracked] };
}

/** Copies listed untracked files (for example a local env file) from the checkout into a worktree (CN-02). */
export async function copyFiles(fromRepo: string, toWorktree: string, files: string[]): Promise<string[]> {
  const copied: string[] = [];
  for (const f of files) {
    const src = resolve(fromRepo, f);
    if (!src.startsWith(resolve(fromRepo))) continue;
    try {
      await mkdir(dirname(join(toWorktree, f)), { recursive: true });
      await copyFile(src, join(toWorktree, f));
      copied.push(f);
    } catch {
      // missing optional file
    }
  }
  return copied;
}

export const checkpointRef = (sessionId: string, n: number) => `refs/ade/checkpoints/${sessionId}/${n}`;

/**
 * Takes a snapshot of the whole worktree (tracked and untracked, minus ignored files) without touching the
 * session branch or the worktree's index: build a tree with a temporary index, `commit-tree` it, and point
 * `ref` at the commit. Returns the commit id.
 */
export async function snapshot(worktree: string, ref: string | null, message = 'ADE checkpoint', raw = false, skip: readonly string[] = []): Promise<string> {
  const dir = await tempDir(worktree, 'ade-index-');
  const index = join(dir, 'index');
  try {
    const realIndex = outputPath(worktree, (await git(['rev-parse', '--git-path', 'index'], { cwd: worktree })).trim());
    await copyIndex(realIndex, index);
    const env = { GIT_INDEX_FILE: index, ...(raw ? await rawEnv(worktree) : {}) };
    await addAll(worktree, env, raw ? RAW_CONFIG : [], skip);
    const tree = (await git(['write-tree'], { cwd: worktree, env })).trim();
    const head = (await git(['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: worktree, okCodes: [1] })).trim(); // none before the first commit
    const commit = (
      await git(['commit-tree', tree, ...(head ? ['-p', head] : []), '-m', message], { cwd: worktree, env: { ...env, ...CHECKPOINT_IDENTITY } })
    ).trim();
    if (ref) await git(['update-ref', ref, commit], { cwd: worktree });
    return commit;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Names Windows keeps for devices: a program can make such a file there, but Git cannot read it. */
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * `git add -A` into a temporary index. One file Git cannot take would stop all of it, and with it every checkpoint,
 * Review and Discard: a `nul` file on Windows (an agent's `> nul` in Git Bash), or a repository with no commit inside
 * the worktree. When it fails, it runs again without those.
 */
async function addAll(worktree: string, env: Record<string, string>, config: readonly string[], skip: readonly string[]): Promise<void> {
  const run = (left: readonly string[]) => git([...config, 'add', '-A', '--', '.', ...left.map((p) => `:(exclude,literal)${p}`)], { cwd: worktree, env });
  try {
    await run(skip);
  } catch (err) {
    const untracked = await untrackedFiles(worktree);
    const odd: string[] = [];
    for (const p of untracked) {
      if (process.platform === 'win32' && RESERVED.test(p.slice(p.lastIndexOf('/') + 1))) odd.push(p);
      else if (p.endsWith('/') && (await git(['-C', join(worktree, p), 'rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: worktree }).then(() => false, () => true))) odd.push(p.slice(0, -1));
    }
    const left = odd.filter((p) => !skip.includes(p));
    if (!left.length) throw err;
    await run([...skip, ...left]);
  }
}

/**
 * Copies the index and keeps its times. Git trusts a matching size and mtime only for entries older than the
 * index file ("racy clean" detection); a copy with a fresh mtime (Linux `copyFile`) would hide a same-size edit
 * made in the same second as the index was written. Date has millisecond precision, so the copy is never newer.
 */
async function copyIndex(from: string, to: string): Promise<void> {
  try {
    await copyFile(from, to);
  } catch {
    return; // No index yet (an empty repository): `git add -A` builds one from scratch.
  }
  try {
    const { atime, mtime } = await stat(from);
    await utimes(to, atime, mtime);
  } catch {
    await rm(to, { force: true }); // Slower but exact: without an index every file is hashed.
  }
}

/** Turns off line-ending conversion, so a snapshot holds the exact bytes on disk (CN-08). */
export const RAW_CONFIG = ['-c', 'core.autocrlf=false', '-c', 'core.eol=lf', '-c', 'core.safecrlf=false'];

/** Reads attributes from the empty tree, so `.gitattributes` text and eol rules do not convert either. */
export async function rawEnv(cwd: string): Promise<Record<string, string>> {
  const emptyTree = (await git(['hash-object', '-t', 'tree', '--stdin'], { cwd, input: Buffer.alloc(0) })).trim();
  return { GIT_ATTR_SOURCE: emptyTree };
}

/**
 * Which of `paths` a snapshot left out because Git ignored them then, by the ignore rules of `commit` itself (and the
 * user's own). A session that changes `.gitignore` can make the user's `.env` or `node_modules` look like files it
 * added; nothing that puts a snapshot back may delete those. Never reads or touches the index.
 */
export async function ignoredAt(cwd: string, commit: string, paths: readonly string[]): Promise<Set<string>> {
  if (!paths.length) return new Set();
  const dir = await tempDir(cwd, 'ade-ignore-');
  try {
    const rules = join(dir, 'rules');
    await mkdir(rules, { recursive: true });
    const index = { GIT_INDEX_FILE: join(dir, 'index') };
    await git(['read-tree', commit], { cwd, env: index });
    const held = new Set((await git(['ls-files', '-z'], { cwd, env: index })).split('\0'));
    const missing = paths.filter((p) => !held.has(p));
    if (!missing.length) return new Set();
    const files = [...held].filter((p) => p === '.gitignore' || p.endsWith('/.gitignore'));
    // A folder with only that commit's ignore files stands in for the worktree.
    const env = { ...index, GIT_DIR: (await git(['rev-parse', '--absolute-git-dir'], { cwd })).trim(), GIT_WORK_TREE: rules };
    if (files.length) await git(['checkout-index', '-f', '-z', '--stdin'], { cwd: rules, env, input: `${files.join('\0')}\0` });
    const out = await git(['check-ignore', '--no-index', '-z', '--stdin'], { cwd: rules, env, input: `${missing.join('\0')}\0`, okCodes: [1] });
    return new Set(out.split('\0').filter(Boolean));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * RV-04: restore the worktree to a checkpoint, including deleting files the checkpoint lacks. `raw` must match
 * how the checkpoint was taken; raw snapshots are restored byte for byte.
 */
export async function restoreSnapshot(worktree: string, commit: string, raw = false): Promise<void> {
  const current = await snapshot(worktree, null, 'ADE pre-restore', raw);
  const added = (await git(['diff', '--name-only', '--no-renames', '--diff-filter=A', '-z', commit, current], { cwd: worktree }))
    .split('\0')
    .filter(Boolean);
  const own = await ignoredAt(worktree, commit, added);
  for (const f of added) if (!own.has(f)) await unlink(join(worktree, f)).catch(() => undefined);
  const dir = await tempDir(worktree, 'ade-index-');
  try {
    const env = { GIT_INDEX_FILE: join(dir, 'index'), ...(raw ? await rawEnv(worktree) : {}) };
    await git(['read-tree', commit], { cwd: worktree, env });
    await git([...(raw ? RAW_CONFIG : []), 'checkout-index', '-a', '-f'], { cwd: worktree, env });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** RV-01 / RV-03: the files changed between two commits, computed by Git. */
export async function changedFiles(cwd: string, from: string, to: string): Promise<FileChange[]> {
  const status = (await git(['diff', '--name-status', '-M', '-z', from, to], { cwd })).split('\0').filter(Boolean);
  const numstat = (await git(['diff', '--numstat', '-M', '-z', from, to], { cwd })).split('\0');
  // numstat -z: "add\tdel\tpath" or for renames "add\tdel\t" followed by old and new paths.
  const counts = new Map<string, { add: number; del: number; binary: boolean }>();
  for (let i = 0; i < numstat.length; i++) {
    const entry = numstat[i];
    if (!entry) continue;
    // A path may hold a tab itself, so everything after the second tab is the path.
    const [add = '0', del = '0', ...rest] = entry.split('\t');
    const path = rest.join('\t');
    const target = path === '' ? numstat[(i += 2)] ?? '' : path;
    counts.set(target, { add: add === '-' ? 0 : Number(add), del: del === '-' ? 0 : Number(del), binary: add === '-' });
  }
  const out: FileChange[] = [];
  for (let i = 0; i < status.length; i++) {
    const code = status[i]!;
    if (code.startsWith('R') || code.startsWith('C')) {
      const oldPath = status[++i]!;
      const path = status[++i]!;
      const c = counts.get(path);
      out.push({ path, oldPath, status: c?.binary ? 'binary' : 'renamed', additions: c?.add ?? 0, deletions: c?.del ?? 0, editedByUser: false });
      continue;
    }
    const path = status[++i]!;
    const c = counts.get(path);
    const kind = code === 'A' ? 'added' : code === 'D' ? 'deleted' : 'modified';
    out.push({ path, oldPath: null, status: c?.binary ? 'binary' : kind, additions: c?.add ?? 0, deletions: c?.del ?? 0, editedByUser: false });
  }
  return out;
}

/** Content of a file at a commit, or null when it does not exist there. */
export async function fileAt(cwd: string, commit: string, path: string): Promise<Buffer | null> {
  try {
    return await git(['show', `${commit}:${path.replace(/\\/g, '/')}`], { cwd, binary: true });
  } catch {
    return null;
  }
}

/**
 * RV-15: each changed file's `git diff --raw` metadata between two commits, keyed by path (the new path of a
 * rename, with the same `-M` detection as `changedFiles`). The value is "<oldMode> <newMode> <oldSha> <newSha>";
 * it changes whenever either side of the file's diff changes.
 */
export async function changedBlobs(cwd: string, from: string, to: string): Promise<Map<string, string>> {
  // -z: ":<oldMode> <newMode> <oldSha> <newSha> <status>" NUL <path> NUL, or two paths for renames and copies.
  const tokens = (await git(['diff', '--raw', '--no-abbrev', '-z', '-M', from, to], { cwd })).split('\0');
  const out = new Map<string, string>();
  for (let i = 0; i < tokens.length; i++) {
    const meta = tokens[i]!;
    if (!meta.startsWith(':')) continue;
    const [oldMode = '', newMode = '', oldSha = '', newSha = '', status = ''] = meta.slice(1).split(' ');
    if (status.startsWith('R') || status.startsWith('C')) i++;
    const path = tokens[++i];
    if (path) out.set(path, `${oldMode} ${newMode} ${oldSha} ${newSha}`);
  }
  return out;
}

/** RV-18: one changed file as `git diff --raw` reports it, with both modes and blob ids. */
export interface RawChange {
  path: string;
  /** The old path of a rename or copy. */
  oldPath: string | null;
  /** Git's status letter: A, M, D, R, C, T (type change) and so on. */
  status: string;
  /** Octal modes as Git writes them, for example `100644`, `100755`, `120000` (link) or `160000` (submodule); `000000` when absent. */
  oldMode: string;
  newMode: string;
  oldSha: string;
  newSha: string;
}

/** RV-18: every changed file between two commits with its modes (`git diff --raw -z -M`), in Git's order. */
export async function changedEntries(cwd: string, from: string, to: string): Promise<RawChange[]> {
  const tokens = (await git(['diff', '--raw', '--no-abbrev', '-z', '-M', from, to], { cwd })).split('\0');
  const out: RawChange[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const meta = tokens[i]!;
    if (!meta.startsWith(':')) continue;
    const [oldMode = '', newMode = '', oldSha = '', newSha = '', status = ''] = meta.slice(1).split(' ');
    const renamed = status.startsWith('R') || status.startsWith('C');
    const oldPath = renamed ? (tokens[++i] ?? null) : null;
    const path = tokens[++i];
    if (path) out.push({ path, oldPath, status: status.charAt(0), oldMode, newMode, oldSha, newSha });
  }
  return out;
}

/** RV-18: the size in bytes of each blob (one `cat-file --batch-check`); ids Git does not have are left out. */
export async function blobSizes(cwd: string, shas: readonly string[]): Promise<Map<string, number>> {
  const wanted = [...new Set(shas.filter((s) => !/^0+$/.test(s)))];
  const out = new Map<string, number>();
  if (!wanted.length) return out;
  const res = await git(['cat-file', '--batch-check=%(objectname) %(objectsize)'], { cwd, input: `${wanted.join('\n')}\n` });
  for (const line of res.split('\n')) {
    const [sha, size] = line.trim().split(' ');
    if (sha && size && /^\d+$/.test(size)) out.set(sha, Number(size));
  }
  return out;
}

/** RV-18: every file path in a commit's tree (`git ls-tree -r --name-only -z`). */
export async function treePaths(cwd: string, commit: string): Promise<string[]> {
  return (await git(['ls-tree', '-r', '--name-only', '-z', commit], { cwd })).split('\0').filter(Boolean);
}

/**
 * PL-15: every blob in a commit's tree with its size in bytes, from one `git ls-tree -r -l -z`. Submodules and
 * other entries without a size are left out.
 */
export async function treeSizes(cwd: string, commit: string): Promise<{ path: string; bytes: number }[]> {
  const out: { path: string; bytes: number }[] = [];
  // -z -l: "<mode> SP <type> SP <object> SP+ <size> TAB <path>" NUL; the size is padded and "-" for a non-blob.
  for (const entry of (await git(['ls-tree', '-r', '-l', '-z', commit], { cwd })).split('\0')) {
    const tab = entry.indexOf('\t');
    if (tab === -1) continue;
    const meta = entry.slice(0, tab).trim().split(/\s+/);
    if (meta[1] !== 'blob') continue;
    const bytes = Number(meta[3]);
    if (Number.isFinite(bytes)) out.push({ path: entry.slice(tab + 1), bytes });
  }
  return out;
}

/**
 * RV-18: which of `needles` occur anywhere in a commit's text files (`git grep -F -i -o`, binary files skipped),
 * lower-cased. Exit code 1 means none.
 */
export async function presentInCommit(cwd: string, commit: string, needles: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (!needles.length) return out;
  const args = ['grep', '-F', '-i', '-o', '-h', '-I', '--no-color', ...needles.flatMap((n) => ['-e', n]), commit, '--'];
  const res = await git(args, { cwd, okCodes: [1] });
  const wanted = new Map(needles.map((n) => [n.toLowerCase(), n.toLowerCase()]));
  for (const line of res.split('\n')) {
    const text = line.trim().toLowerCase();
    if (!text) continue;
    // With a tree argument Git may still prefix the commit; the match is what follows the last colon.
    const match = wanted.get(text) ?? wanted.get(text.slice(text.lastIndexOf(':') + 1));
    if (match) out.add(match);
  }
  return out;
}

/** RV-18: whether Git tracks executable bits in this worktree (`core.filemode`, true unless set to false). */
export async function tracksFileMode(cwd: string): Promise<boolean> {
  const value = (await git(['config', '--get', 'core.fileMode'], { cwd, okCodes: [1] })).trim().toLowerCase();
  return value !== 'false';
}

/** RV-15: the content of a blob, or null for the all-zero id (no file on that side) or a blob Git no longer has. */
export async function blobContent(cwd: string, sha: string): Promise<Buffer | null> {
  if (/^0+$/.test(sha)) return null;
  try {
    return await git(['cat-file', 'blob', sha], { cwd, binary: true });
  } catch {
    return null;
  }
}

export const looksBinary =(buf: Buffer | null) => !!buf && buf.subarray(0, 8000).includes(0);

/** Windows takes about 32,000 characters on a command line, and some Git commands take paths only there. */
const LINE = 20_000;
function portions(files: readonly string[]): string[][] {
  const out: string[][] = [[]];
  let size = 0;
  for (const f of files) {
    if (size + f.length + 3 > LINE && out.at(-1)!.length) {
      out.push([]);
      size = 0;
    }
    out.at(-1)!.push(f);
    size += f.length + 3;
  }
  return out;
}

/** Runs a Git command that reads its paths from stdin, taken literally, however many there are. */
const onPaths = (args: string[], files: readonly string[], cwd: string) => git(['--literal-pathspecs', ...args, '--pathspec-from-file=-', '--pathspec-file-nul'], { cwd, input: files.join('\0') });

/** `files` are exact paths: `--literal-pathspecs` stops Git reading `[ab].txt` or `*.md` as a pattern. */
export async function diffPatch(cwd: string, from: string, to: string, files?: string[]): Promise<Buffer> {
  const run = (paths: string[], find: string) => git(['--literal-pathspecs', 'diff', ...PATCH_FLAGS, '--binary', find, from, to, ...(paths.length ? ['--', ...paths] : [])], { cwd, binary: true });
  const parts = portions(files ?? []);
  if (parts.length === 1) return run(parts[0]!, '-M');
  // The two sides of a rename may be in different portions, so there it is a delete and an add.
  const patches: Buffer[] = [];
  for (const p of parts) patches.push(await run(p, '--no-renames'));
  return Buffer.concat(patches);
}

/**
 * RV-07 (a): apply selected files to the user's checkout as uncommitted changes. A plain apply is tried
 * first so the user's index is untouched; a three-way apply is the fallback when the checkout moved. A three-way
 * apply that would conflict is refused with the checkout untouched: it is tried on a copy of the index first,
 * because Git would otherwise write conflict markers and leave the index unmerged.
 */
export async function applyToCheckout(worktree: string, checkout: string, from: string, to: string, files: string[]): Promise<'clean' | 'three-way'> {
  const entries = await rawEntries(worktree, from, to, files);
  const repo = entries.find((e) => e.toMode === '160000' && e.fromMode !== '160000');
  if (repo) throw new Error(`${repo.path} is a Git repository of its own, so its files cannot land from here. Nothing was applied. Leave it out, or copy it yourself.`);
  const patch = await diffPatch(worktree, from, to, files);
  if (patch.length === 0) return 'clean';
  try {
    // A plain apply is all or nothing: on failure nothing was written.
    await git(['apply', '--whitespace=nowarn', '-'], { cwd: checkout, input: patch });
    return 'clean';
  } catch {
    // Fall back to a three-way apply below.
  }
  const refuse = (paths: string[]) => new Error(`Your checkout changed ${paths.length === 1 ? 'this file' : 'these files'} too: ${paths.join(', ')}. Nothing was applied.`);
  const dir = await tempDir(checkout, 'ade-index-');
  try {
    const index = join(dir, 'index');
    await copyIndex(outputPath(checkout, (await git(['rev-parse', '--git-path', 'index'], { cwd: checkout })).trim()), index);
    const env = { GIT_INDEX_FILE: index };
    const merged = await git(['apply', '--cached', '--3way', '--whitespace=nowarn', '-'], { cwd: checkout, env, input: patch }).then(
      () => true,
      () => false,
    );
    if (!merged) {
      const unmerged = (await git(['ls-files', '-u', '-z'], { cwd: checkout, env })).split('\0').flatMap((l) => (l.includes('\t') ? [l.slice(l.indexOf('\t') + 1)] : []));
      // Without unmerged entries the copy failed for another reason; the real apply below then fails without writing.
      if (unmerged.length) throw refuse([...new Set(unmerged)]);
    }
    // The files have changes nobody committed (an earlier session's, landed a moment ago): merged with those.
    if (!merged || !(await indexMatches(checkout, entries.map((e) => e.path)))) {
      const clash = await mergeIntoWorking(worktree, checkout, entries);
      if (clash === null) return 'three-way';
      throw refuse(clash);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  try {
    await git(['apply', '--3way', '--whitespace=nowarn', '-'], { cwd: checkout, input: patch });
  } catch (err) {
    const stderr = err instanceof GitError ? err.stderr.replace(/\r/g, '') : '';
    const patterns = [/^error: (.+): does not match index$/gm, /^error: (.+): already exists in working directory$/gm, /^error: (.+): does not exist in index$/gm, /^error: (.+): patch does not apply$/gm, /^error: patch failed: (.+):\d+$/gm];
    const paths = [...new Set(patterns.flatMap((re) => [...stderr.matchAll(re)].map((m) => m[1]!)))];
    if (paths.length) throw refuse(paths);
    throw new Error(`The changes do not apply to your checkout, so nothing was applied. ${(stderr.trim() || (err as Error).message).split('\n').pop()}`);
  }
  return 'three-way';
}

interface Entry {
  path: string;
  fromMode: string;
  toMode: string;
  from: string | null;
  to: string | null;
}

/** The files a patch changes, with their modes and blobs; a rename is a delete and an add. */
async function rawEntries(cwd: string, from: string, to: string, files: string[]): Promise<Entry[]> {
  const blob = (sha: string) => (/^0+$/.test(sha) ? null : sha);
  const out: Entry[] = [];
  for (const part of portions(files)) {
    const tokens = (await git(['--literal-pathspecs', 'diff', '--raw', '--no-renames', '--abbrev=64', '-z', from, to, ...(part.length ? ['--', ...part] : [])], { cwd })).split('\0');
    for (let i = 0; i + 1 < tokens.length; i += 2) {
      const [fromMode = '', toMode = '', a = '', b = ''] = tokens[i]!.slice(1).split(' ');
      out.push({ path: tokens[i + 1]!, fromMode, toMode, from: blob(a), to: blob(b) });
    }
  }
  return out;
}

/** Whether the working files at `paths` are as the index has them (and tracked, or absent from both). */
async function indexMatches(checkout: string, paths: string[]): Promise<boolean> {
  for (const part of portions(paths)) {
    if (await git(['--literal-pathspecs', 'diff', '--name-only', '-z', '--', ...part], { cwd: checkout })) return false;
    if (await git(['--literal-pathspecs', 'ls-files', '--others', '-z', '--', ...part], { cwd: checkout })) return false;
  }
  return true;
}

/**
 * Merges each change into the working file as it is now. Everything is worked out first: one file that clashes means
 * nothing is written, and its path is returned. Never touches the index.
 */
async function mergeIntoWorking(worktree: string, checkout: string, entries: Entry[]): Promise<string[] | null> {
  const clash: string[] = [];
  const write: { path: string; blob: string | null; mode?: string; merged?: Buffer }[] = [];
  const dir = await tempDir(checkout, 'ade-merge-');
  try {
    for (const e of entries) {
      const full = join(checkout, e.path);
      const there = await lstat(full).catch(() => null);
      const mine = there?.isFile() ? (await git(['hash-object', `--path=${e.path}`, '--', full], { cwd: checkout })).trim() : null;
      if ((there && !there.isFile()) || e.fromMode === '160000' || e.toMode === '160000' || e.fromMode === '120000' || e.toMode === '120000') clash.push(e.path);
      else if (mine === e.to) continue;
      else if (mine === e.from) write.push({ path: e.path, blob: e.to, mode: e.toMode });
      else if (!mine || !e.from || !e.to) clash.push(e.path);
      else {
        const [now, base, theirs] = [await readFile(full), await blobContent(worktree, e.from), await blobContent(worktree, e.to)];
        if (!base || !theirs || [now, base, theirs].some((b) => looksBinary(b))) {
          clash.push(e.path);
          continue;
        }
        // Both sides take the line endings the file has on disk.
        const crlf = now.includes('\r\n');
        const eol = (b: Buffer) => Buffer.from(crlf ? b.toString('latin1').replace(/\r?\n/g, '\r\n') : b.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
        await writeFile(join(dir, 'base'), eol(base));
        await writeFile(join(dir, 'theirs'), eol(theirs));
        const merged = await git(['merge-file', '-p', full, join(dir, 'base'), join(dir, 'theirs')], { cwd: checkout, binary: true }).catch(() => null);
        if (merged) write.push({ path: e.path, blob: e.to, merged });
        else clash.push(e.path);
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  if (clash.length) return clash;
  for (const w of write) {
    if (w.merged) await writeFile(join(checkout, w.path), w.merged);
    else await writeBlob(checkout, w.path, w.blob, { mode: w.mode });
  }
  return null;
}

/** RV-07 (b): commit selected files (exact paths, never patterns) on the session branch, with the user's own Git identity. */
export async function commitFiles(worktree: string, files: string[], message: string, base?: string): Promise<string> {
  // The agent may have staged a move or a delete itself: the old path is then in neither the index nor the folder, and
  // `add` refuses it. Back in the index as HEAD has it, it is added like any other change.
  await onPaths(['reset', '-q', 'HEAD'], files, worktree);
  await onPaths(['add', '-A'], files, worktree);
  const chosen = new Set(files);
  const among = async (args: string[]) => (await git(['diff', '--name-only', '--no-renames', '-z', ...args], { cwd: worktree })).split('\0').some((p) => chosen.has(p));
  if (base && !(await among(['--cached', 'HEAD']))) {
    // The agent committed these files already: its own commits are what lands.
    const head = (await git(['rev-parse', 'HEAD'], { cwd: worktree })).trim();
    if (head !== base && (await among([base, head]))) return head;
  }
  await onPaths(['commit', '-m', message], files, worktree);
  return (await git(['rev-parse', 'HEAD'], { cwd: worktree })).trim();
}

/** RV-08: keep the final patch, then remove the worktree, the branch and the checkpoint refs. */
export async function discardWorktree(opts: {
  repo: string;
  worktree: string;
  branch: string | null;
  baseCommit: string;
  sessionId: string;
  patchPath: string;
  /** PL-13: move the worktree here instead of deleting it in place; `onTrashed` says where it went. */
  trashDir?: string;
  onTrashed?: (moved: string) => void;
}): Promise<string | null> {
  let saved: string | null = null;
  // Only a worktree folder that is really gone has nothing to keep. Any other failure to keep the patch stops
  // the discard before anything is removed: a worktree is never deleted without its patch.
  if (await stat(opts.worktree).then(() => true, () => false)) {
    if (await halfRemoved(opts.worktree)) {
      // An earlier discard kept the patch, then stopped on a file it could not delete: Git has nothing left to put
      // in a patch, so the patch it kept stays and the rest of the folder goes.
      saved = (await stat(opts.patchPath).then(() => true, () => false)) ? opts.patchPath : null;
    } else {
      await keepFinalPatch(opts.worktree, opts.baseCommit, opts.patchPath).catch((err: Error) => {
        if (!(err instanceof GitError)) throw err;
        throw new Error(`ADE could not save the final patch, so it kept the worktree and removed nothing. ${(err.stderr.trim() || err.message).split('\n').pop()}`);
      });
      saved = opts.patchPath;
    }
  }
  const [moved] = await Promise.all([
    removeWorktree(opts.repo, opts.worktree, opts.branch, opts.trashDir),
    deleteRefs(opts.repo, `refs/ade/checkpoints/${opts.sessionId}/`),
  ]);
  if (moved) opts.onTrashed?.(moved);
  return saved;
}

/**
 * RV-08: writes the worktree's final patch (tracked and untracked files, minus ignored ones) to `patchPath`, or
 * throws a plain-words error with nothing removed. Git cannot put a separate repository inside the worktree (an
 * untracked folder with its own `.git`) into a patch, and one with no commit even stops `git add`; such folders
 * are left out of the patch, copied whole next to it (`<patch>-repos/`) and named at the top of the patch, where
 * `git apply` ignores the text.
 */
async function keepFinalPatch(worktree: string, baseCommit: string, patchPath: string): Promise<void> {
  const nested = (await untrackedFiles(worktree)).filter((p) => p.endsWith('/')).map((p) => p.replace(/\/+$/, ''));
  const dir = await tempDir(worktree, 'ade-index-');
  let patch: Buffer;
  try {
    const realIndex = outputPath(worktree, (await git(['rev-parse', '--git-path', 'index'], { cwd: worktree })).trim());
    await copyIndex(realIndex, join(dir, 'index'));
    const env = { GIT_INDEX_FILE: join(dir, 'index') };
    try {
      await addAll(worktree, env, [], nested);
    } catch (err) {
      const stderr = err instanceof GitError ? err.stderr : '';
      const unreadable = [...new Set([...stderr.matchAll(/unable to index file '([^']+)'/g)].map((m) => m[1]!))];
      if (unreadable.length) {
        throw new Error(`ADE could not read ${unreadable.join(', ')}, so it kept the worktree and removed nothing. Close the program that has ${unreadable.length === 1 ? 'the file' : 'the files'} open, then try again.`);
      }
      throw err;
    }
    const tree = (await git(['write-tree'], { cwd: worktree, env })).trim();
    patch = await diffPatch(worktree, baseCommit, tree);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  await mkdir(dirname(patchPath), { recursive: true });
  if (nested.length) {
    const copies = `${patchPath.replace(/\.patch$/, '')}-repos`;
    try {
      for (const p of nested) await copyDir(join(worktree, p), join(copies, p));
    } catch (err) {
      throw new Error(`ADE could not copy the separate Git ${nested.length === 1 ? 'repository' : 'repositories'} ${nested.join(', ')} out of the worktree, so it kept the worktree and removed nothing. ${(err as Error).message}`);
    }
    const note = [`ADE: these folders are separate Git repositories, so they are not in this patch. A full copy of each is in ${copies}`, ...nested.map((p) => `  ${p}`), '', ''].join('\n');
    patch = Buffer.concat([Buffer.from(note, 'utf8'), patch]);
  }
  await writeFile(patchPath, patch);
}

// ------------------------------------------------------------------------------------------------ RV-22 Landings

/** A blob id, or null when there is no file. */
export type BlobId = string | null;

/** One changed path of `git status`, tracked or untracked, and whether a file is there now. */
export interface StatusEntry {
  path: string;
  exists: boolean;
}

/**
 * RV-22: the checkout's `HEAD`, branch and changed paths (tracked and untracked, ignored left out) in one
 * `git status --porcelain=v2 -z --branch --untracked-files=all`. The old path of a rename counts as changed and gone.
 */
export async function statusPaths(cwd: string): Promise<{ head: string | null; branch: string | null; entries: StatusEntry[] }> {
  const tokens = (await git(['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all'], { cwd })).split('\0');
  let head: string | null = null;
  let branch: string | null = null;
  const entries: StatusEntry[] = [];
  const rest = (line: string, fields: number) => {
    let at = -1;
    for (let i = 0; i < fields; i++) {
      at = line.indexOf(' ', at + 1);
      if (at === -1) return '';
    }
    return line.slice(at + 1);
  };
  for (let i = 0; i < tokens.length; i++) {
    const line = tokens[i]!;
    if (!line) continue;
    if (line.startsWith('# branch.oid ')) {
      const oid = line.slice(13).trim();
      head = /^[0-9a-f]{40,64}$/.test(oid) ? oid : null;
    } else if (line.startsWith('# branch.head ')) {
      const name = line.slice(14).trim();
      branch = name === '(detached)' ? null : name;
    } else if (line.startsWith('? ')) entries.push({ path: line.slice(2), exists: true });
    else if (line.startsWith('1 ') || line.startsWith('2 ')) {
      const xy = line.slice(2, 4);
      const path = rest(line, line.startsWith('1 ') ? 8 : 9);
      const gone = xy[1] === 'D' || (xy[0] === 'D' && xy[1] === '.');
      entries.push({ path, exists: !gone });
      if (line.startsWith('2 ')) {
        const old = tokens[++i];
        if (old) entries.push({ path: old, exists: false });
      }
    } else if (line.startsWith('u ')) {
      const xy = line.slice(2, 4);
      entries.push({ path: rest(line, 10), exists: xy !== 'DD' && xy !== 'UD' });
    }
  }
  return { head, branch, entries };
}

/**
 * RV-22: the blob Git would store for each working file (`hash-object --stdin-paths`, so the path's filters and
 * line-ending rules apply), null for a missing file. `write` also stores the blobs, so they can be restored later.
 */
export async function workingBlobs(cwd: string, paths: readonly string[], write = false): Promise<Map<string, BlobId>> {
  const out = new Map<string, BlobId>();
  const present: string[] = [];
  const links: string[] = [];
  const root = resolve(cwd);
  for (const p of new Set(paths)) {
    const full = resolve(root, p);
    if (p.includes('\n') || !full.startsWith(root + sep)) {
      out.set(p, null);
      continue;
    }
    const st = await lstat(full).catch(() => null);
    if (st?.isFile()) present.push(p);
    else if (st?.isSymbolicLink()) links.push(p);
    else out.set(p, null);
  }
  for (const p of links) out.set(p, await linkBlob(root, p));
  if (!present.length) return out;
  const res = await git(['hash-object', ...(write ? ['-w'] : []), '--stdin-paths'], { cwd: root, input: `${present.join('\n')}\n` });
  const ids = res.split('\n').map((l) => l.trim()).filter(Boolean);
  present.forEach((p, i) => out.set(p, ids[i] ?? null));
  return out;
}

/** The blob Git stores for a symbolic link: where it points, not what is there. */
async function linkBlob(cwd: string, path: string): Promise<BlobId> {
  const dir = await tempDir(cwd, 'ade-index-');
  try {
    const env = { GIT_INDEX_FILE: join(dir, 'index') };
    await git(['update-index', '--add', '-z', '--stdin'], { cwd, env, input: `${path.replace(/\\/g, '/')}\0` });
    return /^\d+ ([0-9a-f]+) /.exec(await git(['ls-files', '-s', '-z'], { cwd, env }))?.[1] ?? null;
  } catch {
    return null; // a folder on the way there is a link itself
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** RV-22: the blob of each path in a commit (one `cat-file --batch-check`), null where the commit has no file. */
export async function blobsAt(cwd: string, commit: string, paths: readonly string[]): Promise<Map<string, BlobId>> {
  const out = new Map<string, BlobId>();
  const asked = [...new Set(paths)].filter((p) => !p.includes('\n'));
  for (const p of paths) out.set(p, null);
  if (!asked.length) return out;
  const res = await git(['cat-file', '--batch-check=%(objectname) %(objecttype)'], { cwd, input: asked.map((p) => `${commit}:${p.replace(/\\/g, '/')}`).join('\n') + '\n' });
  const lines = res.split('\n').filter((l) => l.length);
  asked.forEach((p, i) => {
    const [sha, type] = (lines[i] ?? '').trim().split(' ');
    out.set(p, type === 'blob' && sha && /^[0-9a-f]{40,64}$/.test(sha) ? sha : null);
  });
  return out;
}

/**
 * RV-22: a commit (no parent, ADE's identity) whose tree holds the given blobs at the given paths, so Git keeps
 * them while a ref points at it. Built with a temporary index; no index or branch of the repository is touched.
 */
export async function keepBlobs(cwd: string, entries: readonly { path: string; sha: string }[], message: string): Promise<string> {
  const dir = await tempDir(cwd, 'ade-index-');
  try {
    const env = { GIT_INDEX_FILE: join(dir, 'index') };
    const info = entries.map((e) => `100644 ${e.sha}\t${e.path}\0`).join('');
    if (info) await git(['update-index', '--add', '-z', '--index-info'], { cwd, env, input: info });
    const tree = (await git(['write-tree'], { cwd, env })).trim();
    return (await git(['commit-tree', tree, '-m', message], { cwd, env: { ...env, ...CHECKPOINT_IDENTITY } })).trim();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function insideRoot(cwd: string, path: string): string {
  const root = resolve(cwd);
  const full = resolve(root, path);
  if (!full.startsWith(root + sep) || path.includes('\0')) throw new Error('The path is not inside the checkout.');
  return full;
}

/** A blob as a working file would hold it (`cat-file --filters --path`), so line endings match a checkout. */
async function workingForm(cwd: string, path: string, sha: string): Promise<Buffer> {
  return git(['cat-file', '--filters', `--path=${path.replace(/\\/g, '/')}`, sha], { cwd, binary: true });
}

/**
 * RV-22: puts one working file to a blob through the path's filters, or deletes it (and folders it leaves empty)
 * for null. Never touches the index. `mode` says whether it is a link or a program; without it, the same file in the
 * commit `like` or HEAD does, and a link that is there stays one.
 */
export async function writeBlob(cwd: string, path: string, sha: BlobId, as: { mode?: string | undefined; like?: string } = {}): Promise<void> {
  const full = insideRoot(cwd, path);
  if (sha === null) {
    await rm(full, { force: true });
    const root = resolve(cwd);
    for (let dir = dirname(full); dir.startsWith(root + sep); dir = dirname(dir)) {
      if (!(await rmdir(dir).then(() => true, () => false))) break;
    }
    return;
  }
  const mode = as.mode ?? (await modeOf(cwd, path, sha, as.like, full));
  if (await needsGit(full, mode)) return placeEntry(cwd, path, { mode, sha });
  const content = await workingForm(cwd, path, sha);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, content);
}

async function modeOf(cwd: string, path: string, sha: string, like: string | undefined, full: string): Promise<string> {
  const name = path.replace(/\\/g, '/');
  const known = await Promise.all([...(like ? [like] : []), 'HEAD'].map(async (c) => (await entriesAt(cwd, c, [name])).get(name)));
  const same = known.find((e) => e?.sha === sha);
  if (same) return same.mode;
  if ((await lstat(full).catch(() => null))?.isSymbolicLink()) return LINK;
  return known.some((e) => e?.mode === EXECUTABLE) ? EXECUTABLE : '100644';
}

/**
 * RV-22: a three-way merge into one working file with `git merge-file`: the file as it is now, `base` (what the
 * change starts from) and `other` (where it goes). The result is written back, conflict markers included, and the
 * index is never touched. Returns the number of conflicts, or null when it cannot merge (a side has no file).
 */
export async function mergeInto(cwd: string, path: string, base: BlobId, other: BlobId): Promise<number | null> {
  const full = insideRoot(cwd, path);
  if (base === null || other === null) return null;
  const st = await stat(full).catch(() => null);
  if (!st?.isFile()) return null;
  const dir = await tempDir(cwd, 'ade-merge-');
  try {
    const b = join(dir, 'base');
    const o = join(dir, 'other');
    // Both sides take the line endings the file has on disk now, whatever the filters would write.
    const crlf = (await readFile(full)).includes('\r\n');
    const eol = (buf: Buffer) => {
      const lf = buf.toString('latin1').replace(/\r\n/g, '\n');
      return Buffer.from(crlf ? lf.replace(/\n/g, '\r\n') : lf, 'latin1');
    };
    const raw = async (sha: string) => (looksBinary(await blobContent(cwd, sha)) ? await workingForm(cwd, path, sha) : eol((await blobContent(cwd, sha)) ?? Buffer.alloc(0)));
    await writeFile(b, await raw(base));
    await writeFile(o, await raw(other));
    const okCodes = Array.from({ length: 127 }, (_, i) => i + 1);
    const merged = await git(['merge-file', '-p', '-L', 'yours', '-L', 'landed', '-L', 'wanted', full, b, o], { cwd, binary: true, okCodes });
    await writeFile(full, merged);
    return merged.toString('latin1').split('\n').filter((l) => l.startsWith('<<<<<<< ')).length;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** RV-22: a merge, rebase, cherry-pick or revert in progress in the checkout, in words; null when none is. */
export async function operationInProgress(cwd: string): Promise<string | null> {
  const gitDir = outputPath(cwd, (await git(['rev-parse', '--git-dir'], { cwd })).trim());
  const has = async (name: string) => !!(await stat(join(gitDir, name)).catch(() => null));
  if ((await has('rebase-merge')) || (await has('rebase-apply'))) return 'A rebase is in progress in your checkout. Finish or abort it first.';
  if (await has('MERGE_HEAD')) return 'A merge is in progress in your checkout. Finish or abort it first.';
  if (await has('CHERRY_PICK_HEAD')) return 'A cherry-pick is in progress in your checkout. Finish or abort it first.';
  if (await has('REVERT_HEAD')) return 'A revert is in progress in your checkout. Finish or abort it first.';
  return null;
}
