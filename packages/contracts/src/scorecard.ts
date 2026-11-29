import { z } from 'zod';

/**
 * HI-14 Scorecard: how each agent has done in one repository, folded from ADE's own stored events. Read-only; the
 * host computes it and the renderer only formats it. Agent ids are plain strings so a row for an agent ADE no
 * longer knows still shows.
 */

/** Days back from now; null is all history. */
export const ScorePeriod = z.union([z.literal(30), z.literal(90)]).nullable();
export type ScorePeriod = z.infer<typeof ScorePeriod>;

/** A count out of a total, always shown as "3 of 4 (75%)". */
export const ScoreRate = z.object({ n: z.number().int().nonnegative(), of: z.number().int().nonnegative() });
export type ScoreRate = z.infer<typeof ScoreRate>;

export const ScoreOutcome = z.enum(['landed', 'discarded', 'open']);
export type ScoreOutcome = z.infer<typeof ScoreOutcome>;

/** Below this many ended sessions a row or cell says "Few sessions" and draws no bar or shade. */
export const SCORE_FEW = 5;
/** Areas shown by name; the rest are folded into "Other". */
export const SCORE_AREAS = 8;
export const SCORE_OTHER_AREA = 'Other';
/** Files at the top of the repository. */
export const SCORE_TOP_AREA = 'Top level';
/** Newest sessions read per request. */
export const SCORE_MAX_SESSIONS = 500;

/** One session's facts: the evidence behind every number. */
export const ScoreSession = z.object({
  id: z.string(),
  title: z.string(),
  agentId: z.string(),
  createdAt: z.string(),
  outcome: ScoreOutcome,
  compareGroup: z.string().nullable(),
  turns: z.number().int().nonnegative(),
  corrections: z.number().int().nonnegative(),
  undone: z.number().int().nonnegative(),
  /** Permission requests the user had to answer (not a profile or a workspace rule). */
  asked: z.number().int().nonnegative(),
  claims: z.number().int().nonnegative(),
  /** Claims whose verdict is still open: unseen, stale, contradicted or refuted. */
  unsupported: z.number().int().nonnegative(),
  loops: z.number().int().nonnegative(),
  /** Sum of the durations of finished turns. */
  workingMs: z.number().nonnegative(),
  /** Null when no turn reported a cost. */
  costUsd: z.number().nonnegative().nullable(),
  /** Areas as the scorecard shows them (the busiest by name, the rest as "Other"). */
  areas: z.array(z.string()).max(20),
});
export type ScoreSession = z.infer<typeof ScoreSession>;

export const ScoreRow = z.object({
  agentId: z.string(),
  sessions: z.number().int().nonnegative(),
  landed: ScoreRate,
  few: z.boolean(),
  /** Median turns of landed sessions. */
  turnsMedian: z.number().nullable(),
  /** Mean corrections per session. */
  corrections: z.number().nullable(),
  undone: z.number().int().nonnegative(),
  askedPerTurn: z.number().nullable(),
  unsupported: ScoreRate,
  loops: z.number().int().nonnegative(),
  /** Median time working of ended sessions. */
  workingMsMedian: z.number().nullable(),
  /** Mean over the sessions that reported a cost; `costSessions` says how many did. */
  costUsdMean: z.number().nullable(),
  costSessions: z.number().int().nonnegative(),
});
export type ScoreRow = z.infer<typeof ScoreRow>;

export const ScoreCell = z.object({
  agentId: z.string(),
  area: z.string(),
  landed: ScoreRate,
  sessionIds: z.array(z.string()).max(SCORE_MAX_SESSIONS),
});
export type ScoreCell = z.infer<typeof ScoreCell>;

/** PL-03: one compare run (sessions started together from one prompt) and whose result was landed. */
export const ScoreCompareRun = z.object({
  group: z.string(),
  sessionIds: z.array(z.string()).max(10),
  /** Agents whose session was landed; empty when none was. */
  landedBy: z.array(z.string()).max(10),
  /** True while a session of the run is still open and none has been landed. */
  open: z.boolean(),
});
export type ScoreCompareRun = z.infer<typeof ScoreCompareRun>;

export const Scorecard = z.object({
  days: ScorePeriod,
  /** More sessions were created in the period than were read; the newest are counted. */
  truncated: z.boolean(),
  rows: z.array(ScoreRow).max(20),
  areas: z.array(z.string()).max(SCORE_AREAS + 1),
  cells: z.array(ScoreCell).max(20 * (SCORE_AREAS + 1)),
  compare: z.array(ScoreCompareRun).max(SCORE_MAX_SESSIONS),
  /** The sessions that needed the most steering, most first. */
  steering: z.array(z.string()).max(5),
  sessions: z.array(ScoreSession).max(SCORE_MAX_SESSIONS),
});
export type Scorecard = z.infer<typeof Scorecard>;

export const ScorecardInput = z.object({ workspaceId: z.string().min(1).max(200), days: ScorePeriod });
export type ScorecardInput = z.infer<typeof ScorecardInput>;
