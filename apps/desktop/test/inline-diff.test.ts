import { describe, expect, it } from 'vitest';
import { inlineDiffLines } from '../src/renderer/src/lib/inline-diff.ts';

const lines = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${tag}${i}`).join('\n');

describe('WA-02 inline diff of an edit tool call', () => {
  it('shows only the changed lines', () => {
    expect(inlineDiffLines('a\nb\nc', 'a\nB\nc')).toEqual({ removed: ['b'], added: ['B'], hidden: 0 });
    expect(inlineDiffLines(null, 'new')).toEqual({ removed: [], added: ['new'], hidden: 0 });
  });

  it('counts every changed line it leaves out, even when the other side is short', () => {
    // 50 lines removed and 10 added: before the fix 10 removed lines vanished with no word about them.
    const d = inlineDiffLines(lines(50, 'old'), lines(10, 'new'));
    expect(d.removed).toHaveLength(40);
    expect(d.added).toHaveLength(10);
    expect(d.hidden).toBe(10);
    expect(inlineDiffLines(lines(100, 'old'), lines(100, 'new')).hidden).toBe(120);
  });
});
