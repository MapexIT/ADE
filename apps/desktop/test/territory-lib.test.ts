import type { TerritoryOwner, TerritoryView } from '@ade/contracts';
import { buildFolders } from '@ade/session-core';
import { describe, expect, it, vi } from 'vitest';
import { squarify } from '../src/renderer/src/lib/treemap.ts';

vi.mock('../src/renderer/src/lib/bridge.ts', () => ({ host: { call: vi.fn(), on: vi.fn(() => () => undefined) }, pty: { call: vi.fn(), on: vi.fn(() => () => undefined) } }));

const { breadcrumb, cellContest, cellPhrases, cellsAt, cellSummary, dueForRefresh, forecastLine, headerLine, intensity, ownerRows, parentOf, parseLayers, weightOf } = await import('../src/renderer/src/lib/territory.ts');

const ALL = new Set(['changed', 'read', 'fenced', 'planned', 'landed'] as const);

function owner(partial: Partial<TerritoryOwner> & { id: string }): TerritoryOwner {
  return { type: 'session', sessionId: partial.id, title: partial.id, agentId: 'fake', state: 'ready', readsReported: true, globs: [], changed: [], read: [], plan: null, ...partial };
}

function viewOf(owners: TerritoryOwner[]): TerritoryView {
  const files = [
    { path: 'README.md', bytes: 100 },
    { path: 'src/a/x.ts', bytes: 300 },
    { path: 'src/a/z.ts', bytes: 200 },
    { path: 'src/b/y.ts', bytes: 400 },
    { path: 'docs/guide.md', bytes: 50 },
  ];
  const folders = buildFolders(files, owners, false);
  return { workspaceId: 'w', head: 'abc', computedAt: '', caseInsensitive: false, totalFiles: 5, totalBytes: 1050, truncated: false, folders, owners, liveSessions: owners.length };
}

