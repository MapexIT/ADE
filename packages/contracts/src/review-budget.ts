import { z } from 'zod';

/**
 * PL-21: Review budget. A deterministic estimate, in minutes, of the review waiting per workspace (the unreviewed
 * changed lines of sessions that are finished but not landed or discarded), read at the user's own reading rate as
 * learnt on this machine. Over the budget, Warn says so and Hold makes new session starts wait.
 */

const Id = z.string().min(1).max(200);

/** The setting key (generic `settings.get` / `settings.set`; the host validates the value with `ReviewBudgetSettings`). */
export const REVIEW_BUDGET_SETTING = 'reviewBudget';
/** Host-kept: the reading rate learnt on this machine. Never leaves the machine. */
export const REVIEW_RATE_SETTING = 'reviewBudget.rate';
/** Host-kept: the sessions held by the budget, waiting as Queued. */
export const REVIEW_HELD_SETTING = 'reviewBudget.held';

export const ReviewBudgetMode = z.enum(['off', 'warn', 'hold']);
export type ReviewBudgetMode = z.infer<typeof ReviewBudgetMode>;

export const MIN_REVIEW_BUDGET_MINUTES = 5;
export const MAX_REVIEW_BUDGET_MINUTES = 600;
export const DEFAULT_REVIEW_BUDGET: ReviewBudgetSettings = { mode: 'warn', minutes: 60 };

export const ReviewBudgetSettings = z.object({
  mode: ReviewBudgetMode.default('warn'),
  minutes: z
    .number({ message: 'Type a whole number of minutes.' })
    .int('Type a whole number of minutes.')
    .min(MIN_REVIEW_BUDGET_MINUTES, `Use ${MIN_REVIEW_BUDGET_MINUTES} to ${MAX_REVIEW_BUDGET_MINUTES} minutes.`)
    .max(MAX_REVIEW_BUDGET_MINUTES, `Use ${MIN_REVIEW_BUDGET_MINUTES} to ${MAX_REVIEW_BUDGET_MINUTES} minutes.`)
    .default(60),
});
export type ReviewBudgetSettings = z.infer<typeof ReviewBudgetSettings>;

/** The stored budget, or the default when what is stored does not fit. */
export function readReviewBudget(raw: unknown): ReviewBudgetSettings {
  const parsed = ReviewBudgetSettings.safeParse(raw ?? {});
  return parsed.success ? parsed.data : DEFAULT_REVIEW_BUDGET;
}

/** The reading rate: weighted lines a minute, and how many review stretches it was learnt from (0: the default). */
export const ReadingRate = z.object({
  linesPerMinute: z.number().positive().max(1000),
  samples: z.number().int().nonnegative().max(1_000_000),
});
export type ReadingRate = z.infer<typeof ReadingRate>;

export const HeldSessions = z.array(Id).max(1000);

export const ReviewBudgetState = z.enum(['off', 'within', 'over']);
export type ReviewBudgetState = z.infer<typeof ReviewBudgetState>;

/** One finished session's waiting review. */
export const ReviewWaiting = z.object({
  sessionId: Id,
  /** Unreviewed changed lines read at the full rate. */
  lines: z.number().int().nonnegative(),
  /** Unreviewed lines read at the skim rate: lockfiles, pure moves and renames, whitespace-only changes. */
  skimLines: z.number().int().nonnegative(),
  /** Unreviewed changed files. */
  files: z.number().int().nonnegative(),
  minutes: z.number().nonnegative(),
  /** When it last finished a turn (ISO), or null when unknown. */
  finishedAt: z.string().nullable(),
});
export type ReviewWaiting = z.infer<typeof ReviewWaiting>;

export const ReviewNextReason = z.enum(['largest-share', 'oldest-finished']);
export type ReviewNextReason = z.infer<typeof ReviewNextReason>;

export const ReviewBudgetView = z.object({
  workspaceId: Id,
  settings: ReviewBudgetSettings,
  state: ReviewBudgetState,
  /** Whole minutes of review waiting, rounded up. */
  minutesWaiting: z.number().int().nonnegative(),
  sessions: z.array(ReviewWaiting),
  next: z.object({ sessionId: Id, reason: ReviewNextReason, words: z.string() }).nullable(),
  rate: ReadingRate.extend({ learnt: z.boolean() }),
  /** Sessions of this workspace the budget holds as Queued. */
  held: z.array(Id),
  /** Sessions whose changes could not be measured (no worktree, Git failed). */
  unmeasured: z.number().int().nonnegative(),
});
export type ReviewBudgetView = z.infer<typeof ReviewBudgetView>;

export const ReviewBudgetInputs = {
  get: z.object({ workspaceId: Id }),
  /**
   * Seconds the user spent on the Review screen of a session since the last report, with the window focused and
   * active. `start` begins a stretch (the reviewed lines now are its baseline) and counts no time.
   */
  reading: z.object({ sessionId: Id, seconds: z.number().min(0).max(3600), start: z.boolean().default(false) }),
  startAnyway: z.object({ sessionId: Id }),
};

export const ReviewBudgetChanged = z.object({ workspaceId: Id });
export type ReviewBudgetChanged = z.infer<typeof ReviewBudgetChanged>;
