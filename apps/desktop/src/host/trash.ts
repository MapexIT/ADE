import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * PL-13: closing a session moves its worktree here (a rename, instant on the same drive) and the folder is deleted in
 * the background, so the user never waits for thousands of files to go. Whatever is still here when the host starts
 * (ADE quit mid-delete) is swept then. It sits inside ADE's own worktrees folder, never inside a repository.
 */
export const trashDir = (worktreesDir: string): string => join(worktreesDir, '.trash');

const removing = new Set<string>();

/** Deletes a moved folder in the background; failures are left for the next sweep. */
export function purgeLater(path: string): void {
  if (removing.has(path)) return;
  removing.add(path);
  void rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    .catch(() => undefined)
    .finally(() => removing.delete(path));
}

/** Deletes everything left in the trash folder (in the background). */
export async function sweepTrash(worktreesDir: string): Promise<void> {
  const dir = trashDir(worktreesDir);
  for (const name of await readdir(dir).catch(() => [] as string[])) purgeLater(join(dir, name));
}

/** For tests: resolves once every background delete has finished. */
export async function trashSettled(): Promise<void> {
  while (removing.size) await new Promise((r) => setTimeout(r, 20));
}
