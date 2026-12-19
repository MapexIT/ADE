import type { LandingRecord } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import {
  approvalText,
  isUncommitted,
  LANDING_SLACK_S,
  landedHunks,
  matchBlame,
  parseBlamePorcelain,
  shortPrompt,
  meaningfulLine,
  type BlameEntry,
} from '../src/landed-blame.ts';
import { parseHunks } from '../src/repeats.ts';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const ZERO = '0'.repeat(40);
const T0 = Date.parse('2026-12-01T10:00:00Z') / 1000;
const iso = (s: number) => new Date(s * 1000).toISOString();

function record(over: Partial<LandingRecord> & Pick<LandingRecord, 'landingId'>): LandingRecord {
  return {
    workspaceId: 'w',
    sessionId: `s-${over.landingId}`,
    sessionTitle: `Session ${over.landingId}`,
    agentId: 'fake',
    mode: 'apply',
    commit: null,
    commits: [],
    patchId: null,
    landedAt: iso(T0),
    hunks: [],
    origins: [],
    truncated: false,
    ...over,
  };
}

const origin = (turnIndex: number) => ({ turnIndex, kind: 'agent' as const, toolCallId: `t${turnIndex}`, prompt: `prompt ${turnIndex}`, approval: null, at: null, focusKey: null });

function entry(over: Partial<BlameEntry> & Pick<BlameEntry, 'line' | 'hash' | 'text'>): BlameEntry {
  return { origLine: over.line, filename: 'src/a.ts', author: 'Someone', time: T0 + 600, committed: T0 + 600, summary: 'A commit', ...over };
}

describe('parseBlamePorcelain', () => {
  const out = [
    `${A} 1 1 2`,
    'author Ann',
    'author-mail <ann@example.invalid>',
    'author-time 1700000000',
    'author-tz +0000',
    'committer Ann',
    'committer-time 1700000100',
    'summary First',
    'filename src/a.ts',
    '\tconst a = 1;\r',
    `${A} 2 2`,
    '\tconst b = 2;',
    `${B} 5 3 1`,
    'author Bob',
    'author-time 1700000200',
    'committer-time 1700000300',
    'summary Second',
    'previous ' + A + ' src/old.ts',
    'filename "src/sp\\303\\244ce.ts"',
    '\treturn a + b;',
  ].join('\n');

  it('reads every line with its commit, both line numbers, times and the path in the commit', () => {
    const lines = parseBlamePorcelain(out);
    expect(lines).toEqual([
      { line: 1, origLine: 1, hash: A, filename: 'src/a.ts', author: 'Ann', time: 1700000000, committed: 1700000100, summary: 'First', text: 'const a = 1;' },
      { line: 2, origLine: 2, hash: A, filename: 'src/a.ts', author: 'Ann', time: 1700000000, committed: 1700000100, summary: 'First', text: 'const b = 2;' },
      { line: 3, origLine: 5, hash: B, filename: 'src/späce.ts', author: 'Bob', time: 1700000200, committed: 1700000300, summary: 'Second', text: 'return a + b;' },
    ]);
  });

  it('stops at the line limit and reads empty output as no lines', () => {
    expect(parseBlamePorcelain(out, 2)).toHaveLength(2);
    expect(parseBlamePorcelain('')).toEqual([]);
  });

  it('knows a line that is not committed yet', () => {
    expect(isUncommitted(ZERO)).toBe(true);
    expect(isUncommitted(A)).toBe(false);
  });
});

describe('landedHunks', () => {
  const patch = [
    'diff --git a/src/a.ts b/src/a.ts',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1,0 +2,3 @@',
    '+one\r',
    '+two',
    '+three',
    '@@ -9 +11,0 @@',
    '-gone',
    'diff --git a/src/b.ts b/src/b.ts',
    '--- a/src/b.ts',
    '+++ b/src/b.ts',
    '@@ -0,0 +1 @@',
    '+bee',
  ].join('\n');

  it('keeps the added lines with one origin per distinct turn, tool call and kind', () => {
    const traceOf = (path: string, line: number) =>
      path === 'src/b.ts' ? null : line === 4 ? { turnIndex: 1, toolCallId: 'x', kind: 'agent' as const } : { turnIndex: 0, toolCallId: null, kind: 'unreported' as const };
    const r = landedHunks(parseHunks(patch).hunks, traceOf);
    expect(r.truncated).toBe(false);
    expect(r.keys).toEqual([
      { turnIndex: 0, toolCallId: null, kind: 'unreported' },
      { turnIndex: 1, toolCallId: 'x', kind: 'agent' },
    ]);
    expect(r.hunks).toEqual([
      { path: 'src/a.ts', start: 2, lines: ['one', 'two', 'three'], origins: [0, 0, 1] },
      { path: 'src/b.ts', start: 1, lines: ['bee'], origins: [-1] },
    ]);
  });

  it('keeps at most the limit and says it cut the rest', () => {
    const r = landedHunks(parseHunks(patch).hunks, () => null, 2);
    expect(r.truncated).toBe(true);
    expect(r.hunks).toEqual([{ path: 'src/a.ts', start: 2, lines: ['one', 'two'], origins: [-1, -1] }]);
    const exact = landedHunks(parseHunks(patch).hunks, () => null, 4);
    expect(exact.truncated).toBe(false);
    const cut = landedHunks(parseHunks(patch).hunks, () => null, 3);
    expect(cut.truncated).toBe(true);
    expect(cut.hunks).toHaveLength(1);
  });
});

