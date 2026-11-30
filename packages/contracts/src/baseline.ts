import { z } from 'zod';

/**
 * RV-20 Baseline: a run of a check (RV-10) at a session's base commit, used to tell new failures from old ones.
 * Results are `baseline.checked` session events; nothing else is stored. Kept in its own file so the IPC list
 * only gains a few lines.
 */

const Id = z.string().min(1).max(200);

export const BASELINE_LIMITS = {
  /** Problems stored per `baseline.checked` event; more set `cut`. */
  problems: 200,
  /** A problem's text. */
  text: 240,
  /** A claim's quoted sentence. */
  quote: 240,
  /** Claims listed per session (one per turn, newest kept). */
  claims: 20,
  /** Check run configurations per request (the RV-10 limit). */
  configs: 20,
  /** The output shown when the base run could not tell. */
  detail: 2000,
} as const;

/** How the base run ended. Only `ran` gives an exit code that means anything. */
export const BaselineStatus = z.enum(['ran', 'setup-failed', 'not-found', 'timed-out', 'cancelled']);
export type BaselineStatus = z.infer<typeof BaselineStatus>;

/** One recognised problem (SM-18), as a baseline keeps it. The fingerprint never includes the line. */
export const BaselineProblem = z.object({
  fingerprint: z.string().max(1500),
  text: z.string().max(BASELINE_LIMITS.text),
  /** Relative to the worktree with `/` when ADE could place it; otherwise as printed, or null. */
  path: z.string().max(1024).nullable(),
  line: z.number().int().positive().nullable(),
});
export type BaselineProblem = z.infer<typeof BaselineProblem>;

/**
 * `new`: passes on the base, fails here. `before`: the same problems on the base. `mixed`: both fail, the problem
 * sets differ. `same-exit`: both fail and the problems cannot be compared. `unstable`: a second run here passed.
 * `unstable-base`: two base runs disagree. `unknown`: the base run could not start or finish.
 */
export const BaselineVerdict = z.enum(['new', 'before', 'mixed', 'same-exit', 'unstable', 'unstable-base', 'unknown']);
export type BaselineVerdict = z.infer<typeof BaselineVerdict>;

/** `changed`: in a file this session changed. `added`: in a file this session added (so it is always new). */
export const BaselineRow = BaselineProblem.extend({ note: z.enum(['changed', 'added']).nullable() });
export type BaselineRow = z.infer<typeof BaselineRow>;

export const BaselineCheckState = z.enum(['idle', 'queued', 'setup', 'running']);
export type BaselineCheckState = z.infer<typeof BaselineCheckState>;

export const BaselineCheck = z.object({
  configId: z.string(),
  name: z.string(),
  /** The session's latest run of this check. */
  here: z.object({ exitCode: z.number().int().nullable(), runId: z.string(), finishedAt: z.string() }),
  /** The newest base run for this base commit and command, from any session; null when there is none. */
  base: z
    .object({
      status: BaselineStatus,
      exitCode: z.number().int().nullable(),
      runId: z.string().nullable(),
      checkedAt: z.string(),
      /** The session that asked for the run, when it was another one (the result is reused). */
      fromSessionId: z.string().nullable(),
      /** The end of the output, when the base run could not tell. */
      detail: z.string().max(BASELINE_LIMITS.detail).nullable(),
    })
    .nullable(),
  verdict: BaselineVerdict.nullable(),
  fresh: z.object({ added: z.array(BaselineRow), before: z.array(BaselineRow), fixed: z.array(BaselineRow) }),
  /** Either output was cut, so the lists may be incomplete and nothing is listed as fixed. */
  cut: z.boolean(),
  state: BaselineCheckState,
});
export type BaselineCheck = z.infer<typeof BaselineCheck>;

/** An agent's sentence saying a failure was there before the session, and what the base runs say about it. */
export const BaselineClaim = z.object({
  turnIndex: z.number().int().nonnegative(),
  quote: z.string().max(BASELINE_LIMITS.quote),
  /** Per check: true when it fails on the base too, false when it passes there, null when the base could not tell. */
  results: z.array(z.object({ name: z.string(), confirmed: z.boolean().nullable() })),
});
export type BaselineClaim = z.infer<typeof BaselineClaim>;

export const BaselineView = z.object({
  /** Null for a session without a base commit (nothing to compare with). */
  baseCommit: z.string().nullable(),
  checks: z.array(BaselineCheck),
  claims: z.array(BaselineClaim).max(BASELINE_LIMITS.claims),
  /** Another session's base run in this workspace is ahead of this one. */
  waiting: z.boolean(),
  /** The session ended or has no worktree: results stay readable, the buttons are off. */
  readOnly: z.boolean(),
});
export type BaselineView = z.infer<typeof BaselineView>;

/** Per workspace: queue a base run whenever an after-turn check fails. Off by default (it costs CPU). */
export const BaselineSettings = z.object({ auto: z.boolean() });
export type BaselineSettings = z.infer<typeof BaselineSettings>;

export const baselineSettingsKey = (workspaceId: string) => `baseline.${workspaceId}`;

export const BaselineChanged = z.object({ workspaceId: z.string(), sessionId: z.string() });
export type BaselineChanged = z.infer<typeof BaselineChanged>;

export const BaselineInputs = {
  get: z.object({ sessionId: Id }),
  /** An empty `configIds` means every failing check. `force` runs the base again even when a result exists. */
  run: z.object({ sessionId: Id, configIds: z.array(Id).max(BASELINE_LIMITS.configs), force: z.boolean() }),
  cancel: z.object({ sessionId: Id }),
  rerunHere: z.object({ sessionId: Id, configId: Id }),
  prompt: z.object({ sessionId: Id }),
  settingsGet: z.object({ workspaceId: Id }),
  settingsSet: z.object({ workspaceId: Id, settings: BaselineSettings }),
};
