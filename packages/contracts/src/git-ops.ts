import { z } from 'zod';

/** CN-13: a Git setting or hook that can run a program and that the user has not accepted yet. */
export const GitTrustItem = z.object({
  id: z.string().max(1000),
  kind: z.enum(['setting', 'hook']),
  name: z.string(),
  file: z.string(),
  /** What it runs, with known secrets masked: the setting's value, or the start of the hook. */
  runs: z.string(),
  /** False for a hook that is a file of the project: it is changed there, like any other file. */
  canTurnOff: z.boolean(),
});
export type GitTrustItem = z.infer<typeof GitTrustItem>;
import { FileChange, SessionState } from './entities.ts';

/**
 * HI-18: every Git action of the Git page. One action is one `GitOp`; the host turns it into Git commands with
 * argument arrays, refuses it in words when a session or a trial would be damaged, and records it so it can be undone.
 */

const noControl = (s: string) => ![...s].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
/** A branch, tag or remote name. The host also asks `git check-ref-format`. Never starts with `-` (it would be an option). */
export const GitName = z
  .string()
  .min(1, 'a name')
  .max(200)
  .refine((s) => !s.startsWith('-') && noControl(s) && !/[\s~^:?*[\\]|\.\.|@\{|\/\/|^\/|\/$|\.$|\.lock$/.test(s), 'Git does not allow this name');
/** Anything Git resolves to a commit: a hash, a branch, `HEAD~2`, `origin/main`. */
export const GitRev = z.string().min(1).max(300).refine((s) => !s.startsWith('-') && noControl(s) && !/\s/.test(s), 'not a commit, branch or tag');
const Hash = z.string().regex(/^[0-9a-f]{7,64}$/, 'a commit hash');
const RepoPath = z.string().min(1).max(4096).refine((s) => !s.includes('\0'), 'a path');
const Paths = z.array(RepoPath).max(20_000);
const Message = z.string().max(50_000);
const AbsFolder = z.string().min(1).max(4096).refine((s) => !s.includes('\0') && !s.startsWith('-'), 'a folder');
/** Remote addresses. `ext::` and `-` forms run programs, so they are refused. */
const RemoteUrl = z.string().min(1).max(2000).refine((s) => !s.startsWith('-') && noControl(s) && !/^ext::/i.test(s), 'not a remote address');

export const RebaseStep = z.object({ hash: Hash, action: z.enum(['pick', 'reword', 'squash', 'fixup', 'drop']), message: Message.nullable().default(null) });
export type RebaseStep = z.infer<typeof RebaseStep>;

const op = <K extends string, S extends z.ZodRawShape>(kind: K, shape: S) => z.object({ kind: z.literal(kind), ...shape });

export const GitOp = z.discriminatedUnion('kind', [
  // Working files
  op('stage', { paths: Paths }), // empty: everything
  op('unstage', { paths: Paths }), // empty: everything
  op('discard', { paths: Paths.min(1) }),
  op('lines', { path: RepoPath, action: z.enum(['stage', 'unstage', 'discard']), diffId: z.string().max(80), lines: z.array(z.number().int().nonnegative()).min(1).max(200_000) }),
  op('ignore', { pattern: RepoPath, where: z.enum(['gitignore', 'exclude']) }),
  op('commit', { message: Message, amend: z.boolean(), all: z.boolean(), signoff: z.boolean(), allowEmpty: z.boolean(), noVerify: z.boolean() }),
  op('undo-commit', {}),
  op('restore-file', { rev: GitRev, path: RepoPath }),
  op('apply-patch', { patch: z.string().min(1).max(20_000_000), staged: z.boolean() }),
  // Branches
  op('branch-create', { name: GitName, from: GitRev.nullable(), checkout: z.boolean() }),
  op('switch', { branch: GitName }),
  op('checkout-remote', { remoteBranch: GitName, name: GitName }),
  op('detach', { rev: GitRev }),
  op('branch-rename', { from: GitName, to: GitName }),
  op('branch-delete', { branches: z.array(GitName).min(1).max(200), force: z.boolean() }),
  op('set-upstream', { branch: GitName, upstream: GitName.nullable() }),
  op('fast-forward', { branch: GitName }),
  op('merge', { rev: GitRev, mode: z.enum(['auto', 'no-ff', 'ff-only', 'squash']), message: Message.nullable() }),
  op('rebase', { onto: GitRev, autostash: z.boolean() }),
  op('rebase-plan', { head: Hash, base: Hash.nullable(), steps: z.array(RebaseStep).min(1).max(500) }), // oldest first; null: from the root
  // Commits
  op('cherry-pick', { hashes: z.array(Hash).min(1).max(200), recordOrigin: z.boolean(), noCommit: z.boolean() }), // oldest first
  op('revert', { hashes: z.array(Hash).min(1).max(200), noCommit: z.boolean() }), // newest first
  op('reset', { rev: GitRev, mode: z.enum(['soft', 'mixed', 'hard']) }),
  // Tags
  op('tag-create', { name: GitName, rev: GitRev, message: Message.nullable() }),
  op('tag-delete', { name: GitName }),
  // Remotes
  op('fetch', { remote: GitName.nullable(), prune: z.boolean(), tags: z.boolean() }),
  op('pull', { mode: z.enum(['ff-only', 'merge', 'rebase']), autostash: z.boolean() }),
  op('push', { remote: GitName, branch: GitName, remoteBranch: GitName, setUpstream: z.boolean(), force: z.boolean(), tags: z.boolean() }),
  op('push-tag', { remote: GitName, tag: GitName }),
  op('remote-branch-delete', { remote: GitName, branch: GitName }),
  op('remote-tag-delete', { remote: GitName, tag: GitName }),
  op('remote-add', { name: GitName, url: RemoteUrl }),
  op('remote-rename', { from: GitName, to: GitName }),
  op('remote-url', { name: GitName, url: RemoteUrl }),
  op('remote-remove', { name: GitName }),
  // Stashes
  op('stash-push', { message: Message, untracked: z.boolean(), keepIndex: z.boolean(), paths: Paths }),
  op('stash-apply', { sha: Hash, pop: z.boolean() }),
  op('stash-drop', { sha: Hash }),
  op('stash-branch', { sha: Hash, name: GitName }),
  // Worktrees
  op('worktree-add', { path: AbsFolder, branch: GitName.nullable(), newBranch: z.boolean(), from: GitRev.nullable() }), // null branch: detached
  op('worktree-remove', { path: AbsFolder, force: z.boolean() }),
  op('worktree-move', { path: AbsFolder, to: AbsFolder }),
  op('worktree-lock', { path: AbsFolder, reason: z.string().max(500).refine(noControl, 'one line') }),
  op('worktree-unlock', { path: AbsFolder }),
  op('worktree-prune', {}),
  op('worktree-repair', {}),
  // A merge, rebase, cherry-pick or revert in progress
  op('continue', {}),
  op('skip', {}),
  op('abort', {}),
  op('resolve', { paths: Paths.min(1), side: z.enum(['ours', 'theirs', 'as-is']) }),
  // Bisect
  op('bisect-start', { bad: GitRev, good: GitRev }),
  op('bisect-mark', { as: z.enum(['good', 'bad', 'skip']) }),
  op('bisect-reset', {}),
  // Submodules, settings, upkeep
  op('submodule-update', {}),
  op('submodule-sync', {}),
  op('identity', { name: z.string().min(1).max(200).refine(noControl, 'one line'), email: z.string().min(1).max(200).refine(noControl, 'one line') }),
  op('gc', {}),
  op('fsck', {}),
  // Anything else: the words after `git`, split into arguments by ADE and never given to a shell.
  op('command', { line: z.string().min(1).max(8000).refine((s) => !s.includes('\0'), 'a command') }),
]);
export type GitOp = z.infer<typeof GitOp>;
export type GitOpKind = GitOp['kind'];

export const GitOpResult = z.object({
  /** `conflicts`: Git stopped with files to resolve. `failed`: Git refused, and said why in `output`. */
  status: z.enum(['done', 'conflicts', 'failed']),
  /** What happened, in words. */
  message: z.string(),
  /** The Git commands that ran, as they would be typed. */
  commands: z.array(z.string()),
  output: z.string(),
  conflicts: z.array(z.string()),
  /** The record to give `git.undo`; null when there is nothing to undo or it cannot be undone (a push). */
  undoId: z.string().nullable(),
});
export type GitOpResult = z.infer<typeof GitOpResult>;

export const GitFileStatus = z.object({
  path: z.string(),
  oldPath: z.string().nullable(),
  /** Git's status letters for the index and the working file; null when unchanged on that side. */
  staged: z.enum(['A', 'M', 'D', 'R', 'C', 'T']).nullable(),
  unstaged: z.enum(['A', 'M', 'D', 'R', 'C', 'T', '?']).nullable(),
  /** Set while the file has a conflict: what each side did, in words. */
  conflict: z.string().nullable(),
  submodule: z.boolean(),
});
export type GitFileStatus = z.infer<typeof GitFileStatus>;

export const GitOperation = z.object({
  kind: z.enum(['merge', 'rebase', 'cherry-pick', 'revert', 'bisect', 'apply']),
  /** For a rebase: how far it is. */
  step: z.number().int().nullable(),
  total: z.number().int().nullable(),
});
export type GitOperation = z.infer<typeof GitOperation>;

const SessionRef = z.object({ id: z.string(), title: z.string(), state: SessionState });

export const GitWorktree = z.object({
  path: z.string(),
  branch: z.string().nullable(),
  head: z.string().nullable(),
  main: z.boolean(),
  locked: z.string().nullable(), // the reason, '' when none was given
  missing: z.boolean(),
  session: SessionRef.nullable(),
});
export type GitWorktree = z.infer<typeof GitWorktree>;

export const GitState = z.object({
  /** The folder the page acts on: the checkout or one of its worktrees. */
  worktree: z.string(),
  branch: z.string().nullable(),
  head: z.string().nullable(),
  upstream: z.string().nullable(),
  ahead: z.number().int(),
  behind: z.number().int(),
  files: z.array(GitFileStatus),
  filesTruncated: z.boolean(),
  operation: GitOperation.nullable(),
  remotes: z.array(z.object({ name: z.string(), fetchUrl: z.string(), pushUrl: z.string() })),
  tags: z.array(z.object({ name: z.string(), hash: z.string(), annotated: z.boolean() })),
  stashes: z.array(z.object({ sha: z.string(), message: z.string(), time: z.number() })),
  worktrees: z.array(GitWorktree),
  submodules: z.array(z.object({ path: z.string(), hash: z.string(), state: z.enum(['ok', 'not-initialised', 'different', 'conflict']) })),
  identity: z.object({ name: z.string(), email: z.string() }),
  /** Why changes in this folder are refused now (an agent works in it, a trial shows in it); null when they are not. */
  blocked: z.string().nullable(),
  undo: z.object({ id: z.string(), label: z.string() }).nullable(),
  redo: z.object({ id: z.string(), label: z.string() }).nullable(),
});
export type GitState = z.infer<typeof GitState>;

/** What an action would do, worked out without touching any file (`git merge-tree`). */
export const GitForecast = z.object({
  /** Commits that would be brought in (merge) or moved (rebase). */
  commits: z.number().int(),
  fastForward: z.boolean(),
  upToDate: z.boolean(),
  conflicts: z.array(z.string()),
  /** Set when ADE could not work it out. */
  unknown: z.string().nullable(),
});
export type GitForecast = z.infer<typeof GitForecast>;

export const GitHistoryEntry = z.object({
  id: z.string(),
  time: z.string(),
  label: z.string(),
  commands: z.array(z.string()),
  worktree: z.string(),
  status: z.enum(['done', 'conflicts', 'failed', 'undone']),
  canUndo: z.boolean(),
});
export type GitHistoryEntry = z.infer<typeof GitHistoryEntry>;

export const GitReflogEntry = z.object({ hash: z.string(), selector: z.string(), action: z.string(), time: z.number() });
export type GitReflogEntry = z.infer<typeof GitReflogEntry>;

export const GitListedCommit = z.object({ hash: z.string(), author: z.string(), time: z.number(), subject: z.string() });
export type GitListedCommit = z.infer<typeof GitListedCommit>;

export const GitBlameLine = z.object({ line: z.number().int(), hash: z.string(), author: z.string(), time: z.number(), summary: z.string(), text: z.string() });
export type GitBlameLine = z.infer<typeof GitBlameLine>;

const At = { workspaceId: z.string().min(1).max(200), worktree: AbsFolder.nullable() };

export const GitOpsInputs = {
  state: z.object(At),
  run: z.object({ ...At, op: GitOp }),
  cancel: z.object(At),
  undo: z.object({ ...At, id: z.string().min(1).max(80) }),
  history: z.object(At),
  workingDiff: z.object({ ...At, path: RepoPath, oldPath: RepoPath.nullable(), staged: z.boolean() }),
  forecast: z.object({ ...At, action: z.enum(['merge', 'rebase', 'cherry-pick', 'revert']), rev: GitRev }),
  rebasePlan: z.object({ ...At, from: Hash }),
  reflog: z.object({ ...At, ref: GitRev }),
  search: z.object({ ...At, text: z.string().max(500), by: z.enum(['message', 'author', 'content', 'file', 'hash']) }),
  compare: z.object({ ...At, from: GitRev, to: GitRev }),
  rangeDiff: z.object({ ...At, from: Hash, to: Hash, path: RepoPath, oldPath: RepoPath.nullable() }),
  blame: z.object({ ...At, rev: GitRev.nullable(), path: RepoPath }),
  patch: z.object({ ...At, hash: Hash }),
};

/** One side of a working file's diff: Git's own unified diff, and an id that changes when the diff does. */
export const GitWorkingDiff = z.object({ id: z.string(), patch: z.string(), binary: z.boolean(), tooLarge: z.boolean() });
export type GitWorkingDiff = z.infer<typeof GitWorkingDiff>;

export const GitRebasePlan = z.object({
  /** The parent of the oldest commit; null when that is the root. */
  base: z.string().nullable(),
  /** Where the branch was when this was read; the rewrite is refused when it has moved. */
  head: z.string(),
  commits: z.array(GitListedCommit.extend({ message: z.string(), pushed: z.boolean() })), // oldest first
  /** Why these commits cannot be edited, in words; null when they can. */
  refused: z.string().nullable(),
});
export type GitRebasePlan = z.infer<typeof GitRebasePlan>;

export const GitComparison = z.object({ from: z.string(), to: z.string(), mergeBase: z.string().nullable(), onlyFrom: z.array(GitListedCommit), onlyTo: z.array(GitListedCommit), files: z.array(FileChange) });
export type GitComparison = z.infer<typeof GitComparison>;
