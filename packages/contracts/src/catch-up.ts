import { z } from 'zod';
import { SessionState } from './entities.ts';

/**
 * PL-07 Catch up: per session, what happened since the user last had it on screen. Kept in its own file so the
 * IPC list only gains a few lines.
 */

const Id = z.string().min(1).max(200);

export const CatchUpItem = z.object({
  sessionId: z.string(),
  title: z.string(),
  agentId: z.string(),
  state: SessionState,
  /** When the user last had the session on screen; null when never (a session started after the feature). */
  seenAt: z.string().nullable(),
  /** The first and last news event after the reading position. */
  fromSeq: z.number().int(),
  toSeq: z.number().int(),
  /** The session's newest event; "Mark as seen" moves the reading position here. */
  lastSeq: z.number().int(),
  /** 0 needs you most (stopped with an error, interrupted), 3 least (clean finishes). */
  rank: z.number().int().min(0).max(3),
  lines: z.array(z.string().max(400)).max(6),
  /** Lines left out after the six shown. */
  more: z.number().int().nonnegative(),
  agentSaid: z.string().max(400).nullable(),
  /** Time of the newest news event. */
  lastAt: z.string(),
});
export type CatchUpItem = z.infer<typeof CatchUpItem>;

export const CatchUpInputs = {
  list: z.object({ workspaceId: Id }),
  seen: z.object({ sessionId: Id, seq: z.number().int().nonnegative().optional() }),
  seenAll: z.object({ workspaceId: Id }),
};
