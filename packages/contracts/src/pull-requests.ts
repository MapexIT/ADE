import { z } from 'zod';
import { AgentId, SessionState } from './entities.ts';

/**
 * RV-19 Pull requests: the page that lists every pull request opened from a session, with one next step each. Kept
 * in its own file so the IPC list only gains a few lines. Everything here is read through the user's own `gh`.
 */

const Id = z.string().min(1).max(200);
const Sha = z.string().regex(/^[0-9a-f]{7,64}$/);

export const PR_LIMITS = {
  /** Rows on the page (one per session with a pull request). */
  rows: 500,
  /** Checks per pull request. */
  checks: 200,
  /** Comments per preview. */
  comments: 300,
  /** Characters of a comment body that are kept. */
  body: 4_000,
  /** The end of a failed step's log that is sent. */
  log: 6_000,
  /** Characters of an edited prompt. */
  prompt: 100_000,
  /** Commits listed in Bring into the worktree. */
  commits: 200,
  /** Files listed in Bring into the worktree. */
  files: 2_000,
  /** Entries kept in each ledger (what was sent to the agent). */
  ledger: 1_000,
} as const;

export const PrBucket = z.enum(['pass', 'fail', 'pending', 'skipping', 'cancel']);
export type PrBucket = z.infer<typeof PrBucket>;

/**
 * How the same workflow did on the base branch's latest completed run. `not-compared`: the check is not a GitHub
 * Actions job (a status from another service), so there is no workflow to compare with.
 */
export const PrOnBase = z.enum(['fails', 'passes', 'unknown', 'not-compared']);
export type PrOnBase = z.infer<typeof PrOnBase>;

export const PrCheck = z.object({
  name: z.string().max(300),
  /** The GitHub Actions workflow, or an empty string for a status from another service. */
  workflow: z.string().max(300),
  bucket: PrBucket,
  link: z.string().max(2000),
  onBase: PrOnBase,
  /** The turn (1-based) in which this check, failing on the current head, went to the agent; null when it did not. */
  sentInTurn: z.number().int().positive().nullable(),
});
export type PrCheck = z.infer<typeof PrCheck>;

export const PrComment = z.object({
  /** GitHub's id and a short hash of the body, so an edited comment counts as new. */
  id: z.string().min(1).max(300),
  kind: z.enum(['review', 'conversation', 'line']),
  author: z.string().max(200),
  bot: z.boolean(),
  /** Written by the signed-in user (left unticked). */
  mine: z.boolean(),
  body: z.string().max(PR_LIMITS.body),
  path: z.string().max(4096).nullable(),
  line: z.number().int().nullable(),
  outdated: z.boolean(),
  /** For review summaries: Approved, Changes requested or Commented. */
  state: z.string().max(40).nullable(),
});
export type PrComment = z.infer<typeof PrComment>;

/** The fifteen next steps of the spec, in priority order, plus the two states a row can be in without one. */
export const PrNextKind = z.enum([
  'merged',
  'closed',
  'unseen-commits',
  'diverged',
  'agent-working',
  'unpushed',
  'conflicts',
  'checks-fail',
  'checks-fail-base',
  'new-comments',
  'draft',
  'checks-running',
  'behind',
  'ready-to-merge',
  'waiting',
  /** The session was landed or discarded while the pull request is still open. */
  'session-ended',
  /** More than the per-refresh limit of pull requests that were not in the list: not looked up yet. */
  'not-checked',
]);
export type PrNextKind = z.infer<typeof PrNextKind>;

export const PrNextStep = z.object({
  kind: PrNextKind,
  /** The step in words, for example "2 checks fail" or "Behind main by 6 commits". */
  text: z.string().max(300),
  /** Whether the step is the user's to take (the count on the tab). */
  yours: z.boolean(),
});
export type PrNextStep = z.infer<typeof PrNextStep>;

export const PrState = z.enum(['open', 'draft', 'merged', 'closed']);
export type PrState = z.infer<typeof PrState>;

export const PrReview = z.object({
  /** APPROVED, CHANGES_REQUESTED, REVIEW_REQUIRED or null. */
  decision: z.string().max(40).nullable(),
  /** Who approved or requested changes (the latest review of each person). */
  by: z.array(z.string().max(200)).max(50),
  /** When the pull request was opened, for "No review yet (3 days)". */
  waitingSince: z.string().nullable(),
});
export type PrReview = z.infer<typeof PrReview>;

export const PrRow = z.object({
  sessionId: Id,
  sessionTitle: z.string(),
  agentId: AgentId,
  sessionState: SessionState,
  url: z.string().max(500),
  number: z.number().int().nullable(),
  title: z.string().max(500),
  branch: z.string().max(300),
  base: z.string().max(300),
  state: PrState,
  review: PrReview,
  checks: z.array(PrCheck).max(PR_LIMITS.checks),
  /** The commit ADE last pushed (or brought into the worktree). */
  pushedHead: z.string().max(64).nullable(),
  /** GitHub's head of the pull request. */
  remoteHead: z.string().max(64).nullable(),
  /** Commits on GitHub that the worktree does not have. */
  ahead: z.number().int().nonnegative(),
  /** Both GitHub and the worktree have commits the other lacks (a force push reads the same). */
  diverged: z.boolean(),
  /** Files in the worktree that differ from the pushed commit. */
  unpushedFiles: z.number().int().nonnegative(),
  behindBase: z.number().int().nonnegative(),
  conflicts: z.boolean(),
  /** Review comments not yet sent to the agent (resolved threads and the user's own left out). */
  newComments: z.number().int().nonnegative(),
  /** PL-08: the pull request number of the session this one started on top of. */
  stackedOn: z.number().int().nullable(),
  /** When GitHub merged or closed it, for the "Finished" fold. */
  finishedAt: z.string().nullable(),
  /** A short remark, for example "Tracking from now" on the first look. */
  note: z.string().max(300).nullable(),
  checkedAt: z.string().nullable(),
  next: PrNextStep,
});
export type PrRow = z.infer<typeof PrRow>;

