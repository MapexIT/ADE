import type { TerritoryOwner } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import { ancestors, buildFolders, childFolders, contestLabel, contestOf, forecast, isContested, literalPrefix, splitPatterns } from '../src/territory.ts';

const FILES = [
  { path: 'README.md', bytes: 100 },
  { path: 'src/a/x.ts', bytes: 300 },
  { path: 'src/a/z.ts', bytes: 200 },
  { path: 'src/b/y.ts', bytes: 400 },
  { path: 'docs/guide.md', bytes: 50 },
];

function owner(partial: Partial<TerritoryOwner> & { id: string }): TerritoryOwner {
  return { type: 'session', sessionId: partial.id, title: partial.id, agentId: 'fake', state: 'ready', readsReported: true, globs: [], changed: [], read: [], plan: null, ...partial };
}

const byPath = (folders: ReturnType<typeof buildFolders>) => new Map(folders.map((f) => [f.path, f]));

describe('PL-15 territory folders', () => {
  it('sizes every folder by its tracked bytes, parents before children', () => {
    const folders = buildFolders(FILES, [], false);
    expect(folders.map((f) => f.path)).toEqual(['', 'docs', 'src', 'src/a', 'src/b']);
    const m = byPath(folders);
    expect(m.get('')).toMatchObject({ bytes: 1050, files: 5, ownBytes: 100, ownFiles: 1 });
    expect(m.get('src')).toMatchObject({ bytes: 900, files: 3, ownBytes: 0, ownFiles: 0 });
    expect(m.get('src/a')).toMatchObject({ bytes: 500, files: 2 });
    expect(childFolders(folders, '').map((f) => f.path)).toEqual(['src', 'docs']);
    expect(childFolders(folders, 'src').map((f) => f.path)).toEqual(['src/a', 'src/b']);
  });

  it('puts each session only on the cells it changed, with line counts', () => {
    const one = owner({ id: 's1', changed: [{ path: 'src/a/x.ts', added: 5, removed: 1 }] });
    const two = owner({ id: 's2', changed: [{ path: 'src/b/y.ts', added: 2, removed: 0 }] });
    const m = byPath(buildFolders(FILES, [one, two], false));
    expect(m.get('src/a')!.claims).toEqual([{ ownerId: 's1', kind: 'changed', files: 1, added: 5, removed: 1, paths: ['src/a/x.ts'] }]);
    expect(m.get('src/b')!.claims.map((c) => c.ownerId)).toEqual(['s2']);
    expect(m.get('src')!.claims.map((c) => c.ownerId)).toEqual(['s1', 's2']);
    expect(m.get('docs')!.claims).toEqual([]);
  });

  it('counts a new file on the deepest folder that exists at HEAD', () => {
    const s = owner({ id: 's', changed: [{ path: 'src/c/new/deep.ts', added: 3, removed: 0 }] });
    const m = byPath(buildFolders(FILES, [s], false));
    expect(m.has('src/c')).toBe(false);
    expect(m.get('src')!.ownClaims).toMatchObject([{ ownerId: 's', kind: 'changed', files: 1, paths: ['src/c/new/deep.ts'] }]);
  });

  it('marks fenced and planned files, and a pattern that names nothing yet on its folder', () => {
    const s = owner({ id: 's', globs: ['src/b/**'] });
    const plan = owner({ id: 'plan:p.yaml#T1', type: 'plan-task', sessionId: null, globs: ['src/a/x.ts', 'src/new/**'] });
    const m = byPath(buildFolders(FILES, [s, plan], false));
    expect(m.get('src/b')!.claims).toEqual([{ ownerId: 's', kind: 'fenced', files: 1, added: 0, removed: 0, paths: ['src/b/y.ts'] }]);
    expect(m.get('src/a')!.claims).toMatchObject([{ ownerId: 'plan:p.yaml#T1', kind: 'planned', files: 1 }]);
    expect(m.get('src')!.ownClaims).toMatchObject([{ kind: 'planned', files: 0, paths: ['src/new/**'] }]);
  });

  it('ignores case on Windows only', () => {
    const s = owner({ id: 's', changed: [{ path: 'SRC/A/X.ts', added: 1, removed: 0 }], globs: ['Src/B/**'] });
    const ci = byPath(buildFolders(FILES, [s], true));
    expect(ci.get('src/a')!.claims.map((c) => c.kind)).toEqual(['changed']);
    expect(ci.get('src/b')!.claims.map((c) => c.kind)).toEqual(['fenced']);
    const cs = byPath(buildFolders(FILES, [s], false));
    expect(cs.get('src/a')!.claims).toEqual([]);
    expect(cs.get('src/b')!.claims).toEqual([]);
  });

  it('accepts backslashes in reported paths', () => {
    const s = owner({ id: 's', read: ['src\\a\\z.ts'] });
    expect(byPath(buildFolders(FILES, [s], false)).get('src/a')!.claims).toMatchObject([{ kind: 'read', paths: ['src/a/z.ts'] }]);
  });

  it('labels landings as landed, not changed', () => {
    const l = owner({ id: 'landing:1', type: 'landing', changed: [{ path: 'docs/guide.md', added: 1, removed: 1 }], globs: ['docs/**'] });
    expect(byPath(buildFolders(FILES, [l], false)).get('docs')!.claims.map((c) => c.kind)).toEqual(['landed']);
  });

  it('folds 5,000 files and eight sessions quickly', () => {
    const files = Array.from({ length: 5000 }, (_, i) => ({ path: `pkg${i % 20}/mod${i % 97}/file${i}.ts`, bytes: 100 + (i % 500) }));
    const owners = Array.from({ length: 8 }, (_, i) =>
      owner({ id: `s${i}`, globs: [`pkg${i}/**`], changed: files.slice(i * 30, i * 30 + 30).map((f) => ({ path: f.path, added: 1, removed: 0 })), read: files.slice(i * 50, i * 50 + 50).map((f) => f.path) }),
    );
    const started = performance.now();
    const folders = buildFolders(files, owners, true);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(folders.find((f) => f.path === '')!.files).toBe(5000);
  });
});

