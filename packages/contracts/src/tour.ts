import { z } from 'zod';

/**
 * RV-27 Review tour: a guided pass through a session's change set as ordered stops, built from ADE's own records
 * (turn checkpoints, ACP events, Git, RV-18 findings, RV-25 coverage) with no model call, so it is the same for every
 * agent. Kept in its own file so the IPC list only gains a few lines.
 */

const Id = z.string().min(1).max(200);

export const TOUR_LIMITS = {
  /** Stops in one tour; a change set beyond this is cut and the view says so. */
  stops: 2_000,
  /** Files in one stop (the Skim stop collects many). */
  items: 2_000,
  /** Stops marked (or unmarked) in one request. */
  mark: 2_000,
  key: 4_200,
  text: 600,
} as const;

/** Not reviewed, reviewed as it is now, or changed since it was reviewed (a later turn rewrote it). */
export const TourStopState = z.enum(['unreviewed', 'reviewed', 'changed']);
export type TourStopState = z.infer<typeof TourStopState>;

/** Why a file is in the closing Skim stop. */
export const SkimReason = z.enum(['lockfile', 'generated', 'rename', 'formatting', 'binary', 'mode', 'empty']);
export type SkimReason = z.infer<typeof SkimReason>;

/** One file of a stop: where its first changed line is and how much the stop changes in it. */
export const TourItem = z.object({
  path: z.string().max(4096),
  oldPath: z.string().max(4096).nullable(),
  /** 1-based first changed line on `side`; 0 when the file has no lines (binary, rename, mode change). */
  line: z.number().int().nonnegative(),
  side: z.enum(['new', 'old']),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  reason: SkimReason.nullable(),
});
export type TourItem = z.infer<typeof TourItem>;

/** What ADE's records say about a stop, in words. */
export const TourEvidence = z.object({
  /** The approval that allowed the edit, or why there is none. */
  approval: z.string().max(TOUR_LIMITS.text),
  /** The latest check of each kind (tests, build, lint, types) that ran after the change, or one line saying none did. */
  checks: z.array(z.string().max(TOUR_LIMITS.text)).max(4),
  /** Lines no test ran, from the RV-25 coverage result, or "No coverage data". */
  coverage: z.string().max(TOUR_LIMITS.text),
});
export type TourEvidence = z.infer<typeof TourEvidence>;

export const TourStop = z.object({
  /** Stable across turns: the file and the first prompt that wrote it (`skim` for the Skim stop). */
  key: z.string().min(1).max(TOUR_LIMITS.key),
  /** Hash of the stop's changed lines (and paths); a different one after a new turn means "Changed since you reviewed". */
  fingerprint: z.string().min(1).max(80),
  kind: z.enum(['change', 'skim']),
  /** Key of the stop's group in `TourView.groups`. */
  group: z.string().max(40),
  items: z.array(TourItem).max(TOUR_LIMITS.items),
  /** The prompts (turn indexes) whose edits this stop shows; more than one when a region was edited again. */
  turns: z.array(z.number().int().nonnegative()).max(200),
  role: z.enum(['sensitive', 'code', 'test', 'skim']),
  /** For a test file: the file it tests, shown just before it. */
  testOf: z.string().max(4096).nullable(),
  /** Changed files this one imports that the tour shows earlier. */
  imports: z.array(z.string().max(4096)).max(20),
  sensitive: z.array(z.object({ title: z.string().max(400), weight: z.enum(['close', 'look']) })).max(20),
  /** Some lines were changed by the turn without a reported edit (RV-17 "Not reported as an edit"). */
  unreported: z.boolean(),
  evidence: TourEvidence,
  state: TourStopState,
});
export type TourStop = z.infer<typeof TourStop>;

export const TourGroup = z.object({
  key: z.string().max(40),
  kind: z.enum(['turn', 'user', 'unknown', 'skim']),
  turnIndex: z.number().int().nonnegative().nullable(),
  /** The prompt's text, shortened. */
  prompt: z.string().max(TOUR_LIMITS.text).nullable(),
});
export type TourGroup = z.infer<typeof TourGroup>;

export const TourView = z.object({
  groups: z.array(TourGroup).max(TOUR_LIMITS.stops),
  /** In tour order. */
  stops: z.array(TourStop).max(TOUR_LIMITS.stops),
  reviewed: z.number().int().nonnegative(),
  changed: z.number().int().nonnegative(),
  /** Honest limits of this tour, for example stops left out beyond the limit. */
  notes: z.array(z.string().max(300)).max(10),
});
export type TourView = z.infer<typeof TourView>;

/** Stored in a `tour.reviewed` event: the stops marked (with the fingerprint seen) or unmarked. */
export const TourMark = z.object({ key: z.string().min(1).max(TOUR_LIMITS.key), fingerprint: z.string().max(80) });
export type TourMark = z.infer<typeof TourMark>;

export const TourEventFields = {
  reviewed: { stops: z.array(TourMark).min(1).max(TOUR_LIMITS.mark), on: z.boolean() },
};

export const TourInputs = {
  get: z.object({ sessionId: Id }),
  mark: z.object({ sessionId: Id, keys: z.array(z.string().min(1).max(TOUR_LIMITS.key)).min(1).max(TOUR_LIMITS.mark), on: z.boolean() }),
};