describe('shortPrompt and approvalText', () => {
  it('folds a prompt into one short line', () => {
    expect(shortPrompt('  Fix   the\nbug  ')).toBe('Fix the bug');
    expect(shortPrompt(null)).toBeNull();
    expect(shortPrompt('   ')).toBeNull();
    expect(shortPrompt('abcdefghij', 5)).toBe('abcd…');
  });

  it('says which approval allowed the edit, or nothing when none was asked', () => {
    expect(approvalText([])).toBeNull();
    expect(approvalText([{ title: 'Edit a.ts', decision: 'Allow once', decidedBy: 'you', forToolCall: true }])).toBe('Edit a.ts: Allow once, by you');
    expect(
      approvalText([
        { title: 'Run npm test', decision: 'Always allow', decidedBy: 'a workspace rule', forToolCall: false },
        { title: 'Edit b.ts', decision: 'Allow once', decidedBy: 'you', forToolCall: false },
      ]),
    ).toBe('Earlier in the turn: Run npm test: Always allow, by a workspace rule (and 1 more)');
  });

  it('counts only lines with letters or digits as meaningful', () => {
    expect(meaningfulLine('}')).toBe(false);
    expect(meaningfulLine('  ')).toBe(false);
    expect(meaningfulLine('});')).toBe(false);
    expect(meaningfulLine('x++')).toBe(true);
    expect(meaningfulLine('return a;')).toBe(true);
    expect(meaningfulLine('ändern')).toBe(true);
  });
});

