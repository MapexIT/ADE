import { StreamEntry, type NewSessionEvent, type SessionEvent } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import { projectSession } from '../src/projection.ts';
import { collapse, compareEntries, defaultStreamFilter, emptyStreamFold, matches, streamFrom, streamStep, type StreamFilter } from '../src/stream.ts';

const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const seqs: Record<string, number> = {};
type Input = NewSessionEvent extends infer E ? (E extends unknown ? Omit<E, 'sessionId'> : never) : never;
const ev = (secs: number, e: Input, sessionId = 's1'): SessionEvent =>
  ({ ...e, sessionId, seq: (seqs[sessionId] = (seqs[sessionId] ?? -1) + 1), ts: new Date(T0 + secs * 1000).toISOString() }) as SessionEvent;

const texts = (events: SessionEvent[]) => streamFrom(events).map((e) => e.text);
const one = (events: SessionEvent[]) => {
  const out = streamFrom(events);
  expect(out).toHaveLength(1);
  return out[0]!;
};

const opts = [
  { optionId: 'a', name: 'Allow once', kind: 'allow_once' as const },
  { optionId: 'r', name: 'Reject', kind: 'reject_once' as const },
];
const tool = (secs: number, id: string, kind: SessionEvent & { type: 'tool.call' } extends infer T ? (T extends { kind: infer K } ? K : never) : never, title: string, status: 'pending' | 'in_progress' | 'completed' | 'failed', locations: string[] = [], extra: object = {}) =>
  ev(secs, { type: 'tool.call', toolCallId: id, title, kind, status, content: [], locations, ...extra });
const done = (secs: number, id: string, status: 'completed' | 'failed' = 'completed', extra: object = {}) =>
  ev(secs, { type: 'tool.update', toolCallId: id, title: null, status, content: null, ...extra });

