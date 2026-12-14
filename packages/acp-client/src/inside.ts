import { lstat, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/** Whether `full` is `root` or lies under it. `relative` ignores case on Windows. A name such as `..notes` is inside. */
export function isWithin(root: string, full: string): boolean {
  const rel = relative(root, full);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

const missing = (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT' || (err as NodeJS.ErrnoException).code === 'ENOTDIR';

/**
 * The absolute path of `path` (relative to `root` or absolute) when it stays inside `root`, else null. Symbolic links
 * and Windows junctions count where they point: the real location of the deepest part that exists must be inside the
 * real root, and a link that points nowhere is refused (writing through it would create its target). ADE answers the
 * agent's file requests in its own process, outside any agent sandbox, so a link the agent made must not reach out.
 * `checkLinks: false` skips the file system (a folder on a remote machine).
 */
export async function insideRoot(root: string, path: string, checkLinks = true): Promise<string | null> {
  const full = isAbsolute(path) ? resolve(path) : resolve(root, path);
  if (!isWithin(root, full)) return null;
  if (!checkLinks) return full;
  const realRoot = await realpath(root).catch(() => resolve(root));
  const rest: string[] = [];
  let probe = full;
  for (;;) {
    try {
      const real = await realpath(probe);
      return isWithin(realRoot, rest.length ? join(real, ...rest) : real) ? full : null;
    } catch (err) {
      if (!missing(err)) throw err;
      // A dangling link: it exists, but what it points to does not.
      if (await lstat(probe).then(() => true, () => false)) return null;
      const parent = dirname(probe);
      if (parent === probe) return full;
      rest.unshift(basename(probe));
      probe = parent;
    }
  }
}
