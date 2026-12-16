import { describe, expect, it, vi } from 'vitest';
import type { AppErrorEntry } from '@ade/contracts';

vi.mock('../src/renderer/src/lib/bridge.ts', () => ({ main: vi.fn(), onMain: vi.fn() }));
vi.mock('../src/renderer/src/lib/clipboard.ts', () => ({ copyText: vi.fn() }));
vi.mock('../src/renderer/src/lib/store.ts', () => ({ useStore: { getState: () => ({ toast: vi.fn() }) } }));
const { errorCounts, NOTICE_EVERY_MS, toAnnounce } = await import('../src/renderer/src/lib/app-errors.ts');

const entry = (id: string, extra: Partial<AppErrorEntry> = {}): AppErrorEntry => ({ id, source: 'host', where: 'x', message: id, detail: null, quiet: false, times: 1, firstAt: '', lastAt: '', seen: false, ...extra });

describe('HI-20: telling the user', () => {
  it('announces a new problem once, and again only after a while', () => {
    const list = [entry('a'), entry('b', { seen: true }), entry('c', { quiet: true })];
    expect(toAnnounce(list, new Map(), 1000).map((e) => e.id)).toEqual(['a']);
    expect(toAnnounce(list, new Map([['a', 1000]]), 2000)).toEqual([]);
    expect(toAnnounce(list, new Map([['a', 1000]]), 1000 + NOTICE_EVERY_MS).map((e) => e.id)).toEqual(['a']);
  });

  it('counts what the top bar shows', () => {
    expect(errorCounts([entry('a'), entry('b', { seen: true }), entry('c', { quiet: true })])).toEqual({ shown: 2, unseen: 1 });
    expect(errorCounts([entry('c', { quiet: true })])).toEqual({ shown: 0, unseen: 0 });
  });
});