describe('streamStep: one line per row of the wording table', () => {
  it('user.message, with the origin', () => {
    expect(texts([ev(0, { type: 'user.message', content: [{ type: 'text', text: 'Fix the login redirect' }], queued: false })])).toEqual(['You: Fix the login redirect']);
    expect(texts([ev(0, { type: 'user.message', content: [{ type: 'text', text: 'Stop that' }], queued: false, origin: 'interrupt' })])).toEqual(['You (interrupt): Stop that']);
    expect(texts([ev(0, { type: 'user.message', content: [{ type: 'text', text: 'Go on' }], queued: false, origin: 'quota-resume' })])).toEqual(['Resume after a usage limit: Go on']);
    const long = one([ev(0, { type: 'user.message', content: [{ type: 'text', text: 'x'.repeat(300) }], queued: false })]);
    expect(long.text.length).toBe('You: '.length + 100);
    expect(long.kind).toBe('prompt');
  });

  it('agent.message gives its first sentence, at most 140 characters; sub-agent messages give none', () => {
    const e = one([ev(0, { type: 'agent.message', messageId: 'm1', text: 'Done. More text follows here.' })]);
    expect(e).toMatchObject({ kind: 'message', text: 'Done.', itemKey: 'agent-message:m1' });
    expect(one([ev(0, { type: 'agent.message', messageId: 'm2', text: 'y'.repeat(400) })]).text).toHaveLength(140);
    expect(texts([ev(0, { type: 'agent.message', messageId: 'm3', text: 'Inside.', parentToolCallId: 'p1' })])).toEqual([]);
  });

  it('edits, deletes and moves say so when they complete', () => {
    expect(texts([tool(0, 'e1', 'edit', 'Edit', 'in_progress', ['src/auth/login.ts']), done(1, 'e1')])).toEqual(['Edited login.ts']);
    expect(texts([tool(0, 'd1', 'delete', 'Delete', 'completed', ['old.ts'])])).toEqual(['Deleted old.ts']);
    expect(texts([tool(0, 'm1', 'move', 'Move', 'pending', ['a.ts']), done(1, 'm1')])).toEqual(['Moved a.ts']);
    const edit = streamFrom([tool(0, 'e2', 'edit', 'Edit', 'completed', ['C:\\w\\src\\app.ts'])])[0]!;
    expect(edit).toMatchObject({ kind: 'edit', path: 'C:\\w\\src\\app.ts', itemKey: 'tool:e2' });
  });

  it('an edit reported only in a tool.update (path from the diff) still gives Edited {file}', () => {
    const lines = streamFrom([
      tool(0, 'e1', 'edit', 'Write', 'in_progress'),
      ev(1, { type: 'tool.update', toolCallId: 'e1', title: null, status: 'completed', content: [{ type: 'diff', path: 'notes.txt', oldText: null, newText: 'x' }] }),
    ]);
    expect(lines.map((l) => l.text)).toEqual(['Edited notes.txt']);
    expect(lines[0]!.path).toBe('notes.txt');
  });

  it('reads and searches', () => {
    expect(streamFrom([tool(0, 'r1', 'read', 'Read', 'completed', ['README.md'])])[0]).toMatchObject({ kind: 'read', text: 'Read README.md' });
    expect(streamFrom([tool(0, 's1', 'search', 'grep auth', 'in_progress'), done(1, 's1')])[0]).toMatchObject({ kind: 'search', text: 'Searched: grep auth' });
  });

  it('fetch and other tools give their title', () => {
    expect(texts([tool(0, 'f1', 'fetch', 'Fetch docs.example', 'in_progress'), done(1, 'f1')])).toEqual(['Fetch docs.example']);
    expect(streamFrom([tool(0, 'o1', 'other', 'Custom thing', 'completed')])[0]!.kind).toBe('tool');
  });

  it('a failed tool says Failed: {title}', () => {
    const e = streamFrom([tool(0, 'f1', 'fetch', 'Fetch x', 'in_progress'), done(1, 'f1', 'failed')])[0]!;
    expect(e).toMatchObject({ kind: 'tool-failed', text: 'Failed: Fetch x', failed: true });
  });

  it('a completed call announced by tool.call alone gives one line, not two', () => {
    expect(texts([tool(0, 'r1', 'edit', 'Edit', 'completed', ['a.ts'])])).toEqual(['Edited a.ts']);
    // A later update about the same call adds nothing.
    expect(texts([tool(0, 'r2', 'edit', 'Edit', 'completed', ['a.ts']), done(1, 'r2')])).toEqual(['Edited a.ts']);
  });

  it('sub-agents: the start and end give lines, what happens inside gives none', () => {
    const launch = { description: 'Map the auth module', prompt: 'p', agentType: 'Explore', background: false };
    const lines = streamFrom([
      tool(0, 'a1', 'think', 'Task', 'pending'),
      ev(1, { type: 'tool.update', toolCallId: 'a1', title: 'Map the auth module', status: 'in_progress', content: null, subagent: launch }),
      tool(2, 'in1', 'read', 'Read', 'completed', ['x.ts'], { parentToolCallId: 'a1' }),
      ev(3, { type: 'agent.message', messageId: 'sm', text: 'Found it.', parentToolCallId: 'a1' }),
      done(4, 'a1'),
    ]);
    expect(lines.map((l) => l.text)).toEqual(['Started a sub-agent: Explore · Map the auth module', 'Sub-agent finished: Explore · Map the auth module']);
    expect(lines.every((l) => l.kind === 'subagent')).toBe(true);
    const failed = streamFrom([tool(0, 'a2', 'think', 'Task', 'in_progress', [], { subagent: launch }), done(1, 'a2', 'failed')]);
    expect(failed.map((l) => l.text)).toEqual(['Started a sub-agent: Explore · Map the auth module', 'Sub-agent failed: Explore · Map the auth module']);
    expect(failed[1]!.failed).toBe(true);
  });

  it('command.started and command.exited; non-zero and stopped are failures', () => {
    const ok = streamFrom([
      ev(0, { type: 'command.started', terminalId: 't1', command: 'pnpm test', cwd: '.' }),
      ev(1, { type: 'command.exited', terminalId: 't1', exitCode: 0, signal: null, output: '', truncated: false, killed: false }),
    ]);
    expect(ok.map((l) => [l.kind, l.text, l.failed, l.itemKey])).toEqual([
      ['command', 'Started pnpm test', false, 'cmd:t1'],
      ['command-ended', 'pnpm test exited 0', false, 'cmd:t1'],
    ]);
    const bad = streamFrom([
      ev(0, { type: 'command.started', terminalId: 't2', command: 'pnpm lint', cwd: '.' }),
      ev(1, { type: 'command.exited', terminalId: 't2', exitCode: 1, signal: null, output: '', truncated: false, killed: false }),
    ]);
    expect(bad[1]).toMatchObject({ text: 'pnpm lint exited 1', failed: true });
    const stopped = streamFrom([
      ev(0, { type: 'command.started', terminalId: 't3', command: 'sleep 9', cwd: '.' }),
      ev(1, { type: 'command.exited', terminalId: 't3', exitCode: null, signal: 'SIGTERM', output: '', truncated: false, killed: true }),
    ]);
    expect(stopped[1]).toMatchObject({ text: 'sleep 9 was stopped', failed: true });
  });

  it('a command an execute call runs joins that call: one start, and the exit line ends it', () => {
    const lines = streamFrom([
      tool(0, 'x1', 'execute', 'Run node -e 1', 'in_progress'),
      ev(1, { type: 'command.started', terminalId: 't1', command: 'node', cwd: '.' }),
      ev(1, { type: 'tool.update', toolCallId: 'x1', title: null, status: null, content: [{ type: 'terminal', terminalId: 't1' }] }),
      ev(2, { type: 'command.exited', terminalId: 't1', exitCode: 1, signal: null, output: '', truncated: false, killed: false }),
      done(3, 'x1', 'failed'),
    ]);
    expect(lines.map((l) => l.text)).toEqual(['Started Run node -e 1', 'node exited 1']);
  });

  it('an execute call without a command says when it finished or failed', () => {
    expect(texts([tool(0, 'x1', 'execute', 'pnpm test', 'in_progress'), done(1, 'x1', 'failed')])).toEqual(['Started pnpm test', 'pnpm test failed']);
    const lines = streamFrom([tool(0, 'x2', 'execute', 'ls', 'in_progress'), done(1, 'x2')]);
    expect(lines.map((l) => [l.kind, l.text])).toEqual([
      ['command', 'Started ls'],
      ['command-ended', 'ls finished'],
    ]);
  });

  it('permission.requested needs you; permission.decided says how and by whom', () => {
    const asked = ev(0, { type: 'permission.requested', requestId: 'p1', toolCallId: 'c1', title: 'Run npm test', kind: 'execute', detail: null, options: opts });
    const lines = streamFrom([asked, ev(1, { type: 'permission.decided', requestId: 'p1', decision: { outcome: 'selected', optionId: 'a' }, decidedBy: 'user', note: null })]);
    expect(lines.map((l) => [l.kind, l.text, l.needsYou, l.itemKey])).toEqual([
      ['approval-asked', 'Asks: Run npm test · Needs you', true, 'perm:p1'],
      ['approval-decided', 'Allowed by you: Run npm test', false, 'perm:p1'],
    ]);
    const decide = (decidedBy: string, optionId: string) =>
      streamFrom([
        ev(0, { type: 'permission.requested', requestId: 'p2', toolCallId: 'c1', title: 'Edit', kind: 'edit', detail: null, options: opts }),
        ev(1, { type: 'permission.decided', requestId: 'p2', decision: { outcome: 'selected', optionId }, decidedBy, note: null }),
      ])[1]!.text;
    expect(decide('user', 'r')).toBe('Rejected by you: Edit');
    expect(decide('rule:abc', 'a')).toBe('Allowed by a workspace rule: Edit');
    expect(decide('profile:autonomous', 'a')).toBe('Allowed by the autonomous profile: Edit');
    const cancelled = streamFrom([asked, ev(1, { type: 'permission.decided', requestId: 'p1', decision: { outcome: 'cancelled' }, decidedBy: 'user', note: null })]);
    expect(cancelled[1]!.text).toBe('Closed without an answer: Run npm test');
  });

  it('plan line only when the counts change', () => {
    const entry = (status: 'pending' | 'in_progress' | 'completed', content = 'x') => ({ content, priority: 'medium' as const, status });
    expect(
      texts([
        ev(0, { type: 'plan.updated', entries: [entry('in_progress'), entry('pending')] }),
        ev(1, { type: 'plan.updated', entries: [entry('in_progress', 'renamed'), entry('pending')] }),
        ev(2, { type: 'plan.updated', entries: [entry('completed'), entry('in_progress')] }),
      ]),
    ).toEqual(['Plan: 0 of 2 done', 'Plan: 1 of 2 done']);
  });

  it('turns started and ended, errors are failures', () => {
    const turn = (stopReason: string) =>
      streamFrom([ev(0, { type: 'turn.started', turnId: 'tA', index: 2 }), ev(1, { type: 'turn.ended', turnId: 'tA', stopReason, usage: null })]);
    expect(turn('end_turn').map((l) => l.text)).toEqual(['Turn 3 started', 'Turn 3 finished']);
    expect(turn('cancelled')[1]!.text).toBe('Turn 3 cancelled');
    expect(turn('error')[1]).toMatchObject({ text: 'Turn 3 stopped with an error', failed: true, itemKey: 'turn:tA' });
  });

  it("ADE's own warnings", () => {
    expect(
      streamFrom([ev(0, { type: 'loop.detected', turnId: 't', pattern: 'failing-command', subject: 'pnpm test', count: 3, level: 'warning', detail: null })])[0],
    ).toMatchObject({ kind: 'loop', text: 'May be looping: The same command has failed 3 times: pnpm test · Needs you', needsYou: true });
    // A later finding of the same loop updates the card and adds no line.
    expect(
      texts([
        ev(0, { type: 'loop.detected', turnId: 't', pattern: 'repeated-action', subject: 'Read a', count: 3, level: 'warning', detail: null }),
        ev(1, { type: 'loop.detected', turnId: 't', pattern: 'repeated-action', subject: 'Read a', count: 6, level: 'severe', detail: null }),
      ]),
    ).toHaveLength(1);
    expect(
      texts([ev(0, { type: 'stale.found', turnId: 't', entries: [{ path: 'a.ts', source: 'upstream', upstreamBlob: null, otherSessionId: null }, { path: 'b.ts', source: 'upstream', upstreamBlob: null, otherSessionId: null }] } as never)]),
    ).toEqual(['2 files it read have changed elsewhere']);
    expect(texts([ev(0, { type: 'fence.crossed', turnId: 't', turnIndex: 0, source: 'reported', paths: ['a', 'b'], more: 1 })])).toEqual(['Changed 3 files outside its fence']);
    expect(texts([ev(0, { type: 'context.warned', turnId: null, used: 170, size: 200, percent: 85.2 })])).toEqual(['Context nearly full (85%)']);
    expect(texts([ev(0, { type: 'context.compacted', turnId: null, before: 150, after: 40, size: 200 })])).toEqual(['The agent shortened its memory']);
    expect(
      streamFrom([ev(0, { type: 'quota.reached', turnId: null, agentId: 'claude-code', kind: 'usage-limit', resetAt: null, localAssumed: false, quote: 'limit', confidence: 'error' } as never)])[0],
    ).toMatchObject({ kind: 'quota', text: 'Stopped on a usage limit · Needs you', failed: true, needsYou: true });
  });

  it('session state changes and error notices', () => {
    const state = (to: 'interrupted' | 'landed' | 'discarded' | 'ready') => texts([ev(0, { type: 'session.state_changed', from: 'working', to, reason: null })]);
    expect(state('interrupted')).toEqual(['Session interrupted']);
    expect(state('landed')).toEqual(['Landed']);
    expect(state('discarded')).toEqual(['Discarded']);
    expect(state('ready')).toEqual([]);
    expect(streamFrom([ev(0, { type: 'notice', level: 'error', text: 'The agent stopped unexpectedly' })])[0]).toMatchObject({ kind: 'error', failed: true });
    expect(texts([ev(0, { type: 'notice', level: 'info', text: 'fyi' })])).toEqual([]);
  });

  it('chunks, output and the rest give no line', () => {
    expect(
      texts([
        ev(0, { type: 'agent.message.chunk', messageId: 'm', text: 'Hi' }),
        ev(0, { type: 'agent.thought', messageId: 't', text: 'hmm' }),
        ev(0, { type: 'command.output', terminalId: 't', chunk: 'x' }),
        ev(0, { type: 'mode.changed', modeId: 'plan', available: null }),
        ev(0, { type: 'checkpoint.created', turnId: 't', ref: 'r', at: 'start' }),
      ]),
    ).toEqual([]);
  });
});

