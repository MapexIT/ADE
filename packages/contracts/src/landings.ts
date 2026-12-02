import { z } from 'zod';
import { BaselineProblem } from './baseline.ts';
import { SessionIdentity } from './session-identity.ts';

/**
 * RV-22 Landings: everything that landed from a session in a repository and what became of it. Landings are folded
 * from the audit log (`session.land.*` and `landing.*` rows); each `apply` landing keeps its patch and the blob of
 * every file before and after under `refs/ade/landings/<id>/`. Kept in its own file so the IPC list only gains a
 * few lines.
 */

const Id = z.string().min(1).max(200);
const Path = z.string().min(1).max(4096);

export const LANDINGS_LIMITS = {
  /** Landings listed on the page. */
  landings: 200,
  /** Landings ticked for one Try without, and tried by "Which landing broke it?". */
  tryLandings: 8,
  /** Checks per Try without. */
  checks: 12,
  /** Paths per Take back or Land again. */
  paths: 2000,
  /** Failures kept per check side. */
  problems: 200,
  /** Characters of a patch sent to the page (Copy patch). */
  patch: 2_000_000,
} as const;

/** A file's state now, from blob identities. */
export const LandingFileState = z.enum(['as-landed', 'changed-since', 'committed', 'taken-back', 'gone']);
export type LandingFileState = z.infer<typeof LandingFileState>;

/** `legacy`: an apply landing recorded before Landings existed (no blobs kept). */
export const LandingKind = z.enum(['apply', 'commit', 'keep', 'merged', 'legacy']);
export type LandingKind = z.infer<typeof LandingKind>;

/** The sentence a landing's files add up to (`landingSentence`). */
export const LandingState = z.enum([
  'in-checkout',
  'committed',
  'partly-committed',
  'changed-since',
  'taken-back',
  'partly-taken-back',
  'own-branch',
  'merged',
  'kept',
  'legacy',
]);
export type LandingState = z.infer<typeof LandingState>;

export const LandingFile = z.object({
  path: Path,
  added: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  /** Null for a landing whose files have no state (on its own branch, kept in place, recorded before Landings). */
  state: LandingFileState.nullable(),
  /** A later landing that also lists this file, when it is why the file changed since. */
  laterLandingId: z.string().nullable(),
  /** The commit that holds the landed file, when known. */
  commit: z.string().nullable(),
  /** Other uncommitted landings that list the same file. */
  alsoIn: z.array(z.string()),
});
export type LandingFile = z.infer<typeof LandingFile>;

export const LandingCarried = z.object({
  unreviewed: z.number().int().nonnegative(),
  receipts: z.number().int().nonnegative(),
  sensitive: z.number().int().nonnegative(),
  staleReads: z.number().int().nonnegative(),
});
export type LandingCarried = z.infer<typeof LandingCarried>;

export const Landing = z.object({
  id: z.string(),
  kind: LandingKind,
  /** Null when the audit row has no session (never for landings ADE records). */
  sessionId: z.string().nullable(),
  /** False when the session was deleted from history (HI-13); the landing stays listed. */
  sessionExists: z.boolean(),
  title: z.string(),
  identity: SessionIdentity.nullable(),
  agentId: z.string().nullable(),
  ts: z.string(),
  how: z.enum(['clean', 'three-way']).nullable(),
  /** The checkout's branch when it landed (null when detached or unknown). */
  checkoutBranch: z.string().nullable(),
  state: LandingState,
  /** The state in words, as the ledger and the detail show it. */
  sentence: z.string(),
  files: z.array(LandingFile),
  carried: LandingCarried,
  canTakeBack: z.boolean(),
  canLandAgain: z.boolean(),
  /** Why Take back, Land again and Try without are off, in words; null when they are on. */
  readOnlyReason: z.string().nullable(),
  /** The session branch, for a landing on its own branch. */
  branch: z.string().nullable(),
  /** The commit: on the session branch for `commit`, the one that holds every file for a committed landing. */
  commit: z.string().nullable(),
  /** The commit's subject, for the Committed group heading. */
  commitSubject: z.string().nullable(),
  pullRequest: z.number().int().nullable(),
  /** The patch is still kept under `refs/ade/landings/<id>/` (Open diff, Copy patch). */
  patchKept: z.boolean(),
});
export type Landing = z.infer<typeof Landing>;

export const LandingsSummary = z.object({
  changed: z.number().int().nonnegative(),
  asLanded: z.number().int().nonnegative(),
  changedSince: z.number().int().nonnegative(),
  fromNoSession: z.number().int().nonnegative(),
});
export type LandingsSummary = z.infer<typeof LandingsSummary>;

/** The setting for how long a settled landing's patch is kept. */
export const LandingsSettings = z.object({ retentionDays: z.union([z.literal(7), z.literal(30), z.literal(90)]) });
export type LandingsSettings = z.infer<typeof LandingsSettings>;
export const landingsSettingsKey = (workspaceId: string) => `landings.${workspaceId}`;

/** One side of a Try without comparison. */
export const TrySide = z.object({
  exitCode: z.number().int().nullable(),
  problems: z.array(BaselineProblem).max(LANDINGS_LIMITS.problems),
  cut: z.boolean(),
});
export type TrySide = z.infer<typeof TrySide>;

