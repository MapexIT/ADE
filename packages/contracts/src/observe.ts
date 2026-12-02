import { z } from 'zod';

/**
 * WA-16 Activity stream: one line of the merged, live list of what every agent in a workspace did
 * (docs/FEATURES.md, WA-16; docs/ARCHITECTURE.md §21). Built from stored and live session events by
 * `streamStep` in `@ade/session-core`, with no model call and no agent-specific code.
 */
export const StreamKind = z.enum([
  'prompt',
  'message',
  'edit',
  'read',
  'search',
  'tool',
  'tool-failed',
  'subagent',
  'command',
  'command-ended',
  'approval-asked',
  'approval-decided',
  'plan',
  'turn',
  'loop',
  'stale',
  'fence',
  'context',
  'quota',
  'state',
  'error',
  // PL-12
  'drift',
]);
export type StreamKind = z.infer<typeof StreamKind>;

export const STREAM_LIMITS = {
  /** Lines `observe.recent` returns when the stream opens. */
  backfill: 400,
  /** Newest lines kept per session in the backfill, before the sessions are merged. */
  perSession: 200,
  /** Lines the renderer keeps (a ring); older ones are in each session's timeline. */
  kept: 2000,
  /** Sessions the backfill reads, newest activity first. */
  sessions: 24,
  /** Newest stored events read per session for the backfill. */
  events: 1500,
  /** Longest line text. */
  text: 300,
} as const;

export const StreamEntry = z.object({
  sessionId: z.string(),
  /** The `seq` of the event the line came from. */
  seq: z.number().int().nonnegative(),
  /** The event's `ts` (ISO time written by the host). */
  at: z.string(),
  kind: StreamKind,
  text: z.string().max(STREAM_LIMITS.text),
  /** The file the line is about (an edit, a read), as the agent reported it. */
  path: z.string().max(1000).nullable(),
  /** Something failed: a tool call, a command, a turn, a usage limit, an error notice. */
  failed: z.boolean(),
  /** The line asked for the user (an approval, a loop warning, a usage limit). */
  needsYou: z.boolean(),
  /** The timeline item to open (`TimelineItem.key`), or null for a line with none (a state change). */
  itemKey: z.string().max(300).nullable(),
});
export type StreamEntry = z.infer<typeof StreamEntry>;

/** `observe.recent`: the newest stored lines of a workspace, oldest first. */
export const StreamRecent = z.object({ entries: z.array(StreamEntry).max(STREAM_LIMITS.backfill) });
export type StreamRecent = z.infer<typeof StreamRecent>;