describe('item keys match the timeline', () => {
  it('every line with an item key names an item of projectSession', () => {
    const events = [
      ev(0, { type: 'user.message', content: [{ type: 'text', text: 'Go' }], queued: false }, 'k'),
      ev(1, { type: 'turn.started', turnId: 't1', index: 0 }, 'k'),
      ev(2, { type: 'tool.call', toolCallId: 'e1', title: 'Edit', kind: 'edit', status: 'completed', content: [], locations: ['a.ts'] }, 'k'),
      ev(3, { type: 'command.started', terminalId: 'term', command: 'ls', cwd: '.' }, 'k'),
      ev(4, { type: 'command.exited', terminalId: 'term', exitCode: 2, signal: null, output: '', truncated: false, killed: false }, 'k'),
      ev(5, { type: 'permission.requested', requestId: 'p', toolCallId: 'c', title: 'Run', kind: 'execute', detail: null, options: opts }, 'k'),
      ev(6, { type: 'permission.decided', requestId: 'p', decision: { outcome: 'selected', optionId: 'a' }, decidedBy: 'user', note: null }, 'k'),
      ev(7, { type: 'loop.detected', turnId: 't1', pattern: 'repeated-action', subject: 's', count: 3, level: 'warning', detail: null }, 'k'),
      ev(8, { type: 'stale.found', turnId: null, entries: [{ path: 'a.ts', source: 'upstream', upstreamBlob: null, otherSessionId: null }] } as never, 'k'),
      ev(9, { type: 'fence.crossed', turnId: 't1', turnIndex: 0, source: 'git', paths: ['z'], more: 0 }, 'k'),
      ev(10, { type: 'context.warned', turnId: 't1', used: 1, size: 2, percent: 50 }, 'k'),
      ev(11, { type: 'context.compacted', turnId: 't1', before: 1, after: 0, size: 2 }, 'k'),
      ev(12, { type: 'agent.message', messageId: 'm1', text: 'Done.' }, 'k'),
      ev(13, { type: 'notice', level: 'error', text: 'boom' }, 'k'),
      ev(14, { type: 'turn.ended', turnId: 't1', stopReason: 'end_turn', usage: null }, 'k'),
      ev(15, { type: 'quota.reached', turnId: null, agentId: 'claude-code', kind: 'usage-limit', resetAt: null, localAssumed: false, quote: 'q', confidence: 'pattern' } as never, 'k'),
    ];
    const keys = new Set(projectSession(events).items.map((i) => i.key));
    const lines = streamFrom(events);
    expect(lines.filter((l) => l.itemKey).length).toBeGreaterThanOrEqual(14);
    for (const l of lines) if (l.itemKey) expect(keys, `${l.text} -> ${l.itemKey}`).toContain(l.itemKey);
  });
});

