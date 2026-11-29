import type { NewSessionEvent, SessionEvent } from '@ade/contracts';
import { beforeEach, describe, expect, it } from 'vitest';
import { agoText, catchUpDigest, catchUpRank, digestLines, isNews, newsCountText, shownLines, sinceText } from '../src/catch-up.ts';

type DistributiveNew = NewSessionEvent extends infer T ? (T extends unknown ? Omit<T, 'sessionId'> : never) : never;
let seq = 0;
const ev = (e: DistributiveNew): SessionEvent => ({ ...e, sessionId: 's1', seq: seq++, ts: `2026-11-25T10:00:${String(seq % 60).padStart(2, '0')}.000Z` }) as SessionEvent;
beforeEach(() => {
  seq = 0;
});

const started = (turnId: string, index: number) => ev({ type: 'turn.started', turnId, index });
const ended = (turnId: string, stopReason = 'end_turn') => ev({ type: 'turn.ended', turnId, stopReason, usage: null });
const said = (text: string) => ev({ type: 'agent.message', messageId: `m${seq}`, text });
const turn = (turnId: string, index: number, stopReason = 'end_turn', ...middle: ((() => SessionEvent) | SessionEvent)[]) => [
  started(turnId, index),
  ...middle.map((m) => (typeof m === 'function' ? m() : m)),
  ended(turnId, stopReason),
];
const command = (id: string, cmd: string, exitCode: number | null) => [
  ev({ type: 'command.started', terminalId: id, command: cmd, cwd: '/w' }),
  ev({ type: 'command.exited', terminalId: id, exitCode, signal: null, output: '', truncated: false, killed: false }),
];
const request = (requestId: string, detail: string, decidedBy: string) => [
  ev({ type: 'permission.requested', requestId, toolCallId: `t-${requestId}`, title: `Run ${detail}`, kind: 'execute', detail, options: [] }),
  ev({ type: 'permission.decided', requestId, decision: { outcome: 'selected', optionId: 'allow-once' }, decidedBy, note: null }),
];
const receipt = (turnId: string, turnIndex: number, open: boolean) =>
  ev({
    type: 'receipt.issued',
    turnId,
    turnIndex,
    facts: { filesChanged: 1, additions: 1, deletions: 0, editsReported: 1, commands: 0, commandsFailed: 0 },
    claims: [{ category: 'tests', quote: 'Tests pass.', status: open ? 'unseen' : 'supported', evidence: open ? null : 'npm test (exit 0)' }],
    findings: [],
    passed: open ? [] : ['tests'],
  });

describe('PL-07 what counts as news', () => {
  it('streaming text, reads and successful commands alone are not news', () => {
    const events = [
      said('Working on it.'),
      ev({ type: 'tool.call', toolCallId: 'r', title: 'Read a.ts', kind: 'read', status: 'completed', content: [], locations: ['a.ts'] }),
      ...command('t1', 'npm test', 0),
      ev({ type: 'notice', level: 'info', text: 'Shared MCP servers: x.' }),
    ];
    expect(events.some(isNews)).toBe(false);
    expect(catchUpDigest(events, -1).news).toBe(0);
  });

  it('recognises each kind of news', () => {
    expect(isNews(ended('t'))).toBe(true);
    expect(isNews(ev({ type: 'session.state_changed', from: 'working', to: 'interrupted', reason: null }))).toBe(true);
    expect(isNews(ev({ type: 'session.state_changed', from: 'working', to: 'ready', reason: null }))).toBe(false);
    expect(isNews(command('x', 'pnpm lint', 2)[1]!)).toBe(true);
    expect(isNews(command('y', 'pnpm lint', null)[1]!)).toBe(false);
    expect(isNews(request('a', 'npm test', 'rule:r1')[1]!)).toBe(true);
    expect(isNews(request('b', 'npm test', 'user')[1]!)).toBe(false);
    expect(isNews(request('c', 'npm test', 'profile:autonomous')[1]!)).toBe(false);
    expect(isNews(receipt('t', 0, true))).toBe(true);
    expect(isNews(receipt('t', 0, false))).toBe(false);
    expect(isNews(ev({ type: 'loop.detected', turnId: 't', pattern: 'repeated-action', subject: 'Read a.ts', count: 4, level: 'warning', detail: null }))).toBe(true);
    expect(isNews(ev({ type: 'notice', level: 'warning', text: 'w' }))).toBe(true);
    expect(isNews(ev({ type: 'notice', level: 'error', text: 'e' }))).toBe(true);
  });

  it('reads only what comes after the reading position', () => {
    const events = [...turn('a', 0), ...turn('b', 1)];
    const seen = events[1]!.seq; // the end of the first turn
    const d = catchUpDigest(events, seen);
    expect(d.news).toBe(1);
    expect(digestLines(d)).toEqual(['Turn 2 finished.']);
    expect(d.fromSeq).toBe(events[3]!.seq);
    expect(catchUpDigest(events, events.at(-1)!.seq).news).toBe(0);
  });
});

