import { defaultFilter } from 'cmdk';

/** Rows the file picker renders at once; the search itself always covers every file. */
export const PICKER_ROWS = 300;

/**
 * Go to file: the paths that match `search`, best first, at most `limit`. The picker used to hand only the first
 * 5,000 files to cmdk, which filters what is rendered, so a file further down a large repository could never be found.
 * Scores with cmdk's own filter, so the order is what cmdk would give.
 */
export function pickFiles(paths: readonly string[], search: string, limit = PICKER_ROWS): string[] {
  const q = search.trim();
  if (!q) return paths.slice(0, limit);
  const scored: { path: string; score: number; i: number }[] = [];
  paths.forEach((path, i) => {
    const score = defaultFilter(path, q);
    if (score > 0) scored.push({ path, score, i });
  });
  scored.sort((a, b) => b.score - a.score || a.i - b.i);
  return scored.slice(0, limit).map((s) => s.path);
}
