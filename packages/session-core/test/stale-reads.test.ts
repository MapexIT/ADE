import type { DistributiveOmit, NewSessionEvent, SessionEvent, StaleRead } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import { applyEvent, emptyView, projectSession } from '../src/projection.ts';
import {
  attachmentPath,
  bothChangedText,
  countsText,
  foundFold,
  newlyFound,
  readSet,
  readsSupported,
  readWhen,
  seenFold,
  sourceDetail,
  staleCardTitle,
  staleChipLabel,
  staleChipText,
  staleLandLines,
  staleReads,
  staleReviewLine,
  stripLine,
  tellAgentPrompt,
  STALE_WORDS,
  type CheckoutChange,
  type LiveChange,
} from '../src/stale-reads.ts';

let seq = 0;
const ev = (e: DistributiveOmit<NewSessionEvent, 'sessionId'>): SessionEvent => ({ ...e, sessionId: 's', seq: seq++, ts: new Date(1_700_000_000_000 + seq * 1000).toISOString() }) as SessionEvent;
const started = (index: number) => ev({ type: 'turn.started', turnId: `t${index}`, index });
const ended = (index: number) => ev({ type: 'turn.ended', turnId: `t${index}`, stopReason: 'end_turn', usage: null });
const call = (id: string, kind: 'read' | 'search' | 'edit' | 'execute', locations: string[]) =>
  ev({ type: 'tool.call', toolCallId: id, title: id, kind, status: 'completed', content: [], locations });
const update = (id: string, locations?: string[]) =>
  ev({ type: 'tool.update', toolCallId: id, title: null, status: 'completed', content: null, ...(locations ? { locations } : {}) });

const WT = '/home/dev/.ade/worktrees/s1';
const WIN = 'C:\\Users\\dev\\ADE\\worktrees\\s1';

describe('stripLine', () => {
  it('drops a line and column but keeps a drive letter', () => {
    expect(stripLine('src/a.ts:12')).toBe('src/a.ts');
    expect(stripLine('src/a.ts:12:4')).toBe('src/a.ts');
    expect(stripLine('C:\\repo\\a.ts:3')).toBe('C:\\repo\\a.ts');
    expect(stripLine('C:\\repo\\a.ts')).toBe('C:\\repo\\a.ts');
    expect(stripLine('src/a.ts')).toBe('src/a.ts');
  });
});

describe('attachmentPath', () => {
  it('reads the composer form and absolute file URIs', () => {
    expect(attachmentPath('file:///src/a.ts', [WT])).toBe('src/a.ts');
    expect(attachmentPath(`file://${WT}/src/b.ts`, [WT])).toBe('src/b.ts');
    expect(attachmentPath('file:///C:/Users/dev/ADE/worktrees/s1/src/c.ts', [WIN])).toBe('src/c.ts');
    expect(attachmentPath('file:///D:/elsewhere/c.ts', [WIN])).toBeNull();
    expect(attachmentPath('ade://Run%3A%20pnpm%20test', [WT])).toBeNull();
  });
});

describe('readSet', () => {
  it('collects read and search locations and attachments, with the turn and count', () => {
    seq = 0;
    const events = [
      started(0),
      call('r1', 'read', [`${WT}/src/a.ts:10`]),
      call('s1', 'search', ['src/b.ts']),
      call('e1', 'edit', ['src/c.ts']),
      call('x1', 'execute', ['src/d.ts']),
      ended(0),
      ev({ type: 'user.message', queued: false, content: [{ type: 'text', text: 'look' }, { type: 'resource', uri: 'file:///src/e.ts', name: 'src/e.ts', text: 'x', mimeType: null }] }),
      started(1),
      call('r2', 'read', ['./src/a.ts']),
      ended(1),
    ];
    const set = readSet(events, [WT]);
    expect(set.entries.map((e) => [e.path, e.turn, e.count])).toEqual([
      ['src/a.ts', 1, 2],
      ['src/e.ts', 0, 1],
      ['src/b.ts', 0, 1],
    ]);
    expect(set.reported).toBe(true);
    expect(set.toolTurns).toBe(2);
  });

  it('takes locations from an update and does not count a repeat as a second read', () => {
    seq = 0;
    const set = readSet([started(0), call('r1', 'read', []), update('r1', [`${WT}/a.ts:1`]), update('r1', [`${WT}/a.ts:1`]), update('r1'), ended(0)], [WT]);
    expect(set.entries).toMatchObject([{ path: 'a.ts', count: 1 }]);
  });

  it('handles Windows absolute paths and drops paths outside the worktree', () => {
    seq = 0;
    const set = readSet([started(0), call('r1', 'read', [`${WIN}\\src\\w.ts:4`, 'c:\\users\\dev\\ade\\worktrees\\s1\\lower.ts', 'D:\\other\\x.ts', '../up.ts', '/etc/hosts']), ended(0)], [WIN]);
    expect(set.entries.map((e) => e.path).sort()).toEqual(['lower.ts', 'src/w.ts']);
  });

  it('drops what keep refuses (directories, untracked files) and maps to the tracked spelling', () => {
    seq = 0;
    const tracked = new Map([['src/a.ts', 'src/a.ts'], ['readme.md', 'README.md']]);
    const set = readSet([started(0), call('r1', 'search', ['src', 'src/a.ts', 'readme.md', 'new.ts']), ended(0)], [WT], (p) => tracked.get(p.toLowerCase()) ?? null);
    expect(set.entries.map((e) => e.path).sort()).toEqual(['README.md', 'src/a.ts']);
  });

  it('keeps the 2 000 most recently read paths', () => {
    seq = 0;
    const many = Array.from({ length: 2005 }, (_, i) => call(`r${i}`, 'read', [`f${i}.ts`]));
    const set = readSet([started(0), ...many, ended(0)], [WT]);
    expect(set.entries).toHaveLength(2000);
    expect(set.entries[0]!.path).toBe('f2004.ts');
    expect(set.entries.some((e) => e.path === 'f4.ts')).toBe(false);
  });

  it('says reads are not reported only after a turn with tool calls and no read location', () => {
    seq = 0;
    expect(readsSupported(readSet([], [WT]))).toBe(true);
    expect(readsSupported(readSet([started(0), ended(0)], [WT]))).toBe(true);
    const blind = readSet([started(0), call('r1', 'read', []), ended(0)], [WT]);
    expect(readsSupported(blind)).toBe(false);
    expect(readsSupported(readSet([started(0), call('r1', 'read', ['/outside/x.ts']), ended(0)], [WT]))).toBe(true);
  });
});

