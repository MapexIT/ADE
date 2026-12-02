import { describe, expect, it } from 'vitest';
import {
  analyse,
  coverage,
  fileRest,
  filesToMark,
  isIdentifier,
  parseHunks,
  placeIds,
  repeatsView,
  reviewFold,
  shapeOf,
  tokenEdits,
  tokens,
} from '../src/repeats.ts';

interface H {
  old?: number;
  rm?: string[];
  new?: number;
  add?: string[];
}

/** A `git diff -U0` patch for the given files and hunks. */
function patch(files: Record<string, H[]>): string {
  const out: string[] = [];
  for (const [path, hunks] of Object.entries(files)) {
    out.push(`diff --git a/${path} b/${path}`, 'index 1111111..2222222 100644', `--- a/${path}`, `+++ b/${path}`);
    for (const h of hunks) {
      const rm = h.rm ?? [];
      const add = h.add ?? [];
      out.push(`@@ -${h.old ?? 1},${rm.length} +${h.new ?? 1},${add.length} @@ ctx`);
      out.push(...rm.map((l) => `-${l}`), ...add.map((l) => `+${l}`));
    }
  }
  return `${out.join('\n')}\n`;
}

const rename = (n: number, extra = '') => ({ old: n, rm: [`  const u${extra} = getUser(id);`], new: n, add: [`  const u${extra} = fetchUser(id);`] });
const view = (p: string, reviewed: string[] = [], marked: string[] = []) =>
  repeatsView(analyse(p), { reviewed: new Set(reviewed), marked: new Set(marked), reviewedFiles: new Set(), tree: 't' });

describe('RV-23 tokens', () => {
  it('splits identifiers, numbers, strings and punctuation and drops whitespace', () => {
    expect(tokens('const x = foo.bar(42, "a b", \'c\');')).toEqual(['const', 'x', '=', 'foo', '.', 'bar', '(', '42', ',', '"a b"', ',', "'c'", ')', ';']);
    expect(tokens('a  +=\t0x1F + 1.5')).toEqual(['a', '+', '=', '0x1F', '+', '1.5']);
    expect(tokens('const größe = $el_2 + `t ${x}`;')).toEqual(['const', 'größe', '=', '$el_2', '+', '`t ${x}`', ';']);
    expect(tokens('"escaped \\" quote" x')).toEqual(['"escaped \\" quote"', 'x']);
    expect(isIdentifier('getUser')).toBe(true);
    expect(isIdentifier('名前')).toBe(true);
    expect(isIdentifier('a.b')).toBe(false);
  });

  it('finds the replaced token runs with a minimal diff', () => {
    expect(tokenEdits(['a', '(', 'x', ')'], ['b', '(', 'x', ')'])).toEqual([{ a0: 0, a1: 1, b0: 0, b1: 1 }]);
    expect(tokenEdits(['f', '(', ')'], ['f', '(', 'y', ')'])).toEqual([{ a0: 2, a1: 2, b0: 2, b1: 3 }]);
    expect(tokenEdits(['a'], ['a'])).toEqual([]);
  });
});

describe('RV-23 patch parsing', () => {
  it('reads paths, line numbers, deleted files, quoted paths and binary files', () => {
    const text = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -3 +3 @@ function x() {',
      '-old',
      '+new',
      '\\ No newline at end of file',
      '@@ -10,0 +11,2 @@',
      '+--- looks like a header',
      '++++ and so does this',
      'diff --git a/gone.ts b/gone.ts',
      'deleted file mode 100644',
      '--- a/gone.ts',
      '+++ /dev/null',
      '@@ -1,2 +0,0 @@',
      '-x',
      '-y',
      'diff --git "a/sp\\303\\251cial\\tname.ts" "b/sp\\303\\251cial\\tname.ts"',
      '--- "a/sp\\303\\251cial\\tname.ts"',
      '+++ "b/sp\\303\\251cial\\tname.ts"',
      '@@ -1 +1 @@',
      '-a',
      '+b',
      'diff --git a/img.png b/img.png',
      'Binary files a/img.png and b/img.png differ',
      '',
    ].join('\n');
    const parsed = parseHunks(text);
    expect(parsed.binaryFiles).toBe(1);
    expect(parsed.hunks.map((h) => [h.path, h.index, h.oldStart, h.newStart, h.removed, h.added])).toEqual([
      ['src/a.ts', 0, 3, 3, ['old'], ['new']],
      ['src/a.ts', 1, 10, 11, [], ['--- looks like a header', '+++ and so does this']],
      ['gone.ts', 0, 1, 0, ['x', 'y'], []],
      ['spécial\tname.ts', 0, 1, 1, ['a'], ['b']],
    ]);
  });

  it('keeps at most the hunk limit and counts the rest', () => {
    const p = patch({ a: [1, 2, 3, 4, 5].map((n) => rename(n)) });
    const parsed = parseHunks(p, 3);
    expect(parsed.hunks).toHaveLength(3);
    expect(parsed.cutHunks).toBe(2);
  });
});

