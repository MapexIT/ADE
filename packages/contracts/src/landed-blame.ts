import { z } from 'zod';

/**
 * RV-28 Blame after landing. When a session's change lands, ADE keeps in its own database what landed (the landing
 * commit if ADE made one, the patch's `git patch-id --stable`) and, per landed line, the turn, prompt and approval
 * behind it (RV-17's trace). Blame for a file of the checkout maps each `git blame` commit onto those landings: by
 * commit first, then by patch-id, then by exact line content within the commit, and says which one was used. Nothing
 * is written into the repository.
 */

/** RV-17's trace kinds (ipc.ts imports this file, so they are repeated here). */
const TraceKind = z.enum(['agent', 'user', 'unreported', 'unknown']);

const Id = z.string().min(1).max(200);
const Path = z.string().min(1).max(4096).refine((s) => !s.includes('\0'), 'a path');

export const LANDED_BLAME_LIMITS = {
  /** Added lines kept per landing; the rest still match by commit or patch-id, with "Turn unknown". */
  lines: 20_000,
  /** Commits of a landing (`from..commit`) kept for matching by commit. */
  commits: 50,
  /** Characters of a prompt kept. */
  prompt: 160,
  /** Lines of a blamed file. */
  blameLines: 50_000,
  /** Commits of one blame that get a patch-id. */
  blameCommits: 500,
} as const;

/** Where a landed line came from inside its session: one per distinct turn and tool call. */
export const LandedOrigin = z.object({
  turnIndex: z.number().int().nonnegative().nullable(),
  kind: TraceKind,
  toolCallId: z.string().max(200).nullable(),
  /** The turn's prompt, short and with secrets redacted; null when unknown or deleted with the session's history. */
  prompt: z.string().max(400).nullable(),
  /** The approval behind the edit in words ("Edit src/a.ts: Allow once, by you"), or null when none was asked. */
  approval: z.string().max(400).nullable(),
  /** When the turn started. */
  at: z.string().nullable(),
  /** The timeline item to scroll to (`tool:<id>` or `user:<seq>`), or null. */
  focusKey: z.string().max(300).nullable(),
});
export type LandedOrigin = z.infer<typeof LandedOrigin>;

/** The added lines of one hunk as they landed; `origins[i]` indexes the landing's origins (or -1: not traced). */
export const LandedHunk = z.object({
  path: z.string(),
  /** 1-based line of the first added line in the landed version of the file. */
  start: z.number().int().nonnegative(),
  lines: z.array(z.string()),
  origins: z.array(z.number().int()),
});
export type LandedHunk = z.infer<typeof LandedHunk>;

/** What ADE recorded about one landing. */
export const LandingRecord = z.object({
  landingId: Id,
  workspaceId: Id,
  sessionId: Id,
  sessionTitle: z.string(),
  agentId: z.string(),
  mode: z.enum(['apply', 'commit']),
  /** The commit ADE made on the session branch (commit landings only). */
  commit: z.string().nullable(),
  /** Every commit of the landing, `from..commit`, newest first; empty for apply landings. */
  commits: z.array(z.string()),
  patchId: z.string().nullable(),
  landedAt: z.string(),
  hunks: z.array(LandedHunk),
  origins: z.array(LandedOrigin),
  /** More added lines landed than were kept. */
  truncated: z.boolean(),
});
export type LandingRecord = z.infer<typeof LandingRecord>;

/**
 * How a blamed commit was tied to a landing. `commit`: it is a landing commit; `patch-id`: its patch is a landing's
 * patch (squash, rebase or cherry-pick); `line-content`: the line's exact text is a line that landing added;
 * `several`: more than one landing added this exact text, so no landing is named; `none`: not from an ADE session.
 */
export const BlameMatch = z.enum(['commit', 'patch-id', 'line-content', 'several', 'none']);
export type BlameMatch = z.infer<typeof BlameMatch>;

export const LandedBlameLine = z.object({
  line: z.number().int().positive(),
  text: z.string(),
  /** The blamed commit; all zeros for a line not committed yet. */
  hash: z.string(),
  summary: z.string(),
  author: z.string(),
  /** Commit time in seconds. */
  time: z.number(),
  match: BlameMatch,
  /** Index into `landings`, or null. */
  landing: z.number().int().nonnegative().nullable(),
  /** Index into that landing's origins, or null: "Turn unknown". */
  origin: z.number().int().nonnegative().nullable(),
});
export type LandedBlameLine = z.infer<typeof LandedBlameLine>;

export const LandedBlameLanding = z.object({
  landingId: Id,
  sessionId: Id,
  sessionTitle: z.string(),
  agentId: z.string(),
  mode: z.enum(['apply', 'commit']),
  landedAt: z.string(),
  /** The session is still in ADE (not deleted with Delete history), so it can be opened. */
  sessionKept: z.boolean(),
  origins: z.array(LandedOrigin),
});
export type LandedBlameLanding = z.infer<typeof LandedBlameLanding>;

export const LandedBlame = z.object({
  path: z.string(),
  lines: z.array(LandedBlameLine),
  landings: z.array(LandedBlameLanding),
  /** The file had more lines than are blamed. */
  truncated: z.boolean(),
});
export type LandedBlame = z.infer<typeof LandedBlame>;

export const LandedBlameInputs = {
  blame: z.object({ workspaceId: Id, path: Path }),
};