const reads = [
  { path: 'a.ts', turn: 0, count: 1, order: 1 },
  { path: 'b.ts', turn: 2, count: 3, order: 2 },
  { path: 'c.ts', turn: 1, count: 1, order: 3 },
  { path: 'd.ts', turn: 1, count: 1, order: 4 },
];
const change = (path: string, committed = true, blob: string | null = `blob-${path}`): CheckoutChange => ({ path, added: 2, removed: 1, binary: false, blob, committed });
const live = (path: string): LiveChange => ({ path, sessionId: 'c', title: 'Session C', added: 5, removed: 0, binary: false, blob: `live-${path}` });

describe('staleReads', () => {
  it('lists the three sources in order, with the landed label winning for uncommitted changes', () => {
    const out = staleReads({
      reads,
      own: [],
      checkout: [change('a.ts'), change('b.ts', false), change('zzz.ts')],
      landed: new Map([
        ['b.ts', { sessionId: 'b', title: 'Fix login', at: '2026-12-01T14:02:00Z' }],
        ['a.ts', { sessionId: 'b', title: 'Fix login', at: '2026-12-01T14:02:00Z' }],
      ]),
      live: [live('c.ts'), live('a.ts')],
      seen: new Map(),
    });
    expect(out.entries.map((e) => [e.path, e.source, e.otherTitle])).toEqual([
      ['b.ts', 'landed', 'Fix login'],
      ['a.ts', 'checkout', null],
      ['c.ts', 'live', 'Session C'],
    ]);
    expect(out.entries[0]).toMatchObject({ readTurn: 2, readCount: 3, committed: false, upstreamBlob: 'blob-b.ts' });
    expect(out.bothChanged).toBe(0);
  });

  it('removes files the session changed itself and counts them', () => {
    const out = staleReads({ reads, own: ['a.ts', 'c.ts', 'x.ts'], checkout: [change('a.ts')], landed: new Map(), live: [live('c.ts'), live('d.ts')], seen: new Map() });
    expect(out.entries.map((e) => e.path)).toEqual(['d.ts']);
    expect(out.bothChanged).toBe(2);
    expect(bothChangedText(1)).toBe('1 more file you both changed: see Rebase');
    expect(bothChangedText(2)).toBe('2 more files you both changed: see Rebase');
  });

  it('ignores case on Windows only', () => {
    const args = { reads, own: [], checkout: [change('A.TS')], landed: new Map(), live: [], seen: new Map() };
    expect(staleReads(args).entries).toHaveLength(0);
    expect(staleReads({ ...args, caseInsensitive: true }).entries.map((e) => e.path)).toEqual(['a.ts']);
  });

  it('marks a seen version and counts it again when the upstream blob changes', () => {
    seq = 0;
    const seen = seenFold([ev({ type: 'stale.seen', entries: [{ path: 'a.ts', upstreamBlob: 'v1' }, { path: 'd.ts', upstreamBlob: null }] })]);
    const out = staleReads({ reads, own: [], checkout: [change('a.ts', true, 'v1'), change('d.ts', true, null)], landed: new Map(), live: [], seen });
    expect(out.entries.map((e) => e.seen)).toEqual([true, true]);
    const again = staleReads({ reads, own: [], checkout: [change('a.ts', true, 'v2')], landed: new Map(), live: [], seen });
    expect(again.entries[0]!.seen).toBe(false);
  });

  it('records each version once', () => {
    seq = 0;
    const entries = staleReads({ reads, own: [], checkout: [change('a.ts', true, 'v1'), change('b.ts')], landed: new Map(), live: [], seen: new Map() }).entries;
    const found = foundFold([ev({ type: 'stale.found', turnId: 't0', entries: [{ path: 'a.ts', source: 'checkout', upstreamBlob: 'v1', otherSessionId: null }] })]);
    expect(newlyFound(entries, found).map((f) => f.path)).toEqual(['b.ts']);
    expect(newlyFound(entries, new Set()).map((f) => f.path)).toEqual(['a.ts', 'b.ts']);
  });
});

