import { z } from 'zod';

/**
 * WA-13 Context gauge and fresh start: how full a session's agent context is (from ACP `usage_update`), when the
 * agent shortened its memory, and the brief for starting a new conversation in the same worktree. Kept in its own
 * file so the IPC list only gains a few lines.
 */

const Id = z.string().min(1).max(200);

export const CONTEXT_LIMITS = {
  /** The longest brief or reminder ADE accepts from the dialog. */
  text: 100_000,
  /** Turn-end fills kept in the view. */
  perTurn: 200,
  /** Compactions kept in the view. */
  compactions: 50,
} as const;

/** Stored under the settings key `context`; read with `ContextSettings.parse(value ?? {})`. */
export const ContextSettings = z.object({
  /** "Nearly full" from this percentage of the window. */
  warnAt: z.number().int().min(60).max(95).default(80),
  /** A desktop notification when a session becomes nearly full. Off unless switched on. */
  notify: z.boolean().default(false),
});
export type ContextSettings = z.infer<typeof ContextSettings>;

/** The parts of a fresh-start brief, in the order they appear. */
export const BriefSection = z.enum([
  'first-prompt',
  'later-prompts',
  'corrections',
  'plan',
  'changed-files',
  'failing-command',
  'receipt',
  'fence',
  'last-message',
]);
export type BriefSection = z.infer<typeof BriefSection>;
export const BriefSections = z.array(BriefSection).max(BriefSection.options.length);

/** One turn's fill when it ended. */
export const ContextTurn = z.object({
  turnId: z.string(),
  /** The turn's number in the session, from 0. */
  index: z.number().int().nonnegative(),
  used: z.number().nonnegative(),
  size: z.number().positive(),
});
export type ContextTurn = z.infer<typeof ContextTurn>;

/** A fall the agent made on its own, read from two reports in one conversation. */
export const ContextCompaction = z.object({
  /** The `context.compacted` event's sequence number: its card's identity. */
  seq: z.number().int().nonnegative(),
  turnId: z.string().nullable(),
  before: z.number().nonnegative(),
  after: z.number().nonnegative(),
  size: z.number().positive(),
  dismissed: z.boolean(),
});
export type ContextCompaction = z.infer<typeof ContextCompaction>;

export const ContextView = z.object({
  /** False when the agent has sent no usage with a window size since the conversation started. */
  reported: z.boolean(),
  used: z.number().nonnegative().nullable(),
  size: z.number().positive().nullable(),
  /** 0 to 100, clamped; null when not reported. */
  percent: z.number().min(0).max(100).nullable(),
  /** Turn-end fills of the current conversation, oldest first. */
  perTurn: z.array(ContextTurn).max(CONTEXT_LIMITS.perTurn),
  /** About how many more turns fit at the median growth of the recent turns; null with fewer than three turns. */
  forecastTurns: z.number().int().nonnegative().nullable(),
  nearlyFull: z.boolean(),
  /** The setting it was measured against. */
  warnAt: z.number().int(),
  compactions: z.array(ContextCompaction).max(CONTEXT_LIMITS.compactions),
  /** How many fresh starts the session had. */
  freshStarts: z.number().int().nonnegative(),
});
export type ContextView = z.infer<typeof ContextView>;

export const ContextInputs = {
  get: z.object({ sessionId: Id }),
  briefPreview: z.object({ sessionId: Id, sections: BriefSections }),
  reminderPreview: z.object({ sessionId: Id }),
  freshStart: z.object({ sessionId: Id, text: z.string().trim().min(1).max(CONTEXT_LIMITS.text), sections: BriefSections }),
  dismissCompaction: z.object({ sessionId: Id, seq: z.number().int().nonnegative() }),
  handoverNote: z.object({ sessionId: Id }),
  nearlyFull: z.object({ workspaceId: Id }),
} as const;

export const BriefPreview = z.object({
  text: z.string(),
  /** Characters divided by four: an estimate, shown as "about". */
  estimatedTokens: z.number().int().nonnegative(),
  /** The sections that had something to say; the dialog greys out the rest. */
  available: BriefSections,
});
export type BriefPreview = z.infer<typeof BriefPreview>;

/** Sessions of a workspace that are nearly full now, with their fill, for the Sessions list. */
export const ContextFill = z.object({ sessionId: z.string(), percent: z.number().min(0).max(100) });
export type ContextFill = z.infer<typeof ContextFill>;