describe('PL-15 treemap layout', () => {
  const area = (r: { w: number; h: number }) => r.w * r.h;

  it('fills the box with one rectangle per item, sized by value', () => {
    const rects = squarify(
      [
        { key: 'a', value: 6 },
        { key: 'b', value: 6 },
        { key: 'c', value: 4 },
        { key: 'd', value: 3 },
        { key: 'e', value: 2 },
        { key: 'f', value: 2 },
        { key: 'g', value: 1 },
      ],
      600,
      400,
    );
    expect(rects.map((r) => r.key)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
    const total = rects.reduce((n, r) => n + area(r), 0);
    expect(total).toBeCloseTo(240_000, 3);
    expect(area(rects[0]!) / total).toBeCloseTo(6 / 24, 5);
    for (const r of rects) {
      expect(r.x).toBeGreaterThanOrEqual(-1e-6);
      expect(r.y).toBeGreaterThanOrEqual(-1e-6);
      expect(r.x + r.w).toBeLessThanOrEqual(600 + 1e-6);
      expect(r.y + r.h).toBeLessThanOrEqual(400 + 1e-6);
      // Squarified: no sliver for these values.
      expect(Math.max(r.w / r.h, r.h / r.w)).toBeLessThan(4);
    }
  });

  it('gives tiny and empty items a cell and returns nothing for an empty box', () => {
    const rects = squarify([{ key: 'big', value: 1_000_000 }, { key: 'empty', value: 0 }], 100, 100);
    expect(rects.find((r) => r.key === 'empty')!.w).toBeGreaterThan(0);
    expect(squarify([], 100, 100)).toEqual([]);
    expect(squarify([{ key: 'a', value: 1 }], 0, 100)).toEqual([]);
  });

  it('lays out 5,000 cells quickly without overlap in area', () => {
    const items = Array.from({ length: 5000 }, (_, i) => ({ key: `f${i}`, value: 1 + ((i * 7919) % 1000) }));
    const started = performance.now();
    const rects = squarify(items, 1200, 800);
    expect(performance.now() - started).toBeLessThan(100);
    expect(rects).toHaveLength(5000);
    expect(rects.reduce((n, r) => n + area(r), 0)).toBeCloseTo(960_000, 0);
  });

  it('folds and lays out a 5,000 file repository quickly', () => {
    const files = Array.from({ length: 5000 }, (_, i) => ({ path: `pkg${i % 25}/mod${i % 113}/f${i}.ts`, bytes: 200 + (i % 800) }));
    const started = performance.now();
    const folders = buildFolders(files, [owner({ id: 's', changed: [{ path: files[3]!.path, added: 3, removed: 1 }] })], true);
    const view = { folders } as Pick<TerritoryView, 'folders'>;
    for (const level of ['', 'pkg3']) {
      const cells = cellsAt(view, level, ALL);
      squarify(cells.map((c) => ({ key: c.key, value: c.bytes })), 1200, 800);
    }
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('PL-15 territory cells and words', () => {
  const one = owner({ id: 's1', changed: [{ path: 'src/a/x.ts', added: 10, removed: 2 }] });
  const two = owner({ id: 's2', changed: [{ path: 'src/b/y.ts', added: 1, removed: 0 }], globs: ['src/b'], readsReported: false });
  const three = owner({ id: 's3', changed: [{ path: 'src/a/z.ts', added: 4, removed: 0 }], read: ['README.md'] });
  const view = viewOf([one, two, three]);

  it('lists subfolders largest first, then the files here', () => {
    expect(cellsAt(view, '', ALL).map((c) => [c.name, c.drillable])).toEqual([
      ['src', true],
      ['docs', false],
      ['Files here', false],
    ]);
    expect(cellsAt(view, 'src', ALL).map((c) => c.key)).toEqual(['src/a', 'src/b']);
  });

  it('says contested in words and counts only the layers shown', () => {
    const [a, b] = cellsAt(view, 'src', ALL);
    expect(cellSummary(a!, cellContest(a!, view, ALL), 4)).toBe('a. 500 B in 2 files. Contested: 2 sessions. Changed by 2 sessions (+14 −2). Busiest');
    expect(cellContest(b!, view, ALL).owners).toEqual(['s2']);
    const onlyRead = new Set(['read'] as const);
    const [a2] = cellsAt(view, 'src', onlyRead);
    expect(a2!.claims).toEqual([]);
    expect(cellContest(a2!, view, onlyRead).owners).toEqual([]);
  });

  it('describes what each owner does in a cell', () => {
    const b = cellsAt(view, 'src', ALL)[1]!;
    expect(ownerRows(b.claims, view.owners).map((r) => r.doing)).toEqual([['Changing 1 file (+1 −0)', 'Fenced here: src/b']]);
    expect(cellPhrases(cellsAt(view, '', ALL)[2]!.claims)).toEqual(['Read by 1 session']);
  });

  it('grades intensity against the busiest cell', () => {
    expect(intensity(0, 10)).toBe(0);
    expect(intensity(1, 10)).toBe(1);
    expect(intensity(3, 10)).toBe(2);
    expect(intensity(5, 10)).toBe(3);
    expect(intensity(10, 10)).toBe(4);
    expect(weightOf(cellsAt(view, 'src', ALL)[0]!.claims)).toBe(16);
  });

  it('builds the breadcrumb, the header and the forecast lines', () => {
    expect(breadcrumb('src/a')).toEqual([
      { name: 'Repository', path: '' },
      { name: 'src', path: 'src' },
      { name: 'a', path: 'src/a' },
    ]);
    expect(parentOf('src/a')).toBe('src');
    expect(parentOf('src')).toBe('');
    expect(headerLine(view)).toBe('5 tracked files · 1.0 KB · 3 live sessions');
    expect(headerLine({ ...view, liveSessions: 0 })).toBe('5 tracked files · 1.0 KB · No agents at work');
    expect(forecastLine({ ownerId: 's2', type: 'session', kinds: ['changing', 'fenced'], with: ['src/b', 'src/b/y.ts'] })).toBe('Changing files there and fenced there: src/b, src/b/y.ts');
  });

  it('keeps layer toggles and refreshes on focus at most once in 10 s', () => {
    expect([...parseLayers('["read","nope"]')]).toEqual(['read']);
    expect([...parseLayers('garbage')].sort()).toEqual(['changed', 'fenced', 'planned']);
    expect(dueForRefresh(undefined, 5)).toBe(true);
    expect(dueForRefresh(1000, 5000)).toBe(false);
    expect(dueForRefresh(1000, 11_000)).toBe(true);
  });
});