export const TryRowVerdict = z.enum(['gone', 'still', 'new']);
export type TryRowVerdict = z.infer<typeof TryRowVerdict>;

export const TryCheck = z.object({
  configId: z.string(),
  name: z.string(),
  without: TrySide.nullable(),
  rows: z.array(z.object({ name: z.string(), path: z.string().nullable(), verdict: TryRowVerdict })),
  /** The check's line in words ("typecheck fails because of this landing"). */
  verdict: z.string(),
});
export type TryCheck = z.infer<typeof TryCheck>;

/** What happened with one set of landings taken out. */
export const TryOutcome = z.object({
  landingIds: z.array(z.string()),
  checks: z.array(TryCheck),
  /** Landings whose patch did not come out cleanly; they get no verdict. */
  unclean: z.array(z.object({ landingId: z.string(), files: z.array(z.string()) })),
  /** The outcome in words ("Passes without it", "2 of 3 failures go away without it"). */
  verdict: z.string(),
});
export type TryOutcome = z.infer<typeof TryOutcome>;

export const TryRun = z.object({
  id: z.string(),
  workspaceId: z.string(),
  kind: z.enum(['try', 'culprit']),
  status: z.enum(['running', 'done', 'cancelled', 'failed']),
  /** What runs now, in words ("Running typecheck without Kestrel's landing"). */
  step: z.string(),
  startedAt: z.string(),
  landingIds: z.array(z.string()),
  /** The "with" run: every check on the checkout as it is now. */
  with: z.array(z.object({ configId: z.string(), name: z.string(), side: TrySide })),
  outcomes: z.array(TryOutcome),
  /** The overall verdict in words, once done. */
  verdict: z.string(),
  /** Whether the checks ran inside an OS sandbox (the same source as Integrate). */
  sandboxed: z.boolean(),
  error: z.string().nullable(),
});
export type TryRun = z.infer<typeof TryRun>;

export const LandingsView = z.object({
  /** The checkout's branch now (null when detached). */
  branch: z.string().nullable(),
  summary: LandingsSummary,
  landings: z.array(Landing).max(LANDINGS_LIMITS.landings),
  checks: z.array(z.object({ id: z.string(), name: z.string() })),
  /** The latest Try without or "Which landing broke it?" run of this workspace, if any. */
  run: TryRun.nullable(),
  settings: LandingsSettings,
});
export type LandingsView = z.infer<typeof LandingsView>;

/** `clean`: the file is exactly as landed (or as taken back, for Land again). `already`: nothing to do. */
export const TakeBackVerdict = z.enum(['clean', 'changed-since', 'already']);
export type TakeBackVerdict = z.infer<typeof TakeBackVerdict>;

export const TakeBackPreview = z.object({
  direction: z.enum(['back', 'again']),
  files: z.array(z.object({ path: Path, verdict: TakeBackVerdict, committed: z.string().nullable() })),
  /** Set when the checkout cannot be changed now (a merge or rebase in progress), in words. */
  blocked: z.string().nullable(),
});
export type TakeBackPreview = z.infer<typeof TakeBackPreview>;

export const TakeBackResult = z.object({
  files: z.array(z.object({ path: Path, how: z.enum(['clean', 'three-way', 'conflict', 'failed']), message: z.string().nullable() })),
});
export type TakeBackResult = z.infer<typeof TakeBackResult>;

export const LandingPatch = z.object({
  patch: z.string(),
  truncated: z.boolean(),
  diff: z.object({ path: z.string(), oldText: z.string(), newText: z.string(), binary: z.boolean() }).nullable(),
});
export type LandingPatch = z.infer<typeof LandingPatch>;

export const LandingsChanged = z.object({ workspaceId: z.string(), runId: z.string().optional(), run: TryRun.optional() });
export type LandingsChanged = z.infer<typeof LandingsChanged>;

const LandingIds = z.array(Id).min(1).max(LANDINGS_LIMITS.tryLandings);
const ConfigIds = z.array(Id).min(1).max(LANDINGS_LIMITS.checks);

export const LandingsInputs = {
  view: z.object({ workspaceId: Id }),
  patch: z.object({ workspaceId: Id, landingId: Id, path: Path.optional() }),
  takeBackPreview: z.object({ workspaceId: Id, landingId: Id, direction: z.enum(['back', 'again']) }),
  takeBack: z.object({ workspaceId: Id, landingId: Id, paths: z.array(Path).min(1).max(LANDINGS_LIMITS.paths) }),
  landAgain: z.object({ workspaceId: Id, landingId: Id, paths: z.array(Path).min(1).max(LANDINGS_LIMITS.paths) }),
  tryWithout: z.object({ workspaceId: Id, landingIds: LandingIds, configIds: ConfigIds }),
  findCulprit: z.object({ workspaceId: Id, configIds: ConfigIds }),
  cancel: z.object({ workspaceId: Id }),
  settingsGet: z.object({ workspaceId: Id }),
  settingsSet: z.object({ workspaceId: Id, settings: LandingsSettings }),
};
