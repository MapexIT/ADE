import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { git } from '@ade/git';

/**
 * At start-up: empties a service's temporary folder of worktrees left behind when ADE quit mid-run, then has Git
 * forget them in every workspace, so no detached worktree stays registered in the user's repository.
 */
export async function clearTempWorktrees(tmpRoot: string, workspaceRoots: string[]): Promise<void> {
  const names = await readdir(tmpRoot).catch(() => [] as string[]);
  if (!names.length) return;
  for (const name of names) await rm(join(tmpRoot, name), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined);
  for (const root of workspaceRoots) await git(['worktree', 'prune'], { cwd: root }).catch(() => undefined);
}
