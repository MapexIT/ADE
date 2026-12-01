import { STREAM_LIMITS, type StreamEntry, type StreamRecent } from '@ade/contracts';
import { compareEntries, emptyStreamFold, streamFrom } from '@ade/session-core';
import type { EventStore } from './repositories.ts';

/**
 * WA-16 Activity stream: the backfill `observe.recent` returns when the stream opens (docs/ARCHITECTURE.md §21).
 * For the workspace's sessions with the newest activity (at most 24), folds each one's newest stored events with
 * `streamStep`, keeps its newest 200 lines, merges all sessions in time order and returns the newest 400, oldest
 * first. Each session's fold starts empty, so a call opened before the events read reads its title from the update
 * or is left out (docs/DECISIONS.md, WA-16). Deleted history (HI-13) is gone from `events`, so it never shows.
 */
export function recentStream(events: Pick<EventStore, 'tail' | 'latestSessions'>, workspaceId: string): StreamRecent {
  const all: StreamEntry[] = [];
  for (const { sessionId } of events.latestSessions(workspaceId, STREAM_LIMITS.sessions)) {
    const lines = streamFrom(events.tail(sessionId, STREAM_LIMITS.events), emptyStreamFold());
    all.push(...lines.slice(-STREAM_LIMITS.perSession));
  }
  all.sort(compareEntries);
  return { entries: all.slice(-STREAM_LIMITS.backfill) };
}