describe('PL-15 contest', () => {
  const types = new Map<string, TerritoryOwner['type']>([
    ['s1', 'session'],
    ['s2', 'session'],
    ['p', 'plan-task'],
    ['l', 'landing'],
  ]);
  const typeOf = (id: string) => types.get(id);
  const claim = (ownerId: string, kind: 'changed' | 'read' | 'fenced' | 'planned' | 'landed') => ({ ownerId, kind, files: 1, added: 0, removed: 0, paths: [] });

  it('needs two owners that change, fence or plan', () => {
    expect(contestLabel(contestOf([claim('s1', 'changed'), claim('s2', 'changed')], typeOf))).toBe('Contested: 2 sessions');
    expect(contestLabel(contestOf([claim('s1', 'changed'), claim('s1', 'fenced')], typeOf))).toBe('');
    expect(contestLabel(contestOf([claim('s1', 'changed'), claim('s2', 'read')], typeOf))).toBe('');
    expect(contestLabel(contestOf([claim('s1', 'changed'), claim('l', 'landed')], typeOf))).toBe('');
    expect(contestLabel(contestOf([claim('s1', 'fenced'), claim('p', 'planned')], typeOf))).toBe('Contested: 1 session and 1 plan task');
  });

  it('counts only the layers shown', () => {
    const c = contestOf([claim('s1', 'changed'), claim('s2', 'fenced')], typeOf, new Set(['changed']));
    expect(isContested(c)).toBe(false);
  });
});

describe('PL-15 forecast', () => {
  const owners = [
    owner({ id: 's1', changed: [{ path: 'src/a/x.ts', added: 1, removed: 0 }] }),
    owner({ id: 's2', changed: [{ path: 'src/b/y.ts', added: 1, removed: 0 }], globs: ['src/b'] }),
    owner({ id: 's3', changed: [{ path: 'src/a/z.ts', added: 1, removed: 0 }] }),
    owner({ id: 'plan:p#T2', type: 'plan-task', sessionId: null, globs: ['src/**/*.ts'] }),
  ];

  it('lists the sessions, fences and plan tasks a pattern meets', () => {
    const hits = forecast(['src/a/**'], owners, false);
    expect(hits.map((h) => [h.ownerId, h.kinds])).toEqual([
      ['s1', ['changing']],
      ['s3', ['changing']],
      ['plan:p#T2', ['planned']],
    ]);
    expect(forecast(['src/b'], owners, false).find((h) => h.ownerId === 's2')!.kinds).toEqual(['changing', 'fenced']);
  });

  it('finds free ground', () => {
    expect(forecast(['docs/**'], owners, false)).toEqual([]);
    expect(forecast([], owners, false)).toEqual([]);
  });

  it('splits typed patterns', () => {
    expect(splitPatterns('src/a/**, docs\n./tools/ ; src/a/**')).toEqual(['src/a/**', 'docs', 'tools']);
  });
});

describe('PL-15 paths', () => {
  it('walks up to the repository', () => {
    expect(ancestors('a/b/c')).toEqual(['a/b/c', 'a/b', 'a', '']);
    expect(ancestors('')).toEqual(['']);
  });
  it('reads the literal folders of a pattern', () => {
    expect(literalPrefix('src/b/**')).toBe('src/b');
    expect(literalPrefix('**/*.ts')).toBe('');
    expect(literalPrefix('docs')).toBe('docs');
    expect(literalPrefix('src/*/x')).toBe('src');
  });
});
