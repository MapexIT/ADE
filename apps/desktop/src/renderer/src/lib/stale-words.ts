import type { StaleRead, StaleReadsView, StaleSource } from '@ade/contracts';
import { STALE_ORDER, STALE_WORDS, staleChipText, staleReviewLine, unseenStale, type StaleCardEntry } from '@ade/session-core';

/**
 * PL-10: pure helpers for the stale-reads chip, popover, timeline card and Review line. Kept apart from the store so
 * tests import them without the bridge.
 */

/** The renderer asks the host to work stale reads out again at most this often per session. */
export const REFRESH_MS = 10_000;
/** While the session works and the window is visible. */
export const POLL_MS = 60_000;

export interface StaleGroup {
  source: StaleSource;
  title: string;
  entries: StaleRead[];
}

/** The popover's groups (Landed, Checkout, Live; empty ones left out), then the seen entries. */
export function groupStale(view: Pick<StaleReadsView, 'entries'> | null): { groups: StaleGroup[]; seen: StaleRead[] } {
  const entries = view?.entries ?? [];
  const groups = STALE_ORDER.map((source) => ({ source, title: STALE_WORDS[source], entries: entries.filter((e) => e.source === source && !e.seen) })).filter((g) => g.entries.length);
  return { groups, seen: entries.filter((e) => e.seen) };
}

export type StaleChip = { kind: 'count'; count: number; text: string } | { kind: 'not-reported'; text: string } | null;

/** What the header chip shows: the unseen count, the quiet "Reads not reported", or nothing. */
export function staleChip(view: StaleReadsView | null): StaleChip {
  if (!view?.applies) return null;
  if (!view.supported) return { kind: 'not-reported', text: STALE_WORDS.notReported };
  const count = unseenStale(view).length;
  return count ? { kind: 'count', count, text: staleChipText(count) } : null;
}

/** The line above Land in Review, or null when nothing is open. */
export function staleReviewWarning(view: StaleReadsView | null): string | null {
  if (!view?.applies) return null;
  const n = unseenStale(view).length;
  return n ? staleReviewLine(n) : null;
}

/** A card's files that are still stale and not seen now (the view decides; the card keeps what was found). */
export function openOnCard(entries: readonly StaleCardEntry[], view: Pick<StaleReadsView, 'entries'> | null): StaleRead[] {
  if (!view) return [];
  return view.entries.filter((e) => !e.seen && entries.some((c) => c.path === e.path));
}

/** "a.ts, b.ts, c.ts and 2 more". */
export function firstFiles(paths: readonly string[], max = 3): string {
  const shown = paths.slice(0, max).join(', ');
  return paths.length > max ? `${shown} and ${paths.length - max} more` : shown;
}

/** Bring the base in moves the session onto the checkout's commits, so it helps only with committed changes. */
export const canBringBase = (entries: readonly StaleRead[]): boolean => entries.some((e) => e.source !== 'live' && e.committed);

/** "14:02" in the user's clock. */
export function clockTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

/** True when a refresh asked for now would be within the throttle of the last one. */
export const throttled = (last: number | undefined, now: number, every = REFRESH_MS): boolean => last !== undefined && now - last < every;