describe('PL-07 digest lines', () => {
  it('lists requests a rule answered, grouped by command with counts, and leaves out the user\'s own', () => {
    const events = turn('a', 0, 'end_turn', ...request('1', 'npm test', 'rule:r1'), ...request('2', 'git status', 'rule:r2'), ...request('3', 'npm test', 'rule:r1'), ...request('4', 'rm -rf x', 'user'));
    const d = catchUpDigest(events, -1);
    expect(d.ruleAnswers).toEqual([
      { subject: 'npm test', count: 2 },
      { subject: 'git status', count: 1 },
    ]);
    expect(digestLines(d)).toContain('A workspace rule answered 3 requests: npm test (2) and git status (1)');
    expect(digestLines(d).join('\n')).not.toContain('rm -rf');
  });

  it('says one request in the singular', () => {
    const d = catchUpDigest(turn('a', 0, 'end_turn', ...request('1', 'npm test', 'rule:r1')), -1);
    expect(digestLines(d)).toContain('A workspace rule answered 1 request: npm test (1)');
  });

  it('lists failed commands with their exit codes and leaves out successful ones', () => {
    const events = turn('a', 0, 'end_turn', ...command('1', 'pnpm test', 1), ...command('2', 'pnpm build', 0), ...command('3', 'pnpm lint', 2));
    expect(digestLines(catchUpDigest(events, -1))).toContain('2 commands failed: pnpm test (exit 1) and pnpm lint (exit 2)');
    const many = turn('b', 1, 'end_turn', ...['a', 'b', 'c', 'd', 'e'].flatMap((x) => command(x, `cmd ${x}`, 1)));
    expect(digestLines(catchUpDigest(many, -1))).toContain('5 commands failed: cmd a (exit 1), cmd b (exit 1), cmd c (exit 1) and 2 more');
  });

  it('lists open receipt items and nothing for a receipt without them', () => {
    const open = catchUpDigest([...turn('a', 0), receipt('a', 0, true)], -1);
    expect(open.receiptItems).toHaveLength(1);
    expect(digestLines(open)[0]).toBe('Turn 1: Says the tests pass. ADE saw no test command in this turn.');
    const clean = catchUpDigest([...turn('a', 0), receipt('a', 0, false)], -1);
    expect(clean.receiptItems).toEqual([]);
    expect(digestLines(clean)).toEqual(['Turn 1 finished.']);
  });

  it('leaves out an open receipt from before the position', () => {
    const events = [...turn('a', 0), receipt('a', 0, true), ...turn('b', 1)];
    const d = catchUpDigest(events, events[3]!.seq);
    expect(d.receiptItems).toEqual([]);
    expect(digestLines(d)).toEqual(['Turn 2 finished.']);
  });

  it('names stopped, failed, interrupted and other endings', () => {
    const events = [
      ...turn('a', 0, 'error'),
      ...turn('b', 1, 'cancelled'),
      ...turn('c', 2, 'max_tokens'),
      ev({ type: 'session.state_changed', from: 'working', to: 'interrupted', reason: null }),
    ];
    expect(digestLines(catchUpDigest(events, -1))).toEqual([
      'The session was interrupted.',
      'Turn 1 ended: the agent stopped with an error.',
      'Turn 2 was stopped before it finished.',
      'Turn 3 ended: max tokens.',
    ]);
  });

  it('joins finished turns and counts changed files', () => {
    const edits = (p: string) => ev({ type: 'tool.call', toolCallId: p, title: `Edit ${p}`, kind: 'edit', status: 'in_progress', content: [], locations: [p] });
    const events = [
      ...turn('a', 1, 'end_turn', edits('src/a.ts'), edits('/w/src/b.ts')),
      ...turn('b', 2, 'end_turn', edits('src/a.ts'), ev({ type: 'tool.update', toolCallId: 'x', title: null, status: 'completed', content: [{ type: 'diff', path: 'C:\\w\\src\\c.ts', oldText: null, newText: '' }] })),
      ...turn('c', 4),
    ];
    const d = catchUpDigest(events, -1, ['/w', 'C:\\w']);
    expect(d.files).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts']);
    expect(digestLines(d)).toEqual(['Turns 2, 3 and 5 finished.', '3 files changed: src/a.ts, src/b.ts and src/c.ts']);
    expect(digestLines(catchUpDigest(events.slice(0, 8), -1, ['/w']))).toEqual(['Turns 2 and 3 finished.', '2 files changed: src/a.ts and src/b.ts']);
  });

  it('cuts the agent\'s last message to two sentences', () => {
    const d = catchUpDigest(turn('a', 0, 'end_turn', said('First message.'), said('I could not get it to pass. The remaining failure is in db.ts. I will stop here.')), -1);
    expect(d.agentSaid).toBe('I could not get it to pass. The remaining failure is in db.ts.');
    expect(catchUpDigest(turn('b', 0, 'end_turn', said('x'.repeat(900))), -1).agentSaid).toHaveLength(400);
  });

  it('shows six lines at most and counts the rest', () => {
    const events = turn('a', 0, 'end_turn', ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ev({ type: 'notice', level: 'warning', text: `Warning number ${n}` })));
    const { lines, more } = shownLines(catchUpDigest(events, -1));
    expect(lines).toHaveLength(6);
    expect(lines[0]).toBe('Warning: Warning number 1');
    expect(more).toBe(3);
  });
});