describe('RV-23 groups', () => {
  it('groups a rename across five hunks as one replacement, also when a hunk has it twice', () => {
    const p = patch({
      'a.ts': [rename(1), { old: 9, rm: ['getUser(a); getUser(b);'], new: 9, add: ['fetchUser(a); fetchUser(b);'] }],
      'b.ts': [rename(4)],
      'c.ts': [rename(2)],
      'd.ts': [{ old: 1, rm: ['export function getUser(id) {'], new: 1, add: ['export function fetchUser(id) {'] }],
    });
    const v = view(p);
    expect(v.groups).toHaveLength(1);
    const g = v.groups[0]!;
    expect(g).toMatchObject({ kind: 'replacement', replacements: [{ from: 'getUser', to: 'fetchUser' }], files: 4, state: 'not-reviewed', canLookBehind: true, finishes: 4 });
    expect(g.places).toHaveLength(5);
    const first = g.places[0]!;
    expect(first).toMatchObject({ path: 'a.ts', oldLine: 1, newLine: 1, oldText: '  const u = getUser(id);', newText: '  const u = fetchUser(id);' });
    expect(first.oldText.slice(...first.marks.old[0]!)).toBe('getUser');
    expect(first.newText.slice(...first.marks.new[0]!)).toBe('fetchUser');
    expect(g.places[1]!.marks.new).toHaveLength(2);
    expect(v).toMatchObject({ coveredLines: 10, changedLines: 10 });
  });

  it('lists a hunk with the rename and another edit as not quite the same, never as a place', () => {
    const p = patch({
      'a.ts': [rename(1)],
      'b.ts': [rename(1)],
      'c.ts': [rename(1)],
      'odd.ts': [{ old: 5, rm: ['getUser(id, { timeout: 5 });'], new: 5, add: ['fetchUser(id, { timeoutMs: 5 });'] }],
      'more.ts': [{ old: 2, rm: ['x = getUser(id);'], new: 2, add: ['x = fetchUser(id);', 'log(x);', 'track(x);'] }],
    });
    const g = view(p).groups[0]!;
    expect(g.places.map((pl) => pl.path)).toEqual(['a.ts', 'b.ts', 'c.ts']);
    expect(g.odd.map((o) => [o.path, o.newLine, o.extra])).toEqual([
      ['odd.ts', 5, 'also changes `timeout` to `timeoutMs`'],
      ['more.ts', 2, 'also adds 2 lines'],
    ]);
    // Not quite the same files are not finished by the group.
    expect(g.finishes).toBe(3);
    expect(view(p).rest).toEqual([
      { path: 'a.ts', lines: [] },
      { path: 'b.ts', lines: [] },
      { path: 'c.ts', lines: [] },
    ]);
  });

  it('needs three places, and more than three different edits is a same edit group', () => {
    expect(view(patch({ a: [rename(1)], b: [rename(1)] })).groups).toEqual([]);
    const many = { old: 1, rm: ['a(b, c, d, e);'], new: 1, add: ['w(x, y, z, q);'] };
    const g = view(patch({ a: [many], b: [many], c: [many] })).groups[0]!;
    expect(g.kind).toBe('same-edit');
    expect(g.replacements).toHaveLength(5);
    expect(g.canLookBehind).toBe(false);
  });

  it('finds the same line added and the same line removed', () => {
    const imp = "import { log } from './log';";
    const v = view(
      patch({
        a: [{ old: 0, new: 1, add: [imp] }, { old: 7, rm: ['console.debug(x);'], new: 7 }],
        b: [{ old: 0, new: 1, add: [`  ${imp}`] }, { old: 3, rm: ['console.debug(x);'], new: 2 }],
        c: [{ old: 0, new: 1, add: [imp] }, { old: 9, rm: ['console.debug(x);'], new: 9 }],
      }),
    );
    expect(v.groups.map((g) => [g.kind, g.sample, g.places.length, g.files]).sort()).toEqual([
      ['line-added', imp, 3, 3],
      ['line-removed', 'console.debug(x);', 3, 3],
    ]);
  });

  it('finds formatting only changes: indentation, CRLF and blank lines, with three changed lines', () => {
    // Counted on both sides, as in the coverage line: one changed line each way is 2 of the 3 needed.
    const p = patch({ a: [{ old: 1, rm: ['if (x) {'], new: 1, add: ['  if (x) {'] }] });
    expect(view(p).groups).toEqual([]);
    const p2 = patch({
      a: [{ old: 1, rm: ['if (x) {'], new: 1, add: ['  if (x) {'] }],
      b: [{ old: 2, rm: ['return 1;\r'], new: 2, add: ['return 1;'] }, { old: 8, new: 9, add: [''] }],
    });
    const g = view(p2).groups[0]!;
    expect(g).toMatchObject({ kind: 'formatting', files: 2 });
    expect(g.places).toHaveLength(3);
  });

  it('pairs a moved block, even reindented, and keeps it out of the added and removed groups', () => {
    const block = ['function helper() {', '  return compute(1, 2);', '}'];
    const v = view(
      patch({
        'from.ts': [{ old: 10, rm: block, new: 9 }],
        'to.ts': [{ old: 3, new: 4, add: block.map((l) => `    ${l}`) }],
      }),
    );
    expect(v.groups).toHaveLength(1);
    expect(v.groups[0]).toMatchObject({ kind: 'moved', blocks: 1, lines: 3, files: 2, sample: 'function helper() {' });
    expect(v.groups[0]!.places.map((pl) => [pl.path, pl.oldLine, pl.newLine])).toEqual([
      ['from.ts', 10, 0],
      ['to.ts', 0, 4],
    ]);
  });

  it('does not shape a hunk over 400 tokens on a side', () => {
    const long = Array.from({ length: 201 }, (_, i) => `a${i}`).join(' + ');
    expect(shapeOf({ removed: [long], added: [long.replace('a0', 'b0')] })).toBeNull();
    const big = { old: 1, rm: [long], new: 1, add: [long.replace('a0', 'b0')] };
    expect(view(patch({ a: [big], b: [big], c: [big] })).groups).toEqual([]);
  });
});

