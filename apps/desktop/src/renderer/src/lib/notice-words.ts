import type { Notice } from '@ade/contracts';

/** AP-15: the notifications drawer's pure helpers (no bridge, so tests import them). */

/** New ids among `next` that `before` did not have. Pure. */
export const arrivals = (before: readonly Notice[], next: readonly Notice[]): Notice[] => {
  const known = new Set(before.map((n) => n.id));
  const newest = before.reduce((m, n) => Math.max(m, n.id), 0);
  return next.filter((n) => !known.has(n.id) && n.id > newest);
};

/** Whole minutes, hours or days ago, in words. Pure. */
export function ago(at: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(at)) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}
