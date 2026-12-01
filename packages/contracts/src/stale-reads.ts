import { z } from 'zod';

/**
 * PL-10 Stale reads: files a session's agent read (and did not change itself) that have changed elsewhere since the
 * session's base. Findings and "Seen" answers are `stale.found` and `stale.seen` session events; nothing else is
 * stored. Kept in its own file so the IPC list only gains a few lines.
 */

const Id = z.string().min(1).max(200);
const RepoPath = z.string().min(1).max(4096);

export const STALE_LIMITS = {
  /** Paths kept in a read set; the most recently read win. */
  readSet: 2000,
  /** Entries per `stale.found` event. */
  found: 50,
  /** Entries per `stale.seen` event (and per `staleReads.seen` request). */
  seen: 100,
  /** Other live sessions compared, most recently active first. */
  live: 8,
  /** The differences in a drafted message, in characters. */
  promptDiffs: 40_000,
} as const;

/** Where the newer version is: the checkout's commits or files, a landed session, or a live session's last checkpoint. */
export const StaleSource = z.enum(['checkout', 'landed', 'live']);
export type StaleSource = z.infer<typeof StaleSource>;

export const StaleRead = z.object({
  /** Relative to the repository, `/` between folders. */
  path: z.string(),
  source: StaleSource,
  /** The turn (0-based) in which the agent last read the file. */
  readTurn: z.number().int().nonnegative(),
  readCount: z.number().int().positive(),
  /** The Git blob id of the newer version; null when the file was deleted there. */
  upstreamBlob: z.string().nullable(),
  /** False when the change in the checkout is not committed yet. Always true for a live session. */
  committed: z.boolean(),
  otherSessionId: z.string().nullable(),
  otherTitle: z.string().nullable(),
  /** When the other session landed (ISO time); null otherwise. */
  otherAt: z.string().nullable(),
  /** Lines added and removed against the session's base, whitespace ignored; 0 and 0 for a binary file. */
  added: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  binary: z.boolean(),
  /** The user marked this version as seen. */
  seen: z.boolean(),
});
export type StaleRead = z.infer<typeof StaleRead>;

export const StaleReadsView = z.object({
  sessionId: z.string(),
  /** False for an ended session and a session in the checkout: nothing is shown for them. */
  applies: z.boolean(),
  /** False when the agent has finished a turn with tool calls and never said which files it read. */
  supported: z.boolean(),
  /** Files in the read set. */
  readCount: z.number().int().nonnegative(),
  entries: z.array(StaleRead),
  /** Files read, changed elsewhere and changed by this session too: Rebase and Integrate handle those. */
  bothChanged: z.number().int().nonnegative(),
  baseCommit: z.string().nullable(),
  checkoutHead: z.string().nullable(),
  computedAt: z.string(),
});
export type StaleReadsView = z.infer<typeof StaleReadsView>;

/** The session's base version of a file against the newer one, for the read-only difference view. */
export const StaleDiff = z.object({ path: z.string(), oldText: z.string(), newText: z.string(), binary: z.boolean() });
export type StaleDiff = z.infer<typeof StaleDiff>;

export const StaleFoundEntry = z.object({
  path: RepoPath,
  source: StaleSource,
  upstreamBlob: z.string().max(64).nullable(),
  otherSessionId: z.string().max(200).nullable(),
});
export type StaleFoundEntry = z.infer<typeof StaleFoundEntry>;

export const StaleSeenEntry = z.object({ path: RepoPath, upstreamBlob: z.string().max(64).nullable() });
export type StaleSeenEntry = z.infer<typeof StaleSeenEntry>;

export const StaleReadsChanged = z.object({ workspaceId: z.string(), sessionId: z.string() });
export type StaleReadsChanged = z.infer<typeof StaleReadsChanged>;

export const StalePrompt = z.object({ text: z.string(), files: z.number().int().nonnegative() });
export type StalePrompt = z.infer<typeof StalePrompt>;

export const StaleReadsInputs = {
  /** `refresh` recomputes (at most once in 10 s per session); otherwise the last result is returned. */
  get: z.object({ sessionId: Id, refresh: z.boolean().default(false) }),
  diff: z.object({ sessionId: Id, path: RepoPath }),
  seen: z.object({ sessionId: Id, paths: z.array(RepoPath).min(1).max(STALE_LIMITS.seen) }),
  prompt: z.object({ sessionId: Id }),
};
