import { RpcError, type Session } from '@ade/contracts';
import { CHECKPOINT_IDENTITY, git } from '@ade/git';
import type { Repositories } from './repositories.ts';

/**
 * RV-04, RV-11: a turn's checkpoint holds every file of the base the session had then. Once the session moved onto a
 * newer commit ("Move onto it", or Integrate's Resolve), putting such a checkpoint back would take the commits in
 * between back as well, and landing would revert them. So only the session's own changes of that moment are merged onto
 * the base it has now. Returns the checkpoint itself when the session did not move after `at`.
 */
export async function onCurrentBase(repos: Repositories, s: Session & { worktreePath: string; baseCommit: string }, checkpoint: string, at: string | null): Promise<string> {
  const from = at ? repos.audit.movedFrom(s.id, at) : null;
  if (!from || from === s.baseCommit) return checkpoint;
  const out = await git(['merge-tree', '--write-tree', '--name-only', '--no-messages', `--merge-base=${from}`, s.baseCommit, checkpoint], { cwd: s.worktreePath, okCodes: [1] });
  const [tree = '', ...conflicts] = out.split(/\r?\n/).filter(Boolean);
  if (conflicts.length) {
    throw new RpcError('moved_base', `The session moved onto a newer commit after that turn, and the turn's files clash with it in ${conflicts.slice(0, 5).join(', ')}${conflicts.length > 5 ? ` and ${conflicts.length - 5} more` : ''}. Nothing was changed. Ask the agent to take those changes back instead.`);
  }
  return (await git(['commit-tree', tree, '-p', s.baseCommit, '-m', 'ADE turn on the current base'], { cwd: s.worktreePath, env: CHECKPOINT_IDENTITY })).trim();
}
