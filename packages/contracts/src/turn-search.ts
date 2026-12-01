import { z } from 'zod';
import { BaselineProblem } from './baseline.ts';

/**
 * RV-21 Find the turn: for a failed check, which turn (or which of the user's own edits between turns) each failure
 * began in. ADE runs the check on the session's turn checkpoints in a temporary worktree, choosing points by halving,
 * and follows every failure by its SM-18 fingerprint. Results are `turnsearch.probed` and `turnsearch.finished`
 * session events; nothing else is stored. Kept in its own file so the IPC list only gains a few lines.
 */

const Id = z.string().min(1).max(200);

export const TURN_SEARCH_LIMITS = {
  /** Failures followed by name per search; the rest are counted as "not followed". */
  targets: 20,
  /** Problems stored per probe; more set `cut`. */
  problems: 50,
  /** The turn card's prompt and closing message. */
  text: 300,
  /** Files listed on the turn card. */
  files: 200,
  /** Points per session (one base, then at most two per turn). */
  points: 2001,
} as const;

/** `base`: the session's base commit. `user-edit`: a turn's start differs from the point before it. `turn-end`: a turn's end checkpoint. */
export const TurnPointKind = z.enum(['base', 'user-edit', 'turn-end']);
export type TurnPointKind = z.infer<typeof TurnPointKind>;

export const TurnPoint = z.object({
  index: z.number().int().nonnegative(),
  kind: TurnPointKind,
  /** The turn's index (0-based, as stored); null for the base. Shown as `turnIndex + 1`. */
  turnIndex: z.number().int().nonnegative().nullable(),
  commit: z.string().max(64),
  /** "Before the session", "Your edit before turn 5", "After turn 6". */
  label: z.string().max(80),
});
export type TurnPoint = z.infer<typeof TurnPoint>;

export const TurnProbeStatus = z.enum(['ran', 'could-not-run']);
export type TurnProbeStatus = z.infer<typeof TurnProbeStatus>;

/** One run of the check at one point. */
export const TurnProbe = z.object({
  pointIndex: z.number().int().nonnegative(),
  commit: z.string().max(64),
  status: TurnProbeStatus,
  /** Why it could not run ("setup failed (exit 1)", "took longer than 15 minutes"); null when it ran. */
  reason: z.string().max(300).nullable(),
  exitCode: z.number().int().nullable(),
  /** Followed failures first, then the rest, at most 50. */
  problems: z.array(BaselineProblem).max(TURN_SEARCH_LIMITS.problems),
  /** More problems were found than kept: a failure missing from the list is unknown here, not absent. */
  cut: z.boolean(),
  durationMs: z.number().int().nonnegative(),
  runs: z.union([z.literal(1), z.literal(2)]),
  /** With two runs: they agreed on pass or fail and on every problem. */
  steady: z.boolean(),
  /** With two runs that disagreed: the fingerprints that came and went between them (`#exit` for pass or fail). */
  flaky: z.array(z.string().max(1500)).max(TURN_SEARCH_LIMITS.problems).default([]),
});
export type TurnProbe = z.infer<typeof TurnProbe>;

/**
 * `turn` and `user-edit`: began at `pointIndex`. `before-session`: fails at the base commit. `came-and-went`: present at
 * one point and absent at a later one (`changes` lists every point where it changed). `not-steady`: two runs at one
 * point disagreed. `unplaced`: the points that would decide it could not run (`changes` lists them). `open`: not
 * decided yet (a cancelled search).
 */
export const TurnPlacementKind = z.enum(['turn', 'user-edit', 'before-session', 'came-and-went', 'not-steady', 'unplaced', 'open']);
export type TurnPlacementKind = z.infer<typeof TurnPlacementKind>;

export const TurnPlacement = z.object({
  /** Null: the check's exit code is followed, because its output has no problems ADE recognises. */
  target: BaselineProblem.nullable(),
  kind: TurnPlacementKind,
  pointIndex: z.number().int().nonnegative().nullable(),
  turnIndex: z.number().int().nonnegative().nullable(),
  changes: z.array(z.number().int().nonnegative()).max(TURN_SEARCH_LIMITS.points),
});
export type TurnPlacement = z.infer<typeof TurnPlacement>;