const entry = (over: Partial<StaleRead>): StaleRead => ({
  path: 'src/api/client.ts',
  source: 'checkout',
  readTurn: 2,
  readCount: 1,
  upstreamBlob: 'abc',
  committed: true,
  otherSessionId: null,
  otherTitle: null,
  otherAt: null,
  added: 12,
  removed: 4,
  binary: false,
  seen: false,
  ...over,
});

describe('words', () => {
  it('says the chip, card, rows and review line in plain words', () => {
    expect(staleChipText(2)).toBe('Stale reads: 2');
    expect(staleChipLabel(1)).toBe('1 file this agent read has changed elsewhere. Show stale reads');
    expect(staleCardTitle(1)).toBe('A file this agent read has changed elsewhere');
    expect(staleCardTitle(3)).toBe('Files this agent read have changed elsewhere');
    expect(readWhen(entry({}))).toBe('read in turn 3');
    expect(readWhen(entry({ readCount: 2 }))).toBe('read in turn 3, 2 times');
    expect(countsText(entry({}))).toBe('+12 −4 in your checkout');
    expect(countsText(entry({ source: 'live', otherTitle: 'Fix login' }))).toBe('+12 −4 in Fix login');
    expect(countsText(entry({ upstreamBlob: null }))).toBe('deleted in your checkout');
    expect(sourceDetail(entry({ source: 'landed', otherTitle: 'Fix login', otherAt: 'x' }), () => '14:02')).toBe('landed from Fix login, 14:02');
    expect(sourceDetail(entry({ committed: false }))).toBe('in your checkout, not committed');
    expect(staleReviewLine(2)).toBe('2 files this agent read have changed since. See stale reads');
    expect(staleReviewLine(1)).toBe('1 file this agent read has changed since. See stale reads');
    expect(STALE_WORDS.notReported).toBe('Reads not reported');
    expect(staleLandLines([entry({}), entry({ path: 'b.ts', seen: true })])).toEqual(['src/api/client.ts: Changed in your checkout']);
  });

  it('drafts the message with the differences, capped', () => {
    const one = tellAgentPrompt([entry({})], new Map([['src/api/client.ts', '@@ -1 +1 @@\n-old\n+new\n']]));
    expect(one).toContain('- src/api/client.ts (read in turn 3): Changed in your checkout');
    expect(one).toContain('```diff\n@@ -1 +1 @@\n-old\n+new\n```');
    expect(one.endsWith('Check whether your work still holds and say what you changed.')).toBe(true);
    const big = 'x'.repeat(30_000);
    const files = ['a', 'b', 'c', 'd'].map((p) => entry({ path: p }));
    const capped = tellAgentPrompt(files, new Map(files.map((f) => [f.path, big])));
    expect(capped).toContain('And 3 more files, differences left out.');
    expect(capped.length).toBeLessThan(41_000);
  });
});

describe('projection', () => {
  it('makes one card per turn, joins later finds and marks seen versions', () => {
    seq = 0;
    const found = (turnId: string | null, path: string, blob: string) => ev({ type: 'stale.found', turnId, entries: [{ path, source: 'checkout', upstreamBlob: blob, otherSessionId: null }] });
    const view = projectSession([started(0), found('t0', 'a.ts', 'v1'), found('t0', 'b.ts', 'v1'), found('t0', 'a.ts', 'v1'), ended(0), started(1), found('t1', 'a.ts', 'v2')]);
    const cards = view.items.filter((i) => i.kind === 'stale');
    expect(cards).toHaveLength(2);
    expect(cards[0]).toMatchObject({ turnId: 't0', entries: [{ path: 'a.ts', seen: false }, { path: 'b.ts', seen: false }] });
    const after = applyEvent(view, ev({ type: 'stale.seen', entries: [{ path: 'a.ts', upstreamBlob: 'v1' }] }));
    const marked = after.items.filter((i) => i.kind === 'stale');
    expect(marked[0]).toMatchObject({ entries: [{ path: 'a.ts', seen: true }, { path: 'b.ts', seen: false }] });
    expect(marked[1]).toMatchObject({ entries: [{ path: 'a.ts', seen: false }] });
  });

  it('keeps the locations an update sends', () => {
    seq = 0;
    const view = [call('r1', 'read', []), update('r1', ['a.ts:3'])].reduce(applyEvent, emptyView());
    expect(view.items[0]).toMatchObject({ kind: 'tool-call', locations: ['a.ts:3'] });
  });
});
