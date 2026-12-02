import type { RepeatGroup, RepeatPlace, RepeatsView } from '@ade/contracts';

/** RV-23: words for Repeated changes. Pure, so the sentences are unit-tested. */

/** A piece of a sentence; `code` pieces are shown in the mono font. */
export interface Part {
  text: string;
  code?: boolean;
}

const n = (count: number) => count.toLocaleString('en-GB');
const plural = (count: number, one: string, many = `${one}s`) => `${n(count)} ${count === 1 ? one : many}`;

/** The group's sentence, for example "`getUser` to `fetchUser` · 37 places in 21 files". */
export function groupParts(g: Pick<RepeatGroup, 'kind' | 'replacements' | 'sample' | 'places' | 'files' | 'blocks' | 'lines'>): Part[] {
  const places = plural(g.places.length, 'place');
  switch (g.kind) {
    case 'replacement': {
      const out: Part[] = [];
      g.replacements.forEach((r, i) => {
        if (i) out.push({ text: ', ' });
        if (!r.from) out.push({ text: 'added ' }, { text: r.to, code: true });
        else if (!r.to) out.push({ text: 'removed ' }, { text: r.from, code: true });
        else out.push({ text: r.from, code: true }, { text: ' to ' }, { text: r.to, code: true });
      });
      if (out[0] && !out[0].code) out[0] = { text: out[0].text.charAt(0).toUpperCase() + out[0].text.slice(1) };
      return [...out, { text: ` · ${places} in ${plural(g.files, 'file')}` }];
    }
    case 'same-edit':
      return [{ text: `Same edit · ${places}` }];
    case 'line-added':
      return [{ text: `Added the same line · ${plural(g.files, 'file')} · ` }, { text: g.sample || '(blank)', code: true }];
    case 'line-removed':
      return [{ text: `Removed the same line · ${places} · ` }, { text: g.sample || '(blank)', code: true }];
    case 'formatting':
      return [{ text: `Formatting only · ${places}` }];
    case 'moved':
      return [{ text: `Moved unchanged · ${plural(g.blocks, 'block')}, ${plural(g.lines, 'line')}` }];
  }
}

export const groupSentence = (g: Parameters<typeof groupParts>[0]) =>
  groupParts(g)
    .map((p) => (p.code ? `\`${p.text}\`` : p.text))
    .join('');

/** "Repeated changes: 212 of 388 changed lines are in 3 groups", or null when there is no group. */
export function headerSentence(v: Pick<RepeatsView, 'groups' | 'coveredLines' | 'changedLines'>): string | null {
  if (!v.groups.length) return null;
  return `Repeated changes: ${n(v.coveredLines)} of ${n(v.changedLines)} changed lines are in ${plural(v.groups.length, 'group')}`;
}

/** What the analysis left out, in words. */
export function limitNotes(v: Pick<RepeatsView, 'skipped'>, limit = 4000): string[] {
  const out: string[] = [];
  if (v.skipped.hunks) out.push(`Grouped the first ${n(limit)} changes; ${n(v.skipped.hunks)} were not looked at.`);
  if (v.skipped.files) out.push(`${plural(v.skipped.files, 'binary or large file')} left out.`);
  return out;
}

/** The state of a group in words. */
export function stateWord(g: Pick<RepeatGroup, 'state' | 'changed'>): string {
  if (g.state === 'reviewed') return 'Reviewed';
  if (g.state === 'changed-since') return `${plural(g.changed, 'place')} changed since review`;
  return 'Not reviewed';
}

/** The footer button: "Mark 37 places as reviewed (finishes 12 files)". */
export function markLabel(g: Pick<RepeatGroup, 'places' | 'finishes'>): string {
  const open = g.places.filter((p) => !p.reviewed).length || g.places.length;
  return `Mark ${plural(open, 'place')} as reviewed${g.finishes ? ` (finishes ${plural(g.finishes, 'file')})` : ''}`;
}

/** The file row badge: "3 other changes" or "All in groups". */
export const restLabel = (lines: readonly number[]) => (lines.length ? `${plural(lines.length, 'other change')}` : 'All in groups');

/** One line of a place's side to show in a row: the line with the first mark, and its marks moved onto it. */
export function displayLine(text: string, marks: readonly (readonly [number, number])[]): { text: string; marks: [number, number][]; more: boolean } {
  if (!text) return { text: '', marks: [], more: false };
  const lines = text.split('\n');
  const first = marks[0]?.[0] ?? 0;
  let start = 0;
  let index = 0;
  for (; index < lines.length - 1; index++) {
    if (first < start + lines[index]!.length + 1) break;
    start += lines[index]!.length + 1;
  }
  const line = lines[index] ?? '';
  const end = start + line.length;
  const own = marks.filter(([s, e]) => s >= start && e <= end).map(([s, e]) => [s - start, e - start] as [number, number]);
  return { text: line, marks: own, more: lines.length > 1 };
}

/** Splits a line into plain and marked pieces, in order. */
export function segments(text: string, marks: readonly (readonly [number, number])[]): { text: string; marked: boolean }[] {
  const out: { text: string; marked: boolean }[] = [];
  let at = 0;
  for (const [s, e] of [...marks].sort((a, b) => a[0] - b[0])) {
    if (s < at) continue;
    if (s > at) out.push({ text: text.slice(at, s), marked: false });
    out.push({ text: text.slice(s, e), marked: true });
    at = e;
  }
  if (at < text.length) out.push({ text: text.slice(at), marked: false });
  return out;
}

/** The line a place opens the diff at, and on which side. */
export const placeTarget = (p: Pick<RepeatPlace, 'oldLine' | 'newLine'>): { line: number; side: 'new' | 'old' } =>
  p.newLine ? { line: p.newLine, side: 'new' } : { line: Math.max(1, p.oldLine), side: 'old' };
