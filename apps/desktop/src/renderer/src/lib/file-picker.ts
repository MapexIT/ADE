import { defaultFilter } from 'cmdk';

/** Rows the file picker renders at once; the search itself always covers every file. */
export const PICKER_ROWS = 300;

const DEPENDENCY = /(?:^|\/)(?:node_modules|\.venv)\//;

/**
 * Go to file: the paths that match `search`, best first, at most `limit`. The picker used to hand only the first
 * 5,000 files to cmdk, which filters what is rendered, so a file further down a large repository could never be found.
 * Scores with cmdk's own filter, so the order is what cmdk would give, but a file in a dependency folder
 * (tens of thousands, too many to score at each key) matches only what is typed literally, and comes after good matches.
 */
export function pickFiles(paths: readonly string[], search: string, limit = PICKER_ROWS): string[] {
  const q = search.trim();
  if (!q) return paths.slice(0, limit);
  const literal = q.toLowerCase();
  const scored: { path: string; score: number; i: number }[] = [];
  paths.forEach((path, i) => {
    // The shorter path first, so `zod/package.json` finds the package itself before the ones that hold a copy of it.
    const score = DEPENDENCY.test(path) ? (path.toLowerCase().includes(literal) ? 0.1 / (1 + path.length / 1000) : 0) : defaultFilter(path, q);
    if (score > 0) scored.push({ path, score, i });
  });
  scored.sort((a, b) => b.score - a.score || a.i - b.i);
  return scored.slice(0, limit).map((s) => s.path);
}