describe('entries', () => {
  it('validate against StreamEntry, and long text is cut to the limit', () => {
    const lines = streamFrom([
      ev(0, { type: 'notice', level: 'error', text: 'e'.repeat(5000) }),
      tool(1, 'x', 'other', 't'.repeat(5000), 'completed'),
      ev(2, { type: 'command.started', terminalId: 'q', command: 'c'.repeat(5000), cwd: '.' }),
    ]);
    for (const l of lines) expect(() => StreamEntry.parse(l)).not.toThrow();
  });

  it('streamStep keeps state per session in one fold', () => {
    const fold = emptyStreamFold();
    streamStep(fold, ev(0, { type: 'command.started', terminalId: 't', command: 'a', cwd: '.' }, 'A'));
    streamStep(fold, ev(0, { type: 'command.started', terminalId: 't', command: 'b', cwd: '.' }, 'B'));
    const end = streamStep(fold, ev(1, { type: 'command.exited', terminalId: 't', exitCode: 0, signal: null, output: '', truncated: false, killed: false }, 'A'));
    expect(end[0]!.text).toBe('a exited 0');
  });

  it('compareEntries orders by time, then session, then seq', () => {
    const a = { sessionId: 'b', seq: 1, at: '2026-12-01T10:00:00.000Z' } as StreamEntry;
    const b = { sessionId: 'a', seq: 9, at: '2026-12-01T10:00:00.000Z' } as StreamEntry;
    const c = { sessionId: 'a', seq: 0, at: '2026-12-01T09:59:59.000Z' } as StreamEntry;
    expect([a, b, c].sort(compareEntries)).toEqual([c, b, a]);
  });
});