describe('RV-23 places, coverage and the rest', () => {
  it('gives stable place ids that change with the text and agree across CRLF and LF', () => {
    const p = patch({ a: [rename(1), rename(5)], b: [rename(1)] });
    const ids = placeIds(parseHunks(p).hunks);
    expect(new Set(ids).size).toBe(3);
    expect(placeIds(parseHunks(p).hunks)).toEqual(ids);
    const crlf = patch({ a: [{ ...rename(1), rm: ['  const u = getUser(id);\r'], add: ['  const u = fetchUser(id);\r'] }] });
    expect(placeIds(parseHunks(crlf).hunks)[0]).toBe(ids[0]);
    const edited = patch({ a: [{ ...rename(1), add: ['  const u = fetchUser(id, 1);'] }] });
    expect(placeIds(parseHunks(edited).hunks)[0]).not.toBe(ids[0]);
  });

  it('counts covered lines and lists the changes outside every group per file', () => {
    const a = analyse(
      patch({
        a: [rename(1), { old: 20, rm: ['x'], new: 20, add: ['y', 'z'] }, { old: 30, rm: ['gone'], new: 30 }],
        b: [rename(1)],
        c: [rename(1)],
        untouched: [{ old: 1, rm: ['q'], new: 1, add: ['r'] }],
      }),
    );
    expect(coverage(a)).toEqual({ coveredLines: 6, changedLines: 12 });
    expect(fileRest(a)).toEqual([
      { path: 'a', lines: [20, 31] },
      { path: 'b', lines: [] },
      { path: 'c', lines: [] },
    ]);
  });
});