describe('PL-07 rank', () => {
  const loop = () => ev({ type: 'loop.detected', turnId: 'a', pattern: 'failing-command', subject: 'npm test', count: 5, level: 'warning', detail: null });
  it('puts failures first, then receipts and loops, then rule answers, then clean finishes', () => {
    const failed = catchUpRank(catchUpDigest(turn('a', 0, 'error'), -1));
    const interrupted = catchUpRank(catchUpDigest([ev({ type: 'session.state_changed', from: 'working', to: 'interrupted', reason: null })], -1));
    const withReceipt = catchUpRank(catchUpDigest([...turn('a', 0), receipt('a', 0, true)], -1));
    const looping = catchUpRank(catchUpDigest(turn('a', 0, 'end_turn', loop), -1));
    const ruled = catchUpRank(catchUpDigest(turn('a', 0, 'end_turn', ...request('1', 'npm test', 'rule:r')), -1));
    const clean = catchUpRank(catchUpDigest(turn('a', 0, 'end_turn', ...command('1', 'npm test', 1)), -1));
    expect([failed, interrupted, withReceipt, looping, ruled, clean]).toEqual([0, 0, 1, 1, 2, 3]);
  });
});

describe('PL-07 times', () => {
  const now = new Date(2026, 10, 29, 16, 12);
  it('says when the user last looked', () => {
    expect(sinceText(new Date(2026, 10, 29, 14, 2).toISOString(), now)).toBe('since 14:02 (2 h 10 min ago)');
    expect(sinceText(new Date(2026, 10, 29, 16, 11, 40).toISOString(), now)).toBe('since 16:11 (just now)');
    expect(sinceText(new Date(2026, 10, 28, 18, 40).toISOString(), now)).toBe('since yesterday 18:40');
    expect(sinceText(new Date(2026, 10, 27, 8, 5).toISOString(), now)).toBe('since 27 Nov 08:05');
    expect(sinceText(new Date(2025, 0, 3, 8, 5).toISOString(), now)).toBe('since 3 Jan 2025 08:05');
    expect(sinceText(null, now)).toBe('Not opened since it started');
  });

  it('writes durations and counts in words', () => {
    expect(agoText(5 * 60_000)).toBe('5 min ago');
    expect(agoText(120 * 60_000)).toBe('2 h ago');
    expect(newsCountText(1)).toBe('1 session has news');
    expect(newsCountText(3)).toBe('3 sessions have news');
  });
});