const entry = (sessionId: string, secs: number, kind: StreamEntry['kind'], text: string, path: string | null = null, extra: Partial<StreamEntry> = {}): StreamEntry => ({
  sessionId,
  seq: secs,
  at: new Date(T0 + secs * 1000).toISOString(),
  kind,
  text,
  path,
  failed: false,
  needsYou: false,
  itemKey: null,
  ...extra,
});

describe('collapse', () => {
  it('groups repeats of one session within 10 s', () => {
    const rows = collapse(['a', 'b', 'c', 'd', 'e', 'f'].map((n, i) => entry('s', i * 2, 'read', `Read ${n}.ts`, `src/${n}.ts`)));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.text).toBe('Read 6 files: a.ts, b.ts, c.ts and 3 more');
    expect(rows[0]!.entries).toHaveLength(6);
    const edits = collapse(['a', 'b', 'c'].map((n, i) => entry('s', i, 'edit', `Edited ${n}.ts`, `${n}.ts`)));
    expect(edits[0]!.text).toBe('Edited 3 files: a.ts, b.ts, c.ts');
    expect(collapse([entry('s', 0, 'edit', 'Edited a.ts', 'a.ts'), entry('s', 1, 'edit', 'Edited a.ts', 'a.ts')])[0]!.text).toBe('Edited a.ts 2 times');
  });

  it('does not group across sessions, kinds, a gap over 10 s, or another line of the same session', () => {
    expect(collapse([entry('s', 0, 'read', 'Read a', 'a'), entry('t', 1, 'read', 'Read b', 'b')])).toHaveLength(2);
    expect(collapse([entry('s', 0, 'read', 'Read a', 'a'), entry('s', 1, 'edit', 'Edited b', 'b')])).toHaveLength(2);
    expect(collapse([entry('s', 0, 'read', 'Read a', 'a'), entry('s', 11, 'read', 'Read b', 'b')])).toHaveLength(2);
    expect(collapse([entry('s', 0, 'read', 'Read a', 'a'), entry('s', 1, 'message', 'Hi.'), entry('s', 2, 'read', 'Read b', 'b')])).toHaveLength(3);
    expect(collapse([entry('s', 0, 'command', 'Started x'), entry('s', 1, 'command', 'Started y')])).toHaveLength(2);
  });

  it("another session's line between does not break a group; the group stays at its first line", () => {
    const rows = collapse([entry('s', 0, 'read', 'Read a', 'a'), entry('t', 1, 'message', 'Hello.'), entry('s', 2, 'read', 'Read b', 'b')]);
    expect(rows.map((r) => r.text)).toEqual(['Read 2 files: a, b', 'Hello.']);
  });
});

