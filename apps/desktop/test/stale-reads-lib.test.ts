import type { StaleRead, StaleReadsView } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import { canBringBase, firstFiles, groupStale, openOnCard, staleChip, staleReviewWarning, throttled, REFRESH_MS } from '../src/renderer/src/lib/stale-words.ts';

const entry = (over: Partial<StaleRead>): StaleRead => ({
  path: 'a.ts',
  source: 'checkout',
  readTurn: 0,
  readCount: 1,
  upstreamBlob: 'b1',
  committed: true,
  otherSessionId: null,
  otherTitle: null,
  otherAt: null,
  added: 1,
  removed: 0,
  binary: false,
  seen: false,
  ...over,
});

const view = (entries: StaleRead[], over: Partial<StaleReadsView> = {}): StaleReadsView => ({
  sessionId: 's',
  applies: true,
  supported: true,
  readCount: 5,
  entries,
  bothChanged: 0,
  baseCommit: 'base',
  checkoutHead: 'head',
  computedAt: '2026-12-01T12:00:00Z',
  ...over,
});

describe('PL-10 stale reads in the renderer', () => {
  it('groups unseen entries as Landed, Checkout, Live and keeps seen ones apart', () => {
    const v = view([entry({ path: 'c.ts', source: 'live' }), entry({ path: 'a.ts' }), entry({ path: 'b.ts', source: 'landed' }), entry({ path: 's.ts', seen: true })]);
    const { groups, seen } = groupStale(v);
    expect(groups.map((g) => [g.title, g.entries.map((e) => e.path)])).toEqual([
      ['Landed from another session', ['b.ts']],
      ['Changed in your checkout', ['a.ts']],
      ['Being changed by a live session', ['c.ts']],
    ]);
    expect(seen.map((e) => e.path)).toEqual(['s.ts']);
  });

  it('says the chip text, the quiet not-reported chip, or nothing', () => {
    expect(staleChip(null)).toBeNull();
    expect(staleChip(view([entry({})], { applies: false }))).toBeNull();
    expect(staleChip(view([]))).toBeNull();
    expect(staleChip(view([entry({ seen: true })]))).toBeNull();
    expect(staleChip(view([entry({}), entry({ path: 'b.ts' })]))).toEqual({ kind: 'count', count: 2, text: 'Stale reads: 2' });
    expect(staleChip(view([], { supported: false }))).toEqual({ kind: 'not-reported', text: 'Reads not reported' });
  });

  it('words the Review line only while something is open', () => {
    expect(staleReviewWarning(view([entry({}), entry({ path: 'b.ts' })]))).toBe('2 files this agent read have changed since. See stale reads');
    expect(staleReviewWarning(view([entry({ seen: true })]))).toBeNull();
    expect(staleReviewWarning(view([entry({})], { applies: false }))).toBeNull();
  });

  it('keeps a card to the files still open and offers Bring the base in only for committed changes', () => {
    const v = view([entry({ path: 'a.ts' }), entry({ path: 'b.ts', seen: true })]);
    expect(openOnCard([{ path: 'a.ts', source: 'checkout', upstreamBlob: 'x', otherSessionId: null, seen: false }, { path: 'b.ts', source: 'checkout', upstreamBlob: 'x', otherSessionId: null, seen: false }], v).map((e) => e.path)).toEqual(['a.ts']);
    expect(openOnCard([{ path: 'z.ts', source: 'checkout', upstreamBlob: 'x', otherSessionId: null, seen: false }], v)).toEqual([]);
    expect(canBringBase([entry({})])).toBe(true);
    expect(canBringBase([entry({ committed: false, source: 'landed' })])).toBe(false);
    expect(canBringBase([entry({ source: 'live' })])).toBe(false);
    expect(firstFiles(['a', 'b', 'c', 'd', 'e'])).toBe('a, b, c and 2 more');
    expect(firstFiles(['a'])).toBe('a');
  });

  it('throttles refreshes to one in 10 s', () => {
    expect(throttled(undefined, 1000)).toBe(false);
    expect(throttled(1000, 1000 + REFRESH_MS - 1)).toBe(true);
    expect(throttled(1000, 1000 + REFRESH_MS)).toBe(false);
  });
});
