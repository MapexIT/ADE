import { lstat, readdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { AttachableFiles, AttachScope } from '@ade/contracts';
import { git } from '@ade/git';
import { remoteFor } from '@ade/remote';

/** The most paths one list holds. What Git knows comes first and dependency folders last, so those are what is cut. */
export const MAX_ATTACHABLE = 40_000;
/** Walking folders Git ignores stops after this long. */
const WALK_MS = 5_000;
const AT_ONCE = 16;
/** Folders with thousands of files nobody attaches by hand: read after everything else. */
const LATE_DIRS = new Set(['node_modules', 'bin', 'obj', 'dist', 'out', '.venv', 'target']);

interface Entry {
  name: string;
  isDirectory(): boolean;
  isFile(): boolean;
  isSymbolicLink(): boolean;
}

const fsAt = (root: string) => {
  const remote = remoteFor(root);
  return {
    entries: (dir: string): Promise<Entry[]> => (remote ? remote.fs.readdirTypes(dir) : readdir(dir, { withFileTypes: true })),
    isFile: (path: string): Promise<boolean> => (remote ? remote.fs.stat(path) : stat(path)).then((s) => s.isFile(), () => false),
    isLink: (path: string): Promise<boolean> => (remote ? remote.fs.lstat(path) : lstat(path)).then((s) => s.isSymbolicLink(), () => false),
  };
};

const nul = (out: string) => out.split('\0').filter(Boolean);
const lsFiles = async (cwd: string, ...args: string[]) => nul(await git(['ls-files', ...args, '-z'], { cwd }));

/**
 * ST-03: the files that can be attached to a session's message. `git`: only what Git tracks in the worktree. `all`:
 * also new and ignored files, and the files that are only in the user's checkout (`checkout`), because a worktree
 * starts without what Git does not track. Paths are relative, with `/`.
 */
export async function attachableFiles(worktree: string, checkout: string | null, scope: AttachScope, max = MAX_ATTACHABLE): Promise<AttachableFiles> {
  if (scope === 'git') {
    const tracked = await lsFiles(worktree, '--cached');
    return { files: tracked.slice(0, max).sort(), checkout: [], truncated: tracked.length > max };
  }
  const other = checkout && resolve(checkout) !== resolve(worktree) ? checkout : null;
  const until = Date.now() + WALK_MS;
  const seen = new Set<string>();
  const found = { files: [] as string[], checkout: [] as string[] };
  const late: { root: string; into: string[]; dir: string }[] = [];
  let truncated = false;
  const add = (into: string[], path: string) => {
    if (seen.has(path)) return;
    if (seen.size >= max) {
      truncated = true;
      return;
    }
    seen.add(path);
    into.push(path);
  };

  /** Reads folders level by level. `deferLate` keeps dependency folders for the end. */
  const walk = async (root: string, into: string[], start: string[], deferLate: boolean) => {
    const fs = fsAt(root);
    let level = start;
    while (level.length) {
      const next: string[] = [];
      for (let i = 0; i < level.length; i += AT_ONCE) {
        if (seen.size >= max || Date.now() > until) {
          truncated = true;
          return;
        }
        const batch = level.slice(i, i + AT_ONCE);
        const read = await Promise.all(batch.map((dir) => fs.entries(join(root, dir)).catch(() => [] as Entry[])));
        for (const [n, entries] of read.entries()) {
          // Another worktree of a repository inside this one: its files are not this session's.
          if (entries.some((e) => e.name === '.git' && e.isFile())) continue;
          for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
            const path = `${batch[n]}/${e.name}`;
            if (e.name === '.git') continue;
            if (e.isDirectory()) {
              if (deferLate && LATE_DIRS.has(e.name)) late.push({ root, into, dir: path });
              else next.push(path);
            } else if (e.isFile() || (e.isSymbolicLink() && (await fs.isFile(join(root, path))))) add(into, path);
          }
        }
      }
      level = next;
    }
  };

  /** What `git ls-files --directory` printed: a folder ends with `/`. A linked folder looks like a file
   * on Linux and like a folder on Windows; it is left out on both, because its files belong to the place it links to. */
  const take = async (root: string, into: string[], listed: string[]) => {
    const fs = fsAt(root);
    const dirs: string[] = [];
    const loose: string[] = [];
    const folders: string[] = [];
    for (const path of listed) (path.endsWith('/') ? folders : loose).push(path.replace(/\/$/, ''));
    const linked = await Promise.all(folders.map((dir) => fs.isLink(join(root, dir))));
    folders.forEach((dir, n) => {
      if (linked[n]) return;
      if (LATE_DIRS.has(dir.split('/').pop()!)) late.push({ root, into, dir });
      else dirs.push(dir);
    });
    for (let i = 0; i < loose.length && seen.size < max; i += AT_ONCE) {
      const batch = loose.slice(i, i + AT_ONCE);
      const real = await Promise.all(batch.map((path) => fs.isFile(join(root, path))));
      batch.forEach((path, n) => real[n] && add(into, path));
    }
    await walk(root, into, dirs, true);
  };

  const [known, ignored, elsewhere] = await Promise.all([
    lsFiles(worktree, '--cached', '--others', '--exclude-standard'),
    lsFiles(worktree, '--others', '--ignored', '--exclude-standard', '--directory'),
    // The checkout is an extra: a folder that is gone does not take the list away.
    other ? lsFiles(other, '--others', '--directory').catch(() => []) : [],
  ]);
  for (const path of known.sort()) if (!path.endsWith('/')) add(found.files, path);
  await take(worktree, found.files, ignored);
  if (other) await take(other, found.checkout, elsewhere);
  for (const l of late) await walk(l.root, l.into, [l.dir], false);
  return { ...found, truncated };
}