/** `estimating` is the renderer's own state between pressing Find the turn and Start; the host never returns it. */
export const TurnSearchState = z.enum(['idle', 'estimating', 'queued', 'running', 'cancelled', 'finished', 'stale', 'unsupported']);
export type TurnSearchState = z.infer<typeof TurnSearchState>;

export const TurnSearchView = z.object({
  sessionId: z.string(),
  configId: z.string(),
  state: TurnSearchState,
  points: z.array(TurnPoint).max(TURN_SEARCH_LIMITS.points),
  /** At most one per point: the probe the search uses there (stored, reused or the session's own last run). */
  probes: z.array(TurnProbe).max(TURN_SEARCH_LIMITS.points),
  placements: z.array(TurnPlacement).max(TURN_SEARCH_LIMITS.targets),
  expectedRuns: z.number().int().nonnegative(),
  expectedMs: z.number().int().nonnegative().nullable(),
  /** How long the check's last run in the session took, for the estimate's words. */
  lastMs: z.number().int().nonnegative().nullable(),
  runningPoint: z.number().int().nonnegative().nullable(),
  /** Runs made by the search in progress (the "run 2 of about 4"). */
  runsDone: z.number().int().nonnegative(),
  notFollowed: z.number().int().nonnegative(),
  /** The command in words, for "About 4 runs of pnpm test". */
  command: z.string().max(500),
  /** The session's turn count, for "Began in turn 7 of 12". */
  turnCount: z.number().int().nonnegative(),
  /** A sentence that ends a search or explains `unsupported` ("It passes at the last checkpoint. Run the check again."). */
  note: z.string().max(300).nullable(),
  /** The session ended or another state forbids starting; results stay readable. */
  readOnly: z.boolean(),
});
export type TurnSearchView = z.infer<typeof TurnSearchView>;

/** What the result panel shows for a placed failure. */
export const TurnCard = z.object({
  turnIndex: z.number().int().nonnegative(),
  /** The point's kind: a user edit has no prompt or closing message of its own. */
  kind: z.enum(['turn', 'user-edit']),
  prompt: z.string().max(TURN_SEARCH_LIMITS.text),
  closing: z.string().max(TURN_SEARCH_LIMITS.text),
  /** Files the point changed that the failure names. */
  namedFiles: z.array(z.string()).max(TURN_SEARCH_LIMITS.files),
  /** Every other file the point changed. */
  otherFiles: z.array(z.string()).max(TURN_SEARCH_LIMITS.files),
  /** The checkpoint of the point before: Fork from before it starts here. */
  previousCommit: z.string().max(64),
  /** Undo to before it is possible: the culprit is a turn (Undo restores the turn's start checkpoint). */
  canUndo: z.boolean(),
});
export type TurnCard = z.infer<typeof TurnCard>;

/** Per workspace. Off by default: every probe then costs two runs. */
export const TurnSearchSettings = z.object({ twice: z.boolean() });
export type TurnSearchSettings = z.infer<typeof TurnSearchSettings>;

export const turnSearchSettingsKey = (workspaceId: string) => `turnSearch.${workspaceId}`;

export const TurnSearchChanged = z.object({ sessionId: z.string(), configId: z.string() });
export type TurnSearchChanged = z.infer<typeof TurnSearchChanged>;

const Target = z.object({ sessionId: Id, configId: Id });

export const TurnSearchInputs = {
  get: Target,
  estimate: Target,
  start: Target,
  cancel: Target,
  /** `placement` is the index into the view's placements. */
  card: Target.extend({ placement: z.number().int().nonnegative().max(TURN_SEARCH_LIMITS.targets) }),
  prompt: Target.extend({ placement: z.number().int().nonnegative().max(TURN_SEARCH_LIMITS.targets) }),
  settingsGet: z.object({ workspaceId: Id }),
  settingsSet: z.object({ workspaceId: Id, settings: TurnSearchSettings }),
};
