import { describe, expect, it } from 'vitest';
import type { RepeatGroup } from '@ade/contracts';
import { displayLine, groupSentence, headerSentence, limitNotes, markLabel, placeTarget, restLabel, segments, stateWord } from '../src/renderer/src/lib/repeats.ts';

const place = (id: string, reviewed = false) => ({ id, path: 'a.ts', oldLine: 1, newLine: 1, oldText: '', newText: '', marks: { old: [], new: [] }, reviewed });
const group = (over: Partial<RepeatGroup>): RepeatGroup => ({
  id: 'g',
  kind: 'replacement',
  replacements: [{ from: 'getUser', to: 'fetchUser' }],
  sample: '',
  places: Array.from({ length: 37 }, (_, i) => place(`p${i}`)),
  files: 21,
  blocks: 0,
  lines: 0,
  odd: [],
  oddCut: 0,
  state: 'not-reviewed',
  changed: 0,
  canLookBehind: true,
  finishes: 12,
  ...over,
});

describe('RV-23 words', () => {
  it('words each kind of group as the spec does', () => {
    expect(groupSentence(group({}))).toBe('`getUser` to `fetchUser` · 37 places in 21 files');
    expect(groupSentence(group({ kind: 'line-added', sample: "import { log } from './log'", files: 18 }))).toBe("Added the same line · 18 files · `import { log } from './log'`");
    expect(groupSentence(group({ kind: 'line-removed', sample: 'x', places: [place('a'), place('b'), place('c'), place('d'), place('e'), place('f'), place('g'), place('h'), place('i')] }))).toBe('Removed the same line · 9 places · `x`');
    expect(groupSentence(group({ kind: 'formatting', places: Array.from({ length: 40 }, (_, i) => place(`f${i}`)) }))).toBe('Formatting only · 40 places');
    expect(groupSentence(group({ kind: 'moved', blocks: 3, lines: 120 }))).toBe('Moved unchanged · 3 blocks, 120 lines');
    expect(groupSentence(group({ kind: 'same-edit', places: Array.from({ length: 12 }, (_, i) => place(`s${i}`)) }))).toBe('Same edit · 12 places');
    expect(groupSentence(group({ replacements: [{ from: '', to: 'await' }], files: 1, places: [place('a'), place('b'), place('c')] }))).toBe('Added `await` · 3 places in 1 file');
  });

  it('words the header, the limits, the state, the button and the file badge', () => {
    expect(headerSentence({ groups: [group({}), group({}), group({})], coveredLines: 212, changedLines: 388 })).toBe('Repeated changes: 212 of 388 changed lines are in 3 groups');
    expect(headerSentence({ groups: [], coveredLines: 0, changedLines: 10 })).toBeNull();
    expect(limitNotes({ skipped: { hunks: 1280, files: 2 } })).toEqual(['Grouped the first 4,000 changes; 1,280 were not looked at.', '2 binary or large files left out.']);
    expect(limitNotes({ skipped: { hunks: 0, files: 0 } })).toEqual([]);
    expect(stateWord(group({}))).toBe('Not reviewed');
    expect(stateWord(group({ state: 'reviewed' }))).toBe('Reviewed');
    expect(stateWord(group({ state: 'changed-since', changed: 2 }))).toBe('2 places changed since review');
    expect(markLabel(group({}))).toBe('Mark 37 places as reviewed (finishes 12 files)');
    expect(markLabel(group({ finishes: 0, places: [place('a', true), place('b')] }))).toBe('Mark 1 place as reviewed');
    expect(restLabel([3, 9, 20])).toBe('3 other changes');
    expect(restLabel([4])).toBe('1 other change');
    expect(restLabel([])).toBe('All in groups');
  });

  it('picks the marked line of a place and splits it into marked pieces', () => {
    const text = 'first line\n  const u = getUser(id);';
    const line = displayLine(text, [[23, 30]]);
    expect(line).toEqual({ text: '  const u = getUser(id);', marks: [[12, 19]], more: true });
    expect(segments(line.text, line.marks)).toEqual([
      { text: '  const u = ', marked: false },
      { text: 'getUser', marked: true },
      { text: '(id);', marked: false },
    ]);
    expect(displayLine('', [])).toEqual({ text: '', marks: [], more: false });
    expect(placeTarget({ oldLine: 7, newLine: 0 })).toEqual({ line: 7, side: 'old' });
    expect(placeTarget({ oldLine: 7, newLine: 9 })).toEqual({ line: 9, side: 'new' });
  });
});
