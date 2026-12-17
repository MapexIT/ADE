import { keysToFill, type TimelineItem } from '@ade/session-core';
import { useEffect } from 'react';
import { useStore } from './store.ts';

/** WA-01: rows above and below the screen whose heavy part is fetched before they come into view. */
export const FILL_AHEAD = 40;
/** Timelines showing a session now; when the last one closes, its older items go back to an outline. */
const holders = new Map<string, number>();

/**
 * WA-01: while a timeline shows rows `first` to `last`, the older items near them come whole; when no timeline shows
 * the session any more (closed, another session chosen), what was fetched is let go again.
 */
export function useHeldTimeline(sessionId: string, items: readonly TimelineItem[], first: number, last: number) {
  useEffect(() => {
    holders.set(sessionId, (holders.get(sessionId) ?? 0) + 1);
    return () => {
      const left = (holders.get(sessionId) ?? 1) - 1;
      if (left > 0) return void holders.set(sessionId, left);
      holders.delete(sessionId);
      // Not at once: the same timeline may come straight back (a layout change, React's own second mount).
      setTimeout(() => holders.has(sessionId) || useStore.getState().outlineSession(sessionId), 2000);
    };
  }, [sessionId]);
  useEffect(() => {
    if (first < 0) return;
    const keys = keysToFill(items, first, last, FILL_AHEAD);
    if (keys.length) void useStore.getState().fillItems(sessionId, keys);
  }, [sessionId, items, first, last]);
}
