import { dirname, join, resolve, sep } from 'node:path';
import { rm, rmdir, stat, tempDir } from './fs.ts';
import { git, gitOutput } from './runner.ts';

/** HI-18: the files of a folder, for undo: which are the user's own business (ignored), and putting others back. */

/** What Git ignores in a folder: files, and folders with a `/` at the end when all of it is ignored. */
export async function ignoredByGit(cwd: string): Promise<string[]> {
  return (await git(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], { cwd })).split('\0').filter(Boolean);
}

/** Whether `path` is one of `list`, or inside one of its folders. Pure. */
export const isUnder = (list: readonly string[], path: string) => list.some((x) => x === path || (x.endsWith('/') && path.startsWith(x)));

export const onDisk = (cwd: string, path: string) => stat(join(cwd, path)).then(() => true, () => false);

/**
 * Makes `paths` as they are in `commit`, by Git itself, so modes, symbolic links and line endings come back right.
 * Deletions go first: a file can stand where a folder was. Returns what could not be done, in words.
 */
export async function checkoutPaths(cwd: string, commit: string, paths: readonly string[]): Promise<string[]> {
  const there = new Set((await git(['ls-tree', '-r', '-z', '--name-only', '--full-tree', commit], { cwd })).split('\0'));
  const root = resolve(cwd);
  const failed: string[] = [];
  for (const p of paths.filter((x) => !there.has(x))) {
    const file = resolve(root, p);
    if (!file.startsWith(root + sep)) continue;
    try {
      // A folder here is a submodule, or already something else; neither is undo's to delete.
      if ((await stat(file).catch(() => null))?.isDirectory()) continue;
      await rm(file, { force: true });
      for (let dir = dirname(file); dir !== root; dir = dirname(dir)) await rmdir(dir);
    } catch (err) {
      const code = (err as { code?: string }).code;
      // Stops at the first folder that is not empty.
      if (code !== 'ENOTEMPTY' && code !== 'EEXIST' && code !== 'ENOENT' && (await onDisk(cwd, p))) failed.push(`${p}: ${(err as Error).message}`);
    }
  }
  const write = paths.filter((x) => there.has(x));
  if (!write.length) return failed;
  const dir = await tempDir(cwd, 'ade-undo-');
  try {
    const env = { GIT_INDEX_FILE: join(dir, 'index') };
    await git(['read-tree', commit], { cwd, env });
    const r = await gitOutput(['checkout-index', '-f', '-z', '--stdin'], { cwd, env, input: `${write.join('\0')}\0` });
    if (r.code !== 0) failed.push(...r.stderr.split(/\r?\n/).filter(Boolean));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return failed;
}

/** The files one commit (or stash) changed, measured from its first parent. */
export async function filesOf(cwd: string, rev: string): Promise<string[]> {
  const out = await gitOutput(['show', '--first-parent', '-m', '--format=', '--no-renames', '--name-only', '-z', rev], { cwd });
  return out.code === 0 ? out.stdout.split('\0').map((p) => p.trim()).filter(Boolean) : [];
}

/** The first ignored file on disk that `rev` has in another version: Git overwrites those without a word. */
export async function ignoredInTheWay(cwd: string, rev: string, only: readonly string[] | null): Promise<string | null> {
  const ignored = await ignoredByGit(cwd);
  if (!ignored.length) return null;
  const out = await gitOutput(['ls-tree', '-r', '-z', '--full-tree', rev], { cwd });
  if (out.code !== 0) return null; // not a revision: the action itself says so
  for (const entry of out.stdout.split('\0')) {
    const tab = entry.indexOf('\t');
    const path = entry.slice(tab + 1);
    if (tab === -1 || (only !== null && !only.includes(path)) || !isUnder(ignored, path)) continue;
    if (!(await stat(join(cwd, path)).catch(() => null))?.isFile()) continue;
    const mine = (await gitOutput(['hash-object', '--', path], { cwd })).stdout.trim();
    if (mine !== entry.slice(0, tab).split(' ')[2]) return path;
  }
  return null;
}