describe('matchBlame', () => {
  const hunks = [{ path: 'src/a.ts', start: 1, lines: ['const a = 1;', 'const b = 2;', '}'], origins: [0, 1, 1] }];
  const landed = record({ landingId: 'L1', mode: 'commit', commit: A, commits: [A], patchId: 'p1', hunks, origins: [origin(0), origin(1)] });

  it('matches a landing commit by its sha, with exact line numbers', () => {
    const r = matchBlame('src/a.ts', [entry({ line: 1, hash: A, text: 'const a = 1;' }), entry({ line: 2, hash: A, text: 'const b = 2;' })], new Map(), [landed]);
    expect(r.map((m) => [m.match, m.landing, m.origin])).toEqual([
      ['commit', 0, 0],
      ['commit', 0, 1],
    ]);
  });

  it('matches any commit of a landing, and prefers the line number when the same text landed twice', () => {
    const twice = record({
      landingId: 'L2',
      mode: 'commit',
      commit: B,
      commits: [B, C],
      hunks: [{ path: 'src/a.ts', start: 1, lines: ['x = 1', 'x = 1'], origins: [0, 1] }],
      origins: [origin(0), origin(1)],
    });
    const r = matchBlame('src/a.ts', [entry({ line: 7, origLine: 2, hash: C, text: 'x = 1' })], new Map(), [twice]);
    expect(r[0]).toMatchObject({ match: 'commit', landing: 0, origin: 1 });
  });

  it('matches by patch-id a commit made from a landing after it, and not one made before it', () => {
    const after = entry({ line: 1, hash: B, text: 'const a = 1;', committed: T0 + 3600 });
    expect(matchBlame('src/a.ts', [after], new Map([[B, 'p1']]), [landed])[0]).toMatchObject({ match: 'patch-id', landing: 0, origin: 0 });
    const before = entry({ line: 1, hash: B, text: 'const a = 1;', committed: T0 - 3600 });
    // Before the landing: not by patch-id, and the line-content step has the same time rule.
    expect(matchBlame('src/a.ts', [before], new Map([[B, 'p1']]), [landed])[0]).toMatchObject({ match: 'none', landing: null });
    const slack = entry({ line: 1, hash: B, text: 'const a = 1;', committed: T0 - LANDING_SLACK_S });
    expect(matchBlame('src/a.ts', [slack], new Map([[B, 'p1']]), [landed])[0]).toMatchObject({ match: 'patch-id' });
  });

  it('takes the newest landing when several have the same patch', () => {
    const again = record({ landingId: 'L3', patchId: 'p1', landedAt: iso(T0 + 100), hunks, origins: [origin(4), origin(5)] });
    const r = matchBlame('src/a.ts', [entry({ line: 1, hash: B, text: 'const a = 1;', committed: T0 + 3600 })], new Map([[B, 'p1']]), [landed, again]);
    expect(r[0]).toMatchObject({ match: 'patch-id', landing: 1, origin: 0 });
  });

  it('gives no turn when the same text landed from two turns and the line number cannot be trusted', () => {
    const two = record({ landingId: 'L4', patchId: 'p4', hunks: [{ path: 'src/a.ts', start: 1, lines: ['dup()', 'dup()'], origins: [0, 1] }], origins: [origin(0), origin(1)] });
    const r = matchBlame('src/a.ts', [entry({ line: 1, origLine: 1, hash: B, text: 'dup()' })], new Map([[B, 'p4']]), [two]);
    expect(r[0]).toMatchObject({ match: 'patch-id', landing: 0, origin: null });
  });

  it('gives no turn for a line of the landing commit that was not traced or not kept', () => {
    const untraced = record({ landingId: 'L5', commit: A, commits: [A], hunks: [{ path: 'src/a.ts', start: 1, lines: ['a()'], origins: [-1] }], origins: [] });
    const r = matchBlame('src/a.ts', [entry({ line: 1, hash: A, text: 'a()' }), entry({ line: 2, hash: A, text: 'not kept()' })], new Map(), [untraced]);
    expect(r.map((m) => [m.match, m.origin])).toEqual([
      ['commit', null],
      ['commit', null],
    ]);
  });

  it('falls back to exact line content within a commit, also for lines not committed yet', () => {
    const apply = record({ landingId: 'L6', hunks, origins: [origin(0), origin(1)] });
    const lines = [entry({ line: 1, hash: C, text: 'const a = 1;' }), entry({ line: 2, hash: C, text: 'const z = 9;' }), entry({ line: 3, hash: C, text: '}' })];
    expect(matchBlame('src/a.ts', lines, new Map([[C, 'other']]), [apply]).map((m) => [m.match, m.landing, m.origin])).toEqual([
      ['line-content', 0, 0],
      ['none', null, null],
      ['line-content', 0, 1],
    ]);
    const open = [entry({ line: 1, hash: ZERO, text: 'const b = 2;', committed: 0 })];
    expect(matchBlame('src/a.ts', open, new Map(), [apply])[0]).toMatchObject({ match: 'line-content', landing: 0, origin: 1 });
  });

  it('never ties a trivial line on its own', () => {
    const apply = record({ landingId: 'L7', hunks, origins: [origin(0), origin(1)] });
    expect(matchBlame('src/a.ts', [entry({ line: 1, hash: C, text: '}' })], new Map(), [apply])[0]).toMatchObject({ match: 'none', landing: null });
  });

  it('names no landing when two landings added the same text, unless the commit settles it', () => {
    const one = record({ landingId: 'L8', hunks: [{ path: 'src/a.ts', start: 1, lines: ['shared()', 'only one()'], origins: [0, 0] }], origins: [origin(0)] });
    const two = record({ landingId: 'L9', hunks: [{ path: 'src/a.ts', start: 1, lines: ['shared()'], origins: [0] }], origins: [origin(3)] });
    const alone = matchBlame('src/a.ts', [entry({ line: 1, hash: C, text: 'shared()' })], new Map(), [one, two]);
    expect(alone[0]).toMatchObject({ match: 'several', landing: null, origin: null });
    const settled = matchBlame('src/a.ts', [entry({ line: 1, hash: C, text: 'shared()' }), entry({ line: 2, hash: C, text: 'only one()' })], new Map(), [one, two]);
    expect(settled.map((m) => [m.match, m.landing])).toEqual([
      ['line-content', 0],
      ['line-content', 0],
    ]);
  });

  it('looks in the path the commit had, for a file renamed since', () => {
    const apply = record({ landingId: 'L10', hunks: [{ path: 'src/old.ts', start: 1, lines: ['renamed()'], origins: [0] }], origins: [origin(2)] });
    const r = matchBlame('src/new.ts', [entry({ line: 1, hash: C, text: 'renamed()', filename: 'src/old.ts' })], new Map(), [apply]);
    expect(r[0]).toMatchObject({ match: 'line-content', landing: 0, origin: 0 });
  });

  it('says "none" for commits that are not from a session, and for other files', () => {
    const r = matchBlame('src/other.ts', [entry({ line: 1, hash: C, text: 'const a = 1;', filename: 'src/other.ts' })], new Map([[C, 'x']]), [landed]);
    expect(r[0]).toMatchObject({ match: 'none', landing: null, origin: null });
    expect(matchBlame('src/a.ts', [], new Map(), [landed])).toEqual([]);
    expect(matchBlame('src/a.ts', [entry({ line: 1, hash: C, text: 'const a = 1;' })], new Map(), [])[0]).toMatchObject({ match: 'none' });
  });
});
