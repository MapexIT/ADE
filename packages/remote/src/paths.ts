import nodePath from 'node:path';

/**
 * HI-17: how the host names a file on a remote machine. Host code joins, splits and compares paths with `node:path`
 * everywhere, so a remote file gets a local-looking stand-in path under ADE's own data folder:
 *
 *   `<userData>/remote-hosts/<host>/home/me/project/src/a.ts`  <->  `me@devbox:/home/me/project/src/a.ts`
 *
 * Nothing is ever written there. Git, file reads and processes for such a path go to the remote machine through
 * its target (`targetFor`), which turns the stand-in back into the remote path. `<host>` keeps letters, digits,
 * `.`, `_` and `-`, and writes any other character as `~` and two hex digits, so the stand-in alone says which host
 * it is (the pty process needs no registry). Remote paths are POSIX; a drive letter (`C:/...`) is kept as its
 * own first segment so a Windows machine can stand in for the remote side in tests.
 */
export type PathApi = Pick<typeof nodePath, 'join' | 'relative' | 'isAbsolute' | 'sep' | 'resolve'>;

export const REMOTE_HOSTS_FOLDER = 'remote-hosts';

export function encodeHostSegment(destination: string): string {
  let out = '';
  for (const ch of Buffer.from(destination, 'utf8')) {
    const c = String.fromCharCode(ch);
    out += /[A-Za-z0-9._-]/.test(c) ? c : `~${ch.toString(16).padStart(2, '0')}`;
  }
  if (out === '.' || out === '..' || !out) throw new Error('Bad host');
  return out;
}

export function decodeHostSegment(segment: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < segment.length; i++) {
    if (segment[i] === '~') {
      bytes.push(parseInt(segment.slice(i + 1, i + 3), 16));
      i += 2;
    } else bytes.push(segment.charCodeAt(i));
  }
  return Buffer.from(bytes).toString('utf8');
}

/** The folder under which every stand-in path of one host sits. */
export const hostRoot = (base: string, destination: string, p: PathApi = nodePath): string => p.join(base, encodeHostSegment(destination));

/** Remote path segments: `/home/me` -> `home`, `me`; `C:/x` -> `C:`, `x`. */
function segments(remotePath: string): string[] {
  const norm = remotePath.replace(/\\/g, '/');
  if (!norm.startsWith('/') && !/^[A-Za-z]:(\/|$)/.test(norm)) throw new Error(`Not an absolute remote path: ${remotePath}`);
  const parts: string[] = [];
  for (const s of norm.split('/')) {
    if (!s || s === '.') continue;
    if (s === '..') parts.pop();
    else parts.push(s);
  }
  return parts;
}

/** The stand-in for a remote path. Pure. */
export function toVirtual(base: string, destination: string, remotePath: string, p: PathApi = nodePath): string {
  return p.join(hostRoot(base, destination, p), ...segments(remotePath));
}

/** The remote path a stand-in names below `root` (one host's folder), or null when it is not below it. Pure. */
export function fromVirtual(root: string, path: string, p: PathApi = nodePath): string | null {
  if (!p.isAbsolute(path)) return null;
  const full = p.resolve(path);
  const rel = p.relative(root, full);
  // `relative` gives the target itself when the two are on different drives (Windows).
  if (rel.startsWith('..') || rel === full) return null;
  const parts = rel ? rel.split(p.sep).filter(Boolean) : [];
  if (parts.length && /^[A-Za-z]:$/.test(parts[0]!)) return `${parts[0]}/${parts.slice(1).join('/')}`;
  return `/${parts.join('/')}`;
}

/** Which host and remote path a stand-in path names, from `base` (`<userData>/remote-hosts`). Pure. */
export function parseVirtual(base: string, path: string, p: PathApi = nodePath): { destination: string; remotePath: string } | null {
  if (!p.isAbsolute(path)) return null;
  const full = p.resolve(path);
  const rel = p.relative(base, full);
  if (!rel || rel.startsWith('..') || rel === full) return null;
  const [host] = rel.split(p.sep);
  if (!host) return null;
  const remotePath = fromVirtual(p.join(base, host), path, p);
  return remotePath === null ? null : { destination: decodeHostSegment(host), remotePath };
}

/** `devbox:/home/me/project`, for words and tooltips. */
export const remoteLabel = (destination: string, remotePath: string): string => `${destination}:${remotePath}`;