describe('RV-23 review state', () => {
  const p = patch({ a: [rename(1)], b: [rename(1)], c: [rename(1), { old: 9, rm: ['x'], new: 9, add: ['y'] }] });

  it('rebuilds reviewed places from events, and says when a reviewed group changed', () => {
    const a = analyse(p);
    const g = view(p).groups[0]!;
    const ids = g.places.map((pl) => pl.id);
    const fold = reviewFold([
      { groupId: g.id, placeIds: ids, on: true, filesMarked: ['a', 'b'] },
      { groupId: 'other', placeIds: ['zz'], on: true, filesMarked: [] },
      { groupId: 'other', placeIds: ['zz'], on: false, filesMarked: [] },
    ]);
    expect([...fold.reviewed]).toEqual(ids);
    expect([...fold.marked]).toEqual([g.id]);
    expect([...fold.filesMarked]).toEqual(['a', 'b']);
    expect(view(p, ids, [g.id]).groups[0]).toMatchObject({ state: 'reviewed', finishes: 0 });
    expect(view(p, ids.slice(1), [g.id]).groups[0]).toMatchObject({ state: 'changed-since', changed: 1 });
    // A place the group marked whose text changed (its old id is gone) also counts as changed since review.
    const v2 = repeatsView(analyse(p), { reviewed: new Set([...ids, 'old']), marked: new Set([g.id]), byGroup: new Map([[g.id, new Set([...ids, 'old'])]]), reviewedFiles: new Set(), tree: 't' });
    expect(v2.groups[0]).toMatchObject({ state: 'changed-since', changed: 1 });
    expect(fold.byGroup.get('other')).toEqual(new Set());
    expect(view(p, ids.slice(1)).groups[0]!.state).toBe('not-reviewed');
    // c.ts has a change outside the group, so marking finishes a and b only.
    expect(filesToMark(a, new Set(), new Set(ids), { on: true, reviewedFiles: new Set(['b']), madeByGroups: new Set() })).toEqual(['a']);
    // Unmarking removes only the file marks groups made.
    expect(filesToMark(a, new Set(ids), new Set(), { on: false, reviewedFiles: new Set(), madeByGroups: new Set(['a']) })).toEqual(['a']);
  });
});

describe('RV-23 limits', () => {
  it('groups 4 000 hunks well inside the bound', () => {
    const files: Record<string, H[]> = {};
    for (let f = 0; f < 400; f++) {
      files[`src/f${f}.ts`] = Array.from({ length: 10 }, (_, i) =>
        i % 3 === 0
          ? { old: i * 10 + 1, rm: [`  const v${i} = getUser(request.params.id, options, ${i});`], new: i * 10 + 1, add: [`  const v${i} = fetchUser(request.params.id, options, ${i});`] }
          : i % 3 === 1
            ? { old: i * 10 + 1, rm: [`  if (value${i} > limit) { report(value${i}, "too big"); }`], new: i * 10 + 1, add: [`  if (value${i} >= limit) { report(value${i}, 'too big', ${f}); }`] }
            : { old: i * 10 + 1, new: i * 10 + 2, add: ["import { log } from './log';"] },
      );
    }
    const text = patch(files);
    const started = performance.now();
    const v = repeatsView(analyse(text), { reviewed: new Set(), marked: new Set(), reviewedFiles: new Set(), tree: 't' });
    const ms = performance.now() - started;
    expect(v.changedLines).toBeGreaterThan(4000);
    expect(v.groups.map((g) => g.kind)).toEqual(expect.arrayContaining(['replacement', 'line-added']));
    // The reference bound is 400 ms; this allows slow CI machines several times that.
    expect(ms).toBeLessThan(4000);
  });
});

describe('RV-23 bounded token diff', () => {
  it('rebuilds the new side from the edits, finds a minimal diff and stops past its bound', () => {
    const cases: [string, string][] = [
      ['a b c d e', 'a x c d y e'],
      ['f ( a , b ) ;', 'g ( a , b , c ) ;'],
      ['', 'a b'],
      ['a b', ''],
      ['a b c', 'c b a'],
    ];
    for (const [x, y] of cases) {
      const a = x ? x.split(' ') : [];
      const b = y ? y.split(' ') : [];
      const edits = tokenEdits(a, b, 400, 64)!;
      const rebuilt: string[] = [];
      let ai = 0;
      for (const e of edits) {
        rebuilt.push(...a.slice(ai, e.a0), ...b.slice(e.b0, e.b1));
        ai = e.a1;
      }
      rebuilt.push(...a.slice(ai));
      expect(rebuilt, `${x} -> ${y}`).toEqual(b);
    }
    const size = (e: { a0: number; a1: number; b0: number; b1: number }[]) => e.reduce((n, r) => n + (r.a1 - r.a0) + (r.b1 - r.b0), 0);
    expect(size(tokenEdits(['a', 'b', 'c'], ['c', 'b', 'a'])!)).toBe(4);
    expect(size(tokenEdits('a x c d y e'.split(' '), 'a b c d e'.split(' '))!)).toBe(3);
    expect(tokenEdits(['a', 'b', 'c'], ['x', 'y', 'z'], 400, 5)).toBeNull();
    expect(tokenEdits(['a', 'b', 'c'], ['x', 'y', 'z'], 400, 6)).toEqual([{ a0: 0, a1: 3, b0: 0, b1: 3 }]);
  });
});
