import type { GitBranch, GitGraph, GitOp, GitOpResult, GitOperation } from '@ade/contracts';

/** HI-18: the Git page's wording and small decisions. Pure, so it is unit tested without a window. */

export interface LastResult {
  op: GitOp | null;
  result: GitOpResult;
}

export const shortHash = (rev: string) => (/^[0-9a-f]{12,64}$/.test(rev) ? rev.slice(0, 7) : rev.replace(/^refs\/(heads|tags)\//, ''));
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** `origin/feature/x` as remote and branch, with the remote names the repository has (one may contain a slash). Pure. */
export function splitRemoteBranch(name: string, remotes: readonly string[]): { remote: string; branch: string } {
  const remote = [...remotes].sort((a, b) => b.length - a.length).find((r) => name.startsWith(`${r}/`)) ?? name.split('/')[0]!;
  return { remote, branch: name.slice(remote.length + 1) };
}

const OPERATION = { merge: 'Merging', rebase: 'Rebasing', 'cherry-pick': 'Cherry-picking', revert: 'Reverting', bisect: 'Bisecting', apply: 'Applying patches' } as const;
export const operationTitle = (o: GitOperation) => `${OPERATION[o.kind]}${o.step && o.total ? `, commit ${o.step} of ${o.total}` : ''}`;

/** What Git's "ours" and "theirs" mean here. In a rebase they are the other way round from what most people expect. Pure. */
export function sideWords(o: GitOperation | null): { ours: string; theirs: string } {
  if (o?.kind === 'rebase') return { ours: 'Use the version of the branch you rebase onto', theirs: 'Use your commit’s version' };
  if (o?.kind === 'cherry-pick') return { ours: 'Use this branch’s version', theirs: 'Use the picked commit’s version' };
  if (o?.kind === 'revert') return { ours: 'Use the current version', theirs: 'Use the version from before the commit' };
  if (!o) return { ours: 'Use the version that was here', theirs: 'Use the stashed version' };
  return { ours: 'Use this branch’s version', theirs: 'Use the other branch’s version' };
}

export interface NextStep {
  label: string;
  danger?: boolean;
  /** Run one after the other; a step that does not end well stops the rest. */
  ops?: GitOp[];
  tool?: 'identity';
}

/** What most people do next when Git refuses, offered as a button. Pure. */
export function nextSteps(last: LastResult | null): NextStep[] {
  if (!last || last.result.status !== 'failed' || !last.op) return [];
  const { op } = last;
  const said = `${last.result.message}\n${last.result.output}`;
  if (/Please tell me who you are|unable to auto-detect email|empty ident/i.test(said)) return [{ label: 'Set name and email', tool: 'identity' }];
  if (op.kind === 'branch-delete' && !op.force && /not fully merged/.test(said)) return [{ label: 'Delete anyway', danger: true, ops: [{ ...op, force: true }] }];
  if (op.kind === 'worktree-remove' && !op.force && /contains modified or untracked|use --force/.test(said)) return [{ label: 'Remove it with its changes', danger: true, ops: [{ ...op, force: true }] }];
  if (op.kind !== 'stash-apply' && op.kind !== 'apply-patch' && /would be overwritten|cannot pull with rebase|you have unstaged changes|index contains uncommitted|local changes/i.test(said))
    return [{ label: 'Stash my changes and try again', ops: [{ kind: 'stash-push', message: 'Before trying again', untracked: true, keepIndex: false, paths: [] }, op] }];
  if (op.kind === 'push' && /rejected|fetch first|non-fast-forward|stale info/.test(said))
    return [
      { label: 'Pull with rebase', ops: [{ kind: 'pull', mode: 'rebase', autostash: true }] },
      { label: 'Pull with merge', ops: [{ kind: 'pull', mode: 'merge', autostash: true }] },
    ];
  if (op.kind === 'pull' && op.mode === 'ff-only' && /fast-forward|diverg/i.test(said))
    return [
      { label: 'Rebase my commits on top', ops: [{ ...op, mode: 'rebase', autostash: true }] },
      { label: 'Merge instead', ops: [{ ...op, mode: 'merge', autostash: true }] },
    ];
  return [];
}

/** Local branches whose commits are all in the checkout's HEAD already, so deleting them loses nothing. Pure. */
export const mergedBranches = (graph: GitGraph | null, current: string | null): GitBranch[] =>
  (graph?.branches ?? []).filter((b) => b.kind === 'local' && !b.current && b.name !== current && !b.session && !b.worktree && b.ahead === 0);