describe('matches', () => {
  const f = (patch: Partial<StreamFilter>): StreamFilter => ({ ...defaultStreamFilter(), ...patch });
  const lines = [
    entry('s', 0, 'edit', 'Edited notes.txt', 'docs/notes.txt'),
    entry('s', 1, 'command', 'Started pnpm test'),
    entry('t', 2, 'command-ended', 'pnpm test exited 1', null, { failed: true }),
    entry('t', 3, 'approval-asked', 'Asks: Run npm test · Needs you', null, { needsYou: true }),
    entry('t', 4, 'approval-decided', 'Allowed by you'),
    entry('s', 5, 'prompt', 'You: go'),
    entry('s', 6, 'message', 'Done.'),
    entry('s', 7, 'read', 'Read README.md', 'README.md'),
    entry('s', 8, 'quota', 'Stopped on a usage limit · Needs you', null, { failed: true, needsYou: true }),
    entry('s', 9, 'turn', 'Turn 1 started'),
  ];
  const pick = (filter: StreamFilter) => lines.filter((l) => matches(l, filter)).map((l) => l.seq);

  it('each chip', () => {
    expect(pick(f({}))).toEqual([0, 1, 2, 3, 4, 5, 6, 8, 9]);
    expect(pick(f({ chip: 'edits' }))).toEqual([0]);
    expect(pick(f({ chip: 'commands' }))).toEqual([1, 2]);
    expect(pick(f({ chip: 'failures' }))).toEqual([2, 8]);
    expect(pick(f({ chip: 'needs-you' }))).toEqual([3, 4, 8]);
    expect(pick(f({ chip: 'messages' }))).toEqual([5, 6]);
  });

  it('reads and searches only with the switch on', () => {
    expect(pick(f({ reads: true }))).toContain(7);
    expect(pick(f({ chip: 'edits', reads: true }))).toEqual([0]);
  });

  it('sessions', () => {
    expect(pick(f({ sessions: ['t'] }))).toEqual([2, 3, 4]);
  });

  it('text, case-insensitive, in the text or the path', () => {
    expect(pick(f({ text: 'NOTES' }))).toEqual([0]);
    expect(pick(f({ text: 'docs/' }))).toEqual([0]);
    expect(pick(f({ text: '  pnpm ' }))).toEqual([1, 2]);
  });
});
