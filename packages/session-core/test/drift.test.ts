import type { SessionEvent } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import {
  driftAnalyse,
  baseDeclarations,
  declaration,
  driftFindings,
  driftFoundIds,
  driftOpenFor,
  driftSeenFold,
  driftSentence,
  driftSummary,
  driftWithStates,
  parseGrep,
  parsePatch,
  repositoryCandidates,
  repositoryFindings,
  repositoryPatterns,
  sameRequest,
  significant,
  type DriftSessionInput,
} from '../src/drift.ts';
import { projectSession } from '../src/projection.ts';

// ------------------------------------------------------------------------------------------- patch builders

const newFile = (path: string, lines: string[]) =>
  [`diff --git a/${path} b/${path}`, 'new file mode 100644', 'index 0000000..1111111', '--- /dev/null', `+++ b/${path}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)].join('\n');

const changed = (path: string, hunks: { at: number; removed?: string[]; added?: string[] }[]) =>
  [
    `diff --git a/${path} b/${path}`,
    'index 1111111..2222222 100644',
    `--- a/${path}`,
    `+++ b/${path}`,
    ...hunks.flatMap((h) => {
      const r = h.removed ?? [];
      const a = h.added ?? [];
      return [`@@ -${r.length ? h.at : h.at - 1},${r.length} +${a.length ? h.at : h.at - 1},${a.length} @@`, ...r.map((l) => `-${l}`), ...a.map((l) => `+${l}`)];
    }),
  ].join('\n');

const session = (id: string, patch: string, extra: Partial<DriftSessionInput> = {}): DriftSessionInput => ({
  id,
  analysis: driftAnalyse(parsePatch(patch)),
  baseDeclared: new Map(),
  prompt: '',
  workItemRef: null,
  groups: [],
  ...extra,
});

const helper = (fn: string, unit: string) => [
  `export function ${fn}(text: string): number {`,
  `  const match = /^(\\d+)(ms|s|m|h)$/.exec(text.trim());`,
  `  if (!match) throw new Error('Not a duration: ' + text);`,
  `  const amount = Number(match[1]);`,
  `  switch (match[2]) {`,
  `    case 'ms': return amount;`,
  `    case 's': return amount * 1000;`,
  `    case 'm': return amount * 60_000;`,
  `    default: return amount * 3_600_000; // ${unit}`,
  `  }`,
  `}`,
];

// ------------------------------------------------------------------------------------------- parsing

describe('parsePatch', () => {
  it('reads new, changed, renamed, deleted and binary files with line numbers', () => {
    const patch = [
      newFile('src/a.ts', ['one', 'two']),
      changed('src/b.ts', [
        { at: 3, removed: ['old three'], added: ['new three', 'new four'] },
        { at: 10, added: ['inserted'] },
      ]),
      'diff --git a/x.ts b/y.ts',
      'similarity index 90%',
      'rename from x.ts',
      'rename to y.ts',
      'index 1..2 100644',
      '--- a/x.ts',
      '+++ b/y.ts',
      '@@ -2 +2 @@',
      '-before',
      '+after',
      'diff --git a/gone.ts b/gone.ts',
      'deleted file mode 100644',
      '--- a/gone.ts',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '--- not a header, a removed line',
      'diff --git a/pic.png b/pic.png',
      'index 1..2 100644',
      'Binary files a/pic.png and b/pic.png differ',
    ].join('\n');
    const files = parsePatch(patch);
    expect(files.map((f) => [f.path, f.status, f.oldPath, f.binary])).toEqual([
      ['src/a.ts', 'added', null, false],
      ['src/b.ts', 'modified', null, false],
      ['y.ts', 'renamed', 'x.ts', false],
      ['gone.ts', 'deleted', null, false],
      ['pic.png', 'modified', null, true],
    ]);
    expect(files[0]!.hunks[0]!.added).toEqual([
      { line: 1, text: 'one' },
      { line: 2, text: 'two' },
    ]);
    expect(files[1]!.hunks[0]).toEqual({ removed: [{ line: 3, text: 'old three' }], added: [{ line: 3, text: 'new three' }, { line: 4, text: 'new four' }] });
    expect(files[1]!.hunks[1]!.added).toEqual([{ line: 10, text: 'inserted' }]);
    expect(files[3]!.hunks[0]!.removed).toEqual([{ line: 1, text: '-- not a header, a removed line' }]);
  });

  it('reads CRLF output the same as LF', () => {
    const lf = newFile('a.ts', helper('parseDuration', 'h'));
    expect(parsePatch(lf.replace(/\n/g, '\r\n'))).toEqual(parsePatch(lf));
  });

  it('leaves out imports, punctuation, comments and blank lines', () => {
    expect(significant("import { x } from './x';")).toBe(false);
    expect(significant('using System.Text;')).toBe(false);
    expect(significant('#include <stdio.h>')).toBe(false);
    expect(significant('from os import path')).toBe(false);
    expect(significant('  });')).toBe(false);
    expect(significant('// a comment')).toBe(false);
    expect(significant('   ')).toBe(false);
    expect(significant('return amount * 1000;')).toBe(true);
  });
});

// ------------------------------------------------------------------------------------------- built twice

describe('Built twice', () => {
  it('finds the same lines and near-identical lines once names are ignored', () => {
    const a = session('a', newFile('src/lib/time.ts', helper('parseDuration', 'h')));
    const b = session('b', newFile('src/util/duration.ts', helper('parseDuration', 'h')));
    const c = session('c', newFile('src/other.ts', helper('toMillis', 'hours')));
    const same = driftFindings([a, b]);
    expect(same.filter((f) => f.kind === 'same-lines')).toHaveLength(1);
    expect(same[0]).toMatchObject({ kind: 'same-lines', a: { sessionId: 'a', path: 'src/lib/time.ts', line: 1 }, b: { sessionId: 'b', path: 'src/util/duration.ts', line: 1 } });
    // The declaration is inside the run, so no separate name finding.
    expect(same.some((f) => f.kind === 'same-name')).toBe(false);
    const near = driftFindings([a, c]).filter((f) => f.kind === 'near-lines');
    expect(near).toHaveLength(1);
    expect(near[0]!.lineCount).toBe(9);
  });

  it('needs 6 significant lines or 240 characters', () => {
    const five = ['total += compute(1);', 'total -= compute(2);', 'total *= compute(3);', 'total /= compute(4);', 'total %= compute(5);'];
    expect(driftFindings([session('a', newFile('a.ts', five)), session('b', newFile('b.ts', five))])).toEqual([]);
    const six = [...five, 'total **= compute(6);'];
    expect(driftFindings([session('a', newFile('a.ts', six)), session('b', newFile('b.ts', six))]).map((f) => f.kind)).toEqual(['same-lines']);
    const long = [`throw new Error('${'1'.repeat(100)}');`, `console.warn('${'2'.repeat(100)}');`, `logger.info('${'3'.repeat(100)}');`];
    expect(driftFindings([session('a', newFile('a.ts', long)), session('b', newFile('b.ts', long))]).map((f) => f.kind)).toEqual(['same-lines']);
  });

  it('ignores imports and punctuation and needs different lines', () => {
    const imports = ["import a from 'a';", "import b from 'b';", "import c from 'c';", "import d from 'd';", "import e from 'e';", "import f from 'f';", '});', '});'];
    expect(driftFindings([session('a', newFile('a.ts', imports)), session('b', newFile('b.ts', imports))])).toEqual([]);
    const same = Array.from({ length: 8 }, () => 'value,');
    expect(driftFindings([session('a', newFile('a.ts', same)), session('b', newFile('b.ts', same))])).toEqual([]);
  });

  it('merges overlapping runs into the longest', () => {
    const block = helper('parseDuration', 'h');
    const a = session('a', newFile('a.ts', block));
    const b = session('b', newFile('b.ts', [...block, '', ...block.slice(0, 7)]));
    const found = driftFindings([a, b]).filter((f) => f.kind === 'same-lines');
    expect(found).toHaveLength(1);
    expect(found[0]!.lineCount).toBe(9);
  });

  it('finds the same new name and the same new file, but not a stop-list name or one the base has', () => {
    const a = session('a', newFile('src/a.ts', ['export function parseDuration(t) { return 1; }', 'export function render() {}']));
    const b = session('b', newFile('src/b.ts', ['export const parseDuration = (t) => 2;', 'export function render() {}']));
    expect(driftFindings([a, b]).map((f) => [f.kind, f.name])).toEqual([['same-name', 'parseDuration']]);
    const atBase = { ...b, baseDeclared: new Map([['parseDuration', [{ path: 'lib.ts', line: 3 }]]]) };
    expect(driftFindings([a, atBase])).toEqual([]);
    const f1 = session('a', newFile('docs/notes.md', ['hello']));
    const f2 = session('b', newFile('docs/notes.md', ['world']));
    expect(driftFindings([f1, f2]).map((f) => [f.kind, f.a.path])).toEqual([['same-file', 'docs/notes.md']]);
  });

  it('skips lockfiles, minified files, snapshots and build output', () => {
    const block = helper('parseDuration', 'h');
    for (const path of ['pnpm-lock.yaml', 'app.min.js', 'dist/a.js', 'src/__snapshots__/a.ts.snap', 'node_modules/x/a.js']) {
      expect(driftFindings([session('a', newFile(path, block)), session('b', newFile(path, block))])).toEqual([]);
    }
  });
});

// ------------------------------------------------------------------------------------------- declarations

describe('declarations', () => {
  it('recognises declarations in several languages', () => {
    const cases: [string, string | null][] = [
      ['export async function loadUser(id) {', 'loadUser'],
      ['export const formatBytes = (n: number) => {', 'formatBytes'],
      ['export interface UserRecord {', 'UserRecord'],
      ['export type Duration = number;', 'Duration'],
      ['class TokenBucket:', 'TokenBucket'],
      ['    def refill_bucket(self, now):', 'refill_bucket'],
      ['func (b *Bucket) TakeToken(n int) bool {', 'TakeToken'],
      ['type Bucket struct {', 'Bucket'],
      ['pub fn take_token(&mut self) -> bool {', 'take_token'],
      ['pub struct RateLimiter {', 'RateLimiter'],
      ['    public async Task<int> CountUsers(string tenant)', 'CountUsers'],
      ['public sealed class UserCache', 'UserCache'],
      ['    private static String joinNames(List<String> names) {', 'joinNames'],
      ['    suspend fun fetchProfile(id: String): Profile {', 'fetchProfile'],
      ['    func loadAvatar(for user: User) {', 'loadAvatar'],
      ['  const local = 1;', null],
      ['return formatBytes(n);', null],
    ];
    for (const [line, name] of cases) expect(declaration(line), line).toBe(name);
  });
});

// ------------------------------------------------------------------------------------------- removed here, used there

describe('Removed here, used there', () => {
  it('finds a removed or renamed declaration the other session uses, with the places', () => {
    const a = session('a', changed('src/cache.ts', [{ at: 4, removed: ['export function cacheFor(key: string) {'], added: ['export function cacheUntil(key: string) {'] }]));
    const b = session('b', newFile('src/user.ts', ['const hit = cacheFor(userKey);', 'const other = 1;', 'return cacheFor(teamKey) ?? hit;']));
    const found = driftFindings([a, b]).filter((f) => f.kind === 'removed-used');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ name: 'cacheFor', lineCount: 2, a: { sessionId: 'a', path: 'src/cache.ts', line: 4 }, b: { sessionId: 'b', path: 'src/user.ts', line: 1 } });
    expect(found[0]!.places).toEqual([
      { path: 'src/user.ts', line: 1 },
      { path: 'src/user.ts', line: 3 },
    ]);
  });

  it('says nothing when the name is still declared elsewhere in the session', () => {
    const a = session(
      'a',
      [changed('src/cache.ts', [{ at: 4, removed: ['export function cacheFor(key: string) {'] }]), newFile('src/cache2.ts', ['export function cacheFor(key: string) {'])].join('\n'),
    );
    const b = session('b', newFile('src/user.ts', ['const hit = cacheFor(userKey);']));
    expect(driftFindings([a, b]).filter((f) => f.kind === 'removed-used')).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------- same request

describe('Same request', () => {
  const prompt = 'Add a parseDuration helper that turns strings like 5m and 2h into milliseconds and use it in the scheduler';
  it('matches a shared work item or near-identical prompts, unless started together', () => {
    expect(sameRequest({ prompt: '', workItemRef: 'sc-4821', groups: [] }, { prompt: 'x', workItemRef: 'sc-4821', groups: [] })).toEqual({ by: 'work-item', ref: 'sc-4821' });
    expect(sameRequest({ prompt, workItemRef: null, groups: [] }, { prompt: `${prompt} please`, workItemRef: null, groups: [] })).toMatchObject({ by: 'prompt' });
    expect(sameRequest({ prompt, workItemRef: null, groups: ['bulk:1'] }, { prompt, workItemRef: null, groups: ['bulk:1'] })).toBeNull();
    expect(sameRequest({ prompt: 'fix the bug', workItemRef: null, groups: [] }, { prompt: 'fix the bug', workItemRef: null, groups: [] })).toBeNull();
    expect(sameRequest({ prompt, workItemRef: null, groups: [] }, { prompt: 'Write a completely different thing about the login page and its error messages today', workItemRef: null, groups: [] })).toBeNull();
    const found = driftFindings([session('a', '', { prompt }), session('b', '', { prompt })]);
    expect(found.map((f) => f.kind)).toEqual(['same-request']);
  });
});

// ------------------------------------------------------------------------------------------- ids, states, events

describe('ids and states', () => {
  it('keeps ids stable when lines move, and the hash changes with the text', () => {
    const block = helper('parseDuration', 'h');
    const first = driftFindings([session('a', newFile('a.ts', block)), session('b', newFile('b.ts', block))])[0]!;
    const moved = driftFindings([session('a', newFile('a.ts', ['const x = 1;', ...block])), session('b', newFile('b.ts', block))])[0]!;
    expect(moved.id).toBe(first.id);
    expect(moved.a.line).toBe(2);
    const edited = driftFindings([session('a', newFile('a.ts', [...block, 'export const extra = parseDuration("1h");'])), session('b', newFile('b.ts', [...block, 'export const extra = parseDuration("1h");']))])[0]!;
    expect(edited.id).toBe(first.id);
    expect(edited.hash).not.toBe(first.hash);
  });

  it('applies Intended and Changed since, and folds found ids', () => {
    const block = helper('parseDuration', 'h');
    const raw = driftFindings([session('a', newFile('a.ts', block)), session('b', newFile('b.ts', block))]);
    const f = raw[0]!;
    expect(driftWithStates(raw, new Map())[0]!.state).toBe('new');
    const seen = driftSeenFold([{ type: 'drift.seen', findingId: f.id, hash: f.hash }]);
    expect(driftWithStates(raw, seen)[0]!.state).toBe('intended');
    expect(driftOpenFor(driftWithStates(raw, seen), 'a')).toEqual([]);
    expect(driftWithStates([{ ...f, hash: 'changed' }], seen)[0]!.state).toBe('changed-since');
    expect([...driftFoundIds([{ type: 'drift.found', findingIds: [f.id] }, { type: 'other' }])]).toEqual([f.id]);
  });

  it('writes rows and summaries in words', () => {
    const block = helper('parseDuration', 'h');
    const f = driftFindings([session('a', newFile('src/lib/time.ts', block)), session('b', newFile('src/util/duration.ts', block))])[0]!;
    const names = (id: string | null) => (id === 'a' ? 'Kestrel' : id === 'b' ? 'Heron' : 'the repository');
    expect(driftSentence(f, names)).toBe('Kestrel and Heron · Same 9 lines · src/lib/time.ts 1 to 9 and src/util/duration.ts 1 to 9');
    expect(driftSummary(f, 'a', names)).toBe('Heron added the same 9 lines as this session.');
    expect(driftSummary(f, 'b', names)).toBe('Kestrel added the same 9 lines as this session.');
  });

  it('projects one timeline card per turn and joins later finds', () => {
    const base = { sessionId: 's', ts: '2026-12-02T10:00:00.000Z' };
    const events: SessionEvent[] = [
      { ...base, seq: 1, type: 'drift.found', turnId: 't1', findingIds: ['x'], summary: 'Heron added the same 14 lines as this session.' },
      { ...base, seq: 2, type: 'drift.found', turnId: 't1', findingIds: ['y', 'x'], summary: 'Other' },
      { ...base, seq: 3, type: 'drift.seen', findingId: 'x', hash: 'h' },
      { ...base, seq: 4, type: 'drift.found', turnId: 't2', findingIds: ['z'], summary: 'Third' },
    ];
    const cards = projectSession(events).items.filter((i) => i.kind === 'drift');
    expect(cards).toEqual([
      { kind: 'drift', key: 'drift:t1', turnId: 't1', findingIds: ['x', 'y'], summary: 'Heron added the same 14 lines as this session.' },
      { kind: 'drift', key: 'drift:t2', turnId: 't2', findingIds: ['z'], summary: 'Third' },
    ]);
  });
});

// ------------------------------------------------------------------------------------------- the repository

describe('Already in the repository', () => {
  it('finds a declaration and a block the base already has, and not code the session moved', () => {
    const block = helper('formatBytes', 'h');
    const s = session('a', newFile('src/new/bytes.ts', block));
    const patterns = repositoryPatterns(s.analysis);
    expect(patterns[0]).toBe('formatBytes');
    expect(patterns.length).toBeLessThanOrEqual(200);
    const commit = 'abc123';
    const out = [
      `${commit}:src/lib/format.ts\u000012\u0000export function formatBytes(text: string): number {\r`,
      `${commit}:src/lib/format.ts\u000013\u0000  const match = /^(\\d+)(ms|s|m|h)$/.exec(text.trim());`,
      `${commit}:src/lib/format.ts\u000014\u0000  if (!match) throw new Error('Not a duration: ' + text);`,
      `${commit}:src/app.ts\u00003\u0000const size = formatBytes(n);`,
    ].join('\n');
    const hits = parseGrep(out, commit);
    expect(hits[0]).toEqual({ path: 'src/lib/format.ts', line: 12, text: 'export function formatBytes(text: string): number {' });
    s.baseDeclared = baseDeclarations(hits, s.analysis.declared.keys());
    expect(s.baseDeclared.get('formatBytes')).toEqual([{ path: 'src/lib/format.ts', line: 12 }]);
    const candidates = repositoryCandidates(s.analysis, hits);
    expect(candidates).toEqual(['src/lib/format.ts']);
    const baseFile = ['// header', '', ...Array.from({ length: 9 }, (_, i) => `const filler${i} = ${i};`), ...block].join('\n');
    const found = repositoryFindings(s, new Map([['src/lib/format.ts', baseFile]]));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ kind: 'in-repository', name: null, a: { sessionId: 'a', path: 'src/new/bytes.ts', line: 1, lines: 9 }, b: { sessionId: null, path: 'src/lib/format.ts', line: 12, lines: 9 } });

    // The same code moved out of format.ts (its lines removed there) is not a finding.
    const moved = session('a', [newFile('src/new/bytes.ts', block), changed('src/lib/format.ts', [{ at: 12, removed: block }])].join('\n'), { baseDeclared: s.baseDeclared });
    expect(repositoryFindings(moved, new Map([['src/lib/format.ts', baseFile]]))).toEqual([]);
  });

  it('reports a declaration the base has elsewhere without a matching block', () => {
    const s = session('a', newFile('src/new.ts', ['export function formatBytes(n: number) { return `${n} B`; }']));
    s.baseDeclared = new Map([['formatBytes', [{ path: 'src/lib/format.ts', line: 12 }]]]);
    expect(repositoryFindings(s, new Map()).map((f) => [f.kind, f.name, f.b.path, f.b.line])).toEqual([['in-repository', 'formatBytes', 'src/lib/format.ts', 12]]);
  });
});

// ------------------------------------------------------------------------------------------- scale

describe('scale', () => {
  it('compares 8 sessions with 2 000 added lines each quickly', () => {
    const sessions = Array.from({ length: 8 }, (_, s) => {
      const lines = Array.from({ length: 2000 }, (_, i) => `const value_${s}_${i} = compute(${i}, "${s}-${(i * 7919) % 104729}");`);
      // Every session also adds one shared helper.
      return session(`s${s}`, newFile(`src/s${s}.ts`, [...lines, ...helper('parseDuration', 'h')]));
    });
    const t = performance.now();
    const found = driftFindings(sessions);
    const ms = performance.now() - t;
    expect(found.filter((f) => f.kind === 'same-lines')).toHaveLength(28);
    // The reference bound is 300 ms; CI machines get headroom.
    expect(ms).toBeLessThan(3000);
  });
});
