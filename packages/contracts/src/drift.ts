import { z } from 'zod';

/**
 * PL-12 Drift: what live sessions of one repository have added, compared with each other and with the repository at
 * their base. Findings are worked out from Git and stored events with no model; the first find per session is a
 * `drift.found` event and Intended is a `drift.seen` event. Kept in its own file so the IPC list only gains a few lines.
 */

const Id = z.string().min(1).max(200);

/**
 * Thresholds and caps. The line, character and overlap thresholds are first guesses: they need tuning on real
 * history before release (docs/DECISIONS.md, PL-12).
 */
export const DRIFT_LIMITS = {
  /** Working or ready sessions compared, most recently active first. */
  sessions: 8,
  /** A shared run of added lines counts from this many significant lines... */
  minLines: 6,
  /** ...or from this many characters (and at least two lines). */
  minChars: 240,
  /** A run must have at least this many different lines, so six copies of `x,` are not a finding. */
  minDistinctLines: 3,
  /** Declared names shorter than this are not compared. */
  minName: 4,
  /** Same request: Jaccard overlap of the first prompts' lower-cased words... */
  requestOverlap: 0.8,
  /** ...when each prompt has at least this many words. */
  requestMinWords: 12,
  /** A line found more often than this in one session's added code does not start a run (too common to mean anything). */
  commonLine: 20,
  /** Files larger than this (bytes) are left out. */
  fileBytes: 400 * 1024,
  /** A session with more added lines than this is skipped as "Too large to compare". */
  addedLines: 20_000,
  /** `git grep` patterns per session for Already in the repository. */
  patterns: 200,
  /** Base files read to confirm a repository match. */
  repositoryFiles: 20,
  /** Places listed in a Removed here, used there finding. */
  places: 5,
  /** Parsed diffs kept in memory, keyed by base and checkpoint. */
  cache: 16,
  /** The code in a drafted message or a Compare piece, in bytes. */
  promptBytes: 40 * 1024,
  /** Finding ids per `drift.found` event. */
  found: 50,
} as const;

/** How the host schedules a pass (milliseconds). Tests shorten them through the service. */
export const DRIFT_TIMING = {
  /** Turn ends close together are worked out once, this long after the last. */
  debounce: 5_000,
  /** At most one pass per workspace in this time. */
  minInterval: 30_000,
  /** `git grep` for Already in the repository gives up after this. */
  grepTimeout: 5_000,
} as const;

export const DriftKind = z.enum(['same-lines', 'near-lines', 'same-name', 'same-file', 'in-repository', 'removed-used', 'same-request']);
export type DriftKind = z.infer<typeof DriftKind>;

export const DriftState = z.enum(['new', 'changed-since', 'intended']);
export type DriftState = z.infer<typeof DriftState>;

/** One side of a finding. `sessionId` null means the repository at the session's base. Lines are 1-based. */
export const DriftSide = z.object({
  sessionId: z.string().nullable(),
  path: z.string(),
  line: z.number().int().nonnegative(),
  lines: z.number().int().nonnegative(),
});
export type DriftSide = z.infer<typeof DriftSide>;

export const DriftPlace = z.object({ path: z.string(), line: z.number().int().nonnegative() });
export type DriftPlace = z.infer<typeof DriftPlace>;

export const DriftFinding = z.object({
  /** Stable across passes: kind, the two sessions, the paths, the name and the run's first line. */
  id: z.string(),
  kind: DriftKind,
  a: DriftSide,
  b: DriftSide,
  /** The declared name for name findings, the work item for Same request; null otherwise. */
  name: z.string().nullable(),
  /** Lines of the run, or places for Removed here, used there; 0 for Same request. */
  lineCount: z.number().int().nonnegative(),
  /** A hash of the normalised text of both pieces: Intended holds until it changes. */
  hash: z.string(),
  state: DriftState,
  /** Removed here, used there: up to 5 places in the other session's new code. */
  places: z.array(DriftPlace),
});
export type DriftFinding = z.infer<typeof DriftFinding>;

export const DriftSkipReason = z.enum(['too-large', 'repository-not-checked', 'failed']);
export type DriftSkipReason = z.infer<typeof DriftSkipReason>;

export const DriftView = z.object({
  workspaceId: z.string(),
  /** The candidates compared, most recently active first; a working one is compared at its last checkpoint. */
  sessions: z.array(z.object({ id: z.string(), stillWorking: z.boolean() })),
  findings: z.array(DriftFinding),
  /** Sessions left out or only partly checked, with the reason. */
  skipped: z.array(z.object({ sessionId: z.string(), reason: DriftSkipReason })),
  /** When the pass ran (ISO time); empty before the first one. */
  at: z.string(),
});
export type DriftView = z.infer<typeof DriftView>;

export const DriftPiece = z.object({ title: z.string(), path: z.string(), line: z.number().int().nonnegative(), text: z.string() });
export type DriftPiece = z.infer<typeof DriftPiece>;

/** Compare: the two pieces of one finding, read-only. `cut` when either was capped. */
export const DriftPieces = z.object({ a: DriftPiece, b: DriftPiece, cut: z.boolean() });
export type DriftPieces = z.infer<typeof DriftPieces>;

/** Tell the agent: the drafted text for one session's message box. Nothing is sent. */
export const DriftPrompt = z.object({ text: z.string(), cut: z.boolean() });
export type DriftPrompt = z.infer<typeof DriftPrompt>;

export const DriftChanged = z.object({ workspaceId: z.string() });
export type DriftChanged = z.infer<typeof DriftChanged>;

export const DriftInputs = {
  /** `refresh` asks for a pass, which runs at most once in 30 s per workspace; otherwise the last result. */
  get: z.object({ workspaceId: Id, refresh: z.boolean().default(false) }),
  /** The workspace view narrowed to findings that name this session. */
  forSession: z.object({ sessionId: Id }),
  pieces: z.object({ findingId: Id }),
  prompt: z.object({ findingId: Id, sessionId: Id }),
  intended: z.object({ findingId: Id, sessionId: Id }),
};
