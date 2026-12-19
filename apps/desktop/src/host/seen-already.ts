import type { NotifyKind } from './attention-windows.ts';

/**
 * Kinds that only tell the user something they can see on screen when they are looking at that session. A failure,
 * a question or anything that blocks an agent is never dropped: those still need the user even while it is shown.
 */
const SEEN_WHEN_SHOWN: ReadonlySet<NotifyKind> = new Set<NotifyKind>(['turn-finished']);

/** True when a notification is about a session the user is looking at and says nothing the screen does not. */
export function seenAlready(n: { sessionId: string; kind?: NotifyKind }, viewing: ReadonlySet<string>): boolean {
  return !!n.sessionId && !!n.kind && SEEN_WHEN_SHOWN.has(n.kind) && viewing.has(n.sessionId);
}
