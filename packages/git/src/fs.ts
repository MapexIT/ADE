import * as local from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { remoteFor } from '@ade/remote';

/**
 * HI-17: the file operations the Git helpers use, sent to the machine the path is on. A path under a remote host's
 * stand-in folder goes to that host over its connection; every other path uses `node:fs/promises` as before.
 * Two-path operations need both paths on the same machine.
 */
function on(path: string) {
  return remoteFor(path)?.fs ?? null;
}

function same(a: string, b: string) {
  const ra = remoteFor(a);
  if (ra !== remoteFor(b)) throw Object.assign(new Error(`${a} and ${b} are on different machines.`), { code: 'EXDEV' });
  return ra?.fs ?? null;
}

export const mkdir = async (path: string, opts?: { recursive?: boolean }): Promise<void> => {
  const r = on(path);
  if (r) await r.mkdir(path, opts);
  else await local.mkdir(path, opts);
};
export const writeFile = (path: string, data: string | Uint8Array): Promise<void> => on(path)?.writeFile(path, data) ?? local.writeFile(path, data);
export const readFile = (path: string): Promise<Buffer> => on(path)?.readFile(path) ?? local.readFile(path);
export const unlink = (path: string): Promise<void> => on(path)?.unlink(path) ?? local.unlink(path);
export const rmdir = (path: string): Promise<void> => on(path)?.rmdir(path) ?? local.rmdir(path);
export const rm = (path: string, opts?: { recursive?: boolean; force?: boolean }): Promise<void> => on(path)?.rm(path, opts) ?? local.rm(path, opts);
export const stat = (path: string): Promise<{ atime: Date; mtime: Date; size: number; isFile(): boolean; isDirectory(): boolean }> => on(path)?.stat(path) ?? local.stat(path);
/** The entry itself: a symbolic link is not followed. */
export const lstat = (path: string): Promise<{ isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean }> => on(path)?.lstat(path) ?? local.lstat(path);
export const utimes = (path: string, atime: Date, mtime: Date): Promise<void> => on(path)?.utimes(path, atime, mtime) ?? local.utimes(path, atime, mtime);
export const copyFile = (from: string, to: string): Promise<void> => same(from, to)?.copyFile(from, to) ?? local.copyFile(from, to);
export const rename = (from: string, to: string): Promise<void> => same(from, to)?.rename(from, to) ?? local.rename(from, to);

/** A new temporary folder on the machine `near` is on (a remote worktree's temporary index stays on that machine). */
export async function tempDir(near: string, prefix: string): Promise<string> {
  const r = remoteFor(near);
  if (r) return r.fs.mkdtemp(join(await r.tmpdir(), prefix));
  return local.mkdtemp(join(tmpdir(), prefix));
}

/** A path Git printed for `cwd` (absolute, or relative to `cwd`), as a host path. */
export function outputPath(cwd: string, printed: string): string {
  const r = remoteFor(cwd);
  return r ? r.hostPath(cwd, printed) : resolve(cwd, printed.trim());
}

/** Copies a folder and everything in it, links as links. Local paths only: a remote path is refused (EXDEV). */
export async function copyDir(from: string, to: string): Promise<void> {
  if (on(from) || on(to)) throw Object.assign(new Error(`${from} is on a remote machine; ADE copies folders on this one only.`), { code: 'EXDEV' });
  await local.cp(from, to, { recursive: true, force: true, verbatimSymlinks: true });
}
