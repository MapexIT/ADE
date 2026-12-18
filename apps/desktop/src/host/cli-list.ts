import { realpathSync } from 'node:fs';

/**
 * SR-10: which of an agent's CLI conversations belong to a repository. Agents record the folder a conversation ran in
 * as they found it, so a path is compared without regard to its separators, a trailing separator, the long-path prefix
 * and, on Windows, letter case. A conversation in a subfolder or in another worktree of the repository belongs to it too.
 */
const plain = (path: string, platform: NodeJS.Platform) => {
  const p = path.replace(/^\\\\\?\\/, '').replace(/\\/g, '/').replace(/\/+$/, '');
  return platform === 'win32' ? p.toLowerCase() : p;
};

/** A folder with every child under it: the filesystem root `/` (made empty by `plain`) is a prefix of everything. */
const under = (path: string, base: string) => (base === '' ? path.startsWith('/') : path.startsWith(`${base}/`));

/** Where a conversation ran, said against the repository: null at its root, else its subfolder or worktree; undefined when outside. */
export function placeIn(cwd: string, root: string, worktrees: readonly string[], platform: NodeJS.Platform = process.platform): string | null | undefined {
  const at = plain(cwd, platform);
  const shown = cwd.replace(/\\/g, '/').replace(/\/+$/, '');
  for (const [i, base] of [root, ...worktrees].entries()) {
    if (!base.trim()) continue;
    const b = plain(base, platform);
    const rest = at === b ? '' : under(at, b) ? shown.slice(shown.length - (at.length - b.length - 1)) : null;
    if (rest === null) continue;
    if (i === 0) return rest || null;
    const name = base.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() ?? base;
    return rest ? `worktree ${name}, ${rest}` : `worktree ${name}`;
  }
  return undefined;
}

/** The worktree folders `git worktree list --porcelain` names. */
export const worktreePaths = (porcelain: string): string[] => porcelain.split(/\r?\n/).flatMap((l) => (l.startsWith('worktree ') ? [l.slice(9).trim()] : []));

/** A folder as the system names it (a Windows short name such as `MTEKOR~1` made long, links followed); as given when it is gone. */
export function realPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}
