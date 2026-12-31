/**
 * SM-11: finding a command by its text and by what it printed. Pure, so the host (kept output), the window (output of
 * a command that still runs, highlighting) and the tests agree on what matches.
 *
 * A search is a list of words. Each has to be in the command or in its output, so `pnpm EADDRINUSE` finds the pnpm run
 * that failed on a port. The words that are not in the command have to be together on one line of the output.
 */

export type Range = [start: number, end: number];
export interface FoundLine {
  /** Line number in the output, from 1. */
  n: number;
  text: string;
  ranges: Range[];
}

const MAX_WORDS = 10;
const MAX_RANGES = 50;

/**
 * Splits output into lines on `\r?\n`. A line with a lone `\r` (a progress bar redrawn in place) keeps only its last
 * non-empty segment, the state the user saw. A trailing newline does not make an empty last line.
 */
export function splitLines(output: string): string[] {
  if (!output) return [];
  const lines = output.split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines.map((line) => {
    if (!line.includes('\r')) return line;
    const parts = line.split('\r').filter((p) => p !== '');
    return parts[parts.length - 1] ?? '';
  });
}

/** The words of a search, lower case, each once. Text in double quotes is one word, also before its end is typed. */
export function searchWords(query: string): string[] {
  const words = [...query.matchAll(/"([^"]*)(?:"|$)|(\S+)/g)]
    // eslint-disable-next-line no-control-regex
    .map((m) => (m[1] ?? m[2] ?? '').replace(/[\x00-\x1f]/g, ' ').toLowerCase())
    .filter((w) => w.trim() !== '');
  return [...new Set(words)].slice(0, MAX_WORDS);
}

export const hasWords = (text: string, words: readonly string[]): boolean => {
  const hay = text.toLowerCase();
  return words.every((w) => hay.includes(w));
};

/** Where the words are in a text, in order and without overlaps, for highlighting. */
export function wordRanges(text: string, words: readonly string[]): Range[] {
  const hay = text.toLowerCase();
  // A few letters change length in lower case, and the places would be off.
  if (hay.length !== text.length) return [];
  const found: Range[] = [];
  for (const w of words) for (let at = hay.indexOf(w); at !== -1 && found.length < MAX_RANGES * 4; at = hay.indexOf(w, at + w.length)) found.push([at, at + w.length]);
  found.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const out: Range[] = [];
  for (const [a, b] of found) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else if (out.length < MAX_RANGES) out.push([a, b]);
  }
  return out;
}

/**
 * The words a line of this output must have to be a match: all of them when some line has them all, else those the
 * command does not have itself. Null when the output does not match.
 */
function neededOnLine(lines: readonly string[], command: string, words: readonly string[]): readonly string[] | null {
  if (!words.length) return null;
  if (lines.some((l) => hasWords(l, words))) return words;
  const cmd = command.toLowerCase();
  const rest = words.filter((w) => !cmd.includes(w));
  if (!rest.length || rest.length === words.length) return null;
  return lines.some((l) => hasWords(l, rest)) ? rest : null;
}

/** The lines of an output that match: the first `max`, and how many there are. Null when none does. */
export function findInOutput(output: string, command: string, words: readonly string[], max = Infinity): { lines: FoundLine[]; count: number } | null {
  const hay = output.toLowerCase();
  const cmd = command.toLowerCase();
  // Cheap first: most outputs that do not match end here, before they are split into lines.
  if (!words.length || !words.every((w) => hay.includes(w) || cmd.includes(w))) return null;
  const all = splitLines(output);
  const needed = neededOnLine(all, command, words);
  if (!needed) return null;
  const lines: FoundLine[] = [];
  let count = 0;
  all.forEach((text, i) => {
    if (!hasWords(text, needed)) return;
    count++;
    if (lines.length < max) lines.push({ n: i + 1, text, ranges: wordRanges(text, words) });
  });
  return { lines, count };
}

/** A long line cut to about `width` characters around its first match. */
export function clipLine(line: FoundLine, width = 240): FoundLine {
  if (line.text.length <= width) return line;
  const first = line.ranges[0]?.[0] ?? 0;
  const start = Math.max(0, Math.min(first - 40, line.text.length - width));
  const head = start > 0 ? '…' : '';
  const end = start + width;
  const shift = head.length - start;
  return {
    n: line.n,
    text: `${head}${line.text.slice(start, end)}${end < line.text.length ? '…' : ''}`,
    ranges: line.ranges.filter(([a, b]) => a >= start && b <= end).map(([a, b]): Range => [a + shift, b + shift]),
  };
}
