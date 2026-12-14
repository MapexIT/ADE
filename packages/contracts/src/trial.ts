import { z } from 'zod';

/**
 * RV-26 Try in checkout: a session's changes, at its latest state or an ended turn's checkpoint, written into the
 * user's own checkout as working-tree changes only. HEAD, the branch and the index are never touched, nothing is
 * committed, and a snapshot of the checkout (untracked files included) on a hidden ref restores it exactly. A trial
 * is not a landing. Kept in its own file so the IPC list and the event union only gain a few lines.
 */

const Id = z.string().min(1).max(200);
const Path = z.string().min(1).max(4096);

export const TRIAL_LIMITS = {
  /** Files one trial may write; a bigger change is landed, not tried. */
  files: 2000,
  /** Conflicts and changed files listed in a reply (the rest are counted). */
  listed: 500,
} as const;

/** The workspace setting that holds the active trial (with the session events, the source of the banner). */
export const TRIAL_SETTING = 'trial.active';
/** Hidden refs of a workspace's trial: `refs/ade/trials/<workspaceId>/{snapshot,shown,after,after-norm}`. */
export const trialRefPrefix = (workspaceId: string) => `refs/ade/trials/${workspaceId}/`;

export const TrialChange = z.enum(['added', 'modified', 'deleted']);
export type TrialChange = z.infer<typeof TrialChange>;

export const TrialFile = z.object({ path: Path, change: TrialChange });
export type TrialFile = z.infer<typeof TrialFile>;

export const TrialConflict = z.object({ path: Path, reason: z.string().max(300) });
export type TrialConflict = z.infer<typeof TrialConflict>;

/** What the checkout is showing; `turnNumber` is 1-based and null for a session with no ended turn yet. */
export const TrialState = z.object({
  id: Id,
  workspaceId: Id,
  sessionId: Id,
  sessionName: z.string().max(300),
  turnNumber: z.number().int().positive().nullable(),
  files: z.array(TrialFile).max(TRIAL_LIMITS.files),
  startedAt: z.string(),
  updatedAt: z.string(),
  /** The newest ended turn of the session when it is newer than the one shown ("Update to turn M"); else null. */
  newerTurn: z.number().int().positive().nullable(),
  /** True when ADE found this trial at start-up ("A trial was left in your checkout"). */
  leftOver: z.boolean(),
  /** True when the session can take edits (its worktree is there and no turn runs). */
  sessionTakesEdits: z.boolean(),
});
export type TrialState = z.infer<typeof TrialState>;

export const TrialView = z.object({ trial: TrialState.nullable() });
export type TrialView = z.infer<typeof TrialView>;

/** Whether Try in checkout is offered for a session (and turn), and why not, in words. */
export const TrialOffer = z.object({ reason: z.string().nullable() });
export type TrialOffer = z.infer<typeof TrialOffer>;

/** The preflight: the files a trial would write and those that conflict with the checkout's own changes. */
export const TrialPreflight = z.object({
  sessionName: z.string().max(300),
  turnNumber: z.number().int().positive().nullable(),
  files: z.array(TrialFile).max(TRIAL_LIMITS.listed),
  moreFiles: z.number().int().nonnegative(),
  conflicts: z.array(TrialConflict).max(TRIAL_LIMITS.listed),
  moreConflicts: z.number().int().nonnegative(),
  /** Why the trial cannot start at all (a Git operation in progress, another trial...), in words. */
  blocked: z.string().nullable(),
});
export type TrialPreflight = z.infer<typeof TrialPreflight>;

/** How a trial ended: put back exactly, or with the checkout's own edits kept in the session, kept in the checkout or thrown away. */
export const TrialOutcome = z.enum(['restored', 'kept-in-session', 'kept-in-checkout', 'thrown-away']);
export type TrialOutcome = z.infer<typeof TrialOutcome>;

/** The three choices Stop offers when files changed in the checkout during the trial. */
export const TrialStopChoice = z.enum(['keep-in-session', 'keep-in-checkout', 'throw-away']);
export type TrialStopChoice = z.infer<typeof TrialStopChoice>;

/**
 * A file changed in the checkout during the trial, as Stop listed it: its path and the content it had then
 * (`<mode>:<blob id>`, or `deleted`). Throw away sends back the list the user saw and discards exactly those.
 */
export const TrialSeenEdit = z.object({ path: Path, hash: z.string().min(1).max(100) });
export type TrialSeenEdit = z.infer<typeof TrialSeenEdit>;

/** Stop's reply: `stopped` false with `edited` set means the user must choose what happens to those files. */
export const TrialStopResult = z.object({
  stopped: z.boolean(),
  outcome: TrialOutcome.nullable(),
  edited: z.array(TrialFile).max(TRIAL_LIMITS.listed),
  moreEdited: z.number().int().nonnegative(),
  /** Every edit listed (the shown ones and the counted rest), each with its content as listed: what Throw away sends. */
  seen: z.array(TrialSeenEdit).max(TRIAL_LIMITS.files),
  /** Why Throw away was refused, in words (a file changed since the list was made); `edited` is then the fresh list. */
  refused: z.string().max(500).nullable(),
});
export type TrialStopResult = z.infer<typeof TrialStopResult>;

/** `turnIndex` is the 0-based index of an ended turn; null means the session's latest state. */
const Target = { sessionId: Id, turnIndex: z.number().int().nonnegative().nullable() };

export const TrialInputs = {
  get: z.object({ workspaceId: Id }),
  offer: z.object(Target),
  preflight: z.object(Target),
  start: z.object(Target),
  update: z.object({ workspaceId: Id }),
  /** `seen` is the list Stop showed (`TrialStopResult.seen`); Throw away requires it and discards only those edits. */
  stop: z
    .object({ workspaceId: Id, choice: TrialStopChoice.nullable(), seen: z.array(TrialSeenEdit).max(TRIAL_LIMITS.files).optional() })
    .refine((v) => v.choice !== 'throw-away' || v.seen !== undefined, { message: 'Throw away needs the list of edits that was shown', path: ['seen'] }),
};

/** The session events of a trial (their `sessionId` is the tried session). */
export const TrialEventFields = {
  started: { trialId: Id, turnNumber: z.number().int().positive().nullable(), checkpointRef: z.string().max(400), snapshotRef: z.string().max(400), files: z.array(Path).max(TRIAL_LIMITS.files) },
  updated: { trialId: Id, turnNumber: z.number().int().positive().nullable(), checkpointRef: z.string().max(400), files: z.array(Path).max(TRIAL_LIMITS.files) },
  stopped: { trialId: Id, outcome: TrialOutcome, keptFiles: z.array(Path).max(TRIAL_LIMITS.files) },
} as const;

export const TrialChanged = z.object({ workspaceId: Id });
export type TrialChanged = z.infer<typeof TrialChanged>;

/** What the top bar banner says. */
export function trialBannerText(t: Pick<TrialState, 'sessionName' | 'turnNumber' | 'leftOver'>): string {
  if (t.leftOver) return 'A trial was left in your checkout';
  return t.turnNumber === null ? `Your checkout is showing ${t.sessionName} at its latest state` : `Your checkout is showing ${t.sessionName} at turn ${t.turnNumber}`;
}

/** Said when Land, Discard or Undo turn meets an active trial of the session. */
export const TRIAL_STOP_FIRST = 'Your checkout is showing this session as a trial. Stop trying first.';
/** Said when something would write to a checkout that shows a trial. */
export const TRIAL_CHECKOUT_BUSY = 'Your checkout is showing a trial. Stop trying first.';