export const PrProblem = z.enum(['no_gh', 'signed_out', 'not_github', 'offline']);
export type PrProblem = z.infer<typeof PrProblem>;

export const PrBoard = z.object({
  rows: z.array(PrRow).max(PR_LIMITS.rows),
  checkedAt: z.string().nullable(),
  problem: PrProblem.nullable(),
  /** The problem in one sentence, for the connection guide. */
  problemText: z.string().max(500).nullable(),
});
export type PrBoard = z.infer<typeof PrBoard>;

export const PrPreviewCheck = PrCheck.extend({
  /** `workflow` and `name` together: a check with the same name in two workflows is two checks. */
  key: z.string().max(700),
  /** The end of the failed steps' log. */
  log: z.string().max(PR_LIMITS.log + 200),
  ticked: z.boolean(),
});
export type PrPreviewCheck = z.infer<typeof PrPreviewCheck>;

export const PrChecksPreview = z.object({
  sessionId: Id,
  url: z.string(),
  base: z.string(),
  /** The head these checks ran on; sending is refused once GitHub's head moves on. */
  head: z.string().max(64),
  checks: z.array(PrPreviewCheck).max(PR_LIMITS.checks),
  prompt: z.string().max(PR_LIMITS.prompt),
});
export type PrChecksPreview = z.infer<typeof PrChecksPreview>;

export const PrPreviewComment = PrComment.extend({ ticked: z.boolean() });
export type PrPreviewComment = z.infer<typeof PrPreviewComment>;

export const PrCommentsPreview = z.object({
  sessionId: Id,
  url: z.string(),
  comments: z.array(PrPreviewComment).max(PR_LIMITS.comments),
  prompt: z.string().max(PR_LIMITS.prompt),
});
export type PrCommentsPreview = z.infer<typeof PrCommentsPreview>;

export const PrRemoteCommit = z.object({
  sha: z.string().max(64),
  author: z.string().max(200),
  bot: z.boolean(),
  subject: z.string().max(500),
  time: z.string(),
});
export type PrRemoteCommit = z.infer<typeof PrRemoteCommit>;

export const PrRemoteCommits = z.object({
  head: z.string().max(64).nullable(),
  commits: z.array(PrRemoteCommit).max(PR_LIMITS.commits),
  files: z.array(z.string()).max(PR_LIMITS.files),
  /** Uncommitted worktree changes that overlap the incoming files: nothing is changed while there are any. */
  blocked: z.array(z.string()).max(PR_LIMITS.files),
  diverged: z.boolean(),
});
export type PrRemoteCommits = z.infer<typeof PrRemoteCommits>;

export const PrBringInResult = z.object({
  ok: z.boolean(),
  blocked: z.array(z.string()).max(PR_LIMITS.files),
  /** The checkpoint taken before the fast-forward. */
  checkpoint: z.string().nullable(),
  head: z.string().nullable(),
});
export type PrBringInResult = z.infer<typeof PrBringInResult>;

export const PrMergeMethod = z.enum(['squash', 'merge', 'rebase']);
export type PrMergeMethod = z.infer<typeof PrMergeMethod>;

export const PrMergePreview = z.object({
  url: z.string(),
  title: z.string(),
  head: z.string().max(64),
  methods: z.array(PrMergeMethod).max(3),
  /** Unseen GitHub commits, unpushed changes, open receipt items and unseen sensitive changes, one line each. */
  warnings: z.array(z.string().max(1000)).max(200),
});
export type PrMergePreview = z.infer<typeof PrMergePreview>;

export const PrSendResult = z.object({ count: z.number().int().nonnegative(), turn: z.number().int().positive() });
export type PrSendResult = z.infer<typeof PrSendResult>;

export const PrChanged = z.object({ workspaceId: z.string() });
export type PrChanged = z.infer<typeof PrChanged>;

const Session = z.object({ sessionId: Id });

export const PrInputs = {
  board: z.object({ workspaceId: Id, refresh: z.boolean().default(false) }),
  checksPreview: Session,
  sendChecks: z.object({
    sessionId: Id,
    head: Sha,
    names: z.array(z.string().min(1).max(700)).min(1).max(PR_LIMITS.checks),
    prompt: z.string().trim().min(1).max(PR_LIMITS.prompt),
  }),
  commentsPreview: Session,
  sendComments: z.object({
    sessionId: Id,
    ids: z.array(z.string().min(1).max(300)).min(1).max(PR_LIMITS.comments),
    prompt: z.string().trim().min(1).max(PR_LIMITS.prompt),
  }),
  remoteCommits: Session,
  bringIn: Session,
  markReady: Session,
  mergePreview: Session,
  merge: z.object({ sessionId: Id, method: PrMergeMethod, head: Sha }),
};
