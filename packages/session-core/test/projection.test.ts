import type { DistributiveOmit, NewSessionEvent, SessionEvent } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import { applyEvent, ChunkCoalescer, emptyView, projectSession } from '../src/index.ts';

let seq = 0;
const ev = (e: DistributiveOmit<NewSessionEvent, 'sessionId'>): SessionEvent =>
  ({ sessionId: 's1', seq: seq++, ts: '2026-01-01T00:00:00Z', ...e }) as SessionEvent;

describe('agent commands (TM-04)', () => {
  it('grows output live and takes the stored tail when the command exits', () => {
    seq = 0;
    let v = applyEvent(emptyView(), ev({ type: 'command.started', terminalId: 'x', command: 'npm test', cwd: '/w' }));
    // Transient chunks reuse the last stored seq and must still apply.
    v = applyEvent(v, { sessionId: 's1', seq: 0, ts: '', type: 'command.output', terminalId: 'x', chunk: 'one\n' });
    v = applyEvent(v, { sessionId: 's1', seq: 0, ts: '', type: 'command.output', terminalId: 'x', chunk: 'two\n' });
    expect(v.items[0]).toMatchObject({ kind: 'command', running: true, output: 'one\ntwo\n' });
    v = applyEvent(v, ev({ type: 'command.exited', terminalId: 'x', exitCode: 1, signal: null, output: 'one\ntwo\nfailed\n', truncated: false, killed: false }));
    expect(v.items[0]).toMatchObject({ running: false, exitCode: 1, output: 'one\ntwo\nfailed\n' });
    // A late chunk after the exit changes nothing.
    v = applyEvent(v, { sessionId: 's1', seq: 1, ts: '', type: 'command.output', terminalId: 'x', chunk: 'late' });
    expect(v.items[0]).toMatchObject({ output: 'one\ntwo\nfailed\n' });
  });
});

describe('projectSession', () => {
  it('rebuilds a timeline from stored events', () => {
    seq = 0;
    const events = [
      ev({ type: 'user.message', content: [{ type: 'text', text: 'hi' }], queued: false }),
      ev({ type: 'turn.started', turnId: 't1', index: 0 }),
      ev({ type: 'tool.call', toolCallId: 'c1', title: 'Read a.ts', kind: 'read', status: 'pending', content: [], locations: ['a.ts'] }),
      ev({ type: 'tool.update', toolCallId: 'c1', title: null, status: 'completed', content: null }),
      ev({
        type: 'permission.requested',
        requestId: 'p1',
        toolCallId: 'c2',
        title: 'Run tests',
        kind: 'execute',
        detail: 'npm test',
        options: [{ optionId: 'a', name: 'Allow', kind: 'allow_once' }],
      }),
      ev({ type: 'permission.decided', requestId: 'p1', decision: { outcome: 'selected', optionId: 'a' }, decidedBy: 'user', note: null }),
      ev({ type: 'agent.message', messageId: 'm1', text: 'Done.' }),
      ev({ type: 'plan.updated', entries: [{ content: 'Step', priority: 'high', status: 'completed' }] }),
      ev({ type: 'turn.ended', turnId: 't1', stopReason: 'end_turn', usage: null }),
    ];
    const view = projectSession(events);
    expect(view.items.map((i) => i.kind)).toEqual(['user', 'turn', 'tool-call', 'permission', 'agent-message']);
    const tool = view.items[2];
    expect(tool?.kind === 'tool-call' && tool.status).toBe('completed');
    expect(view.pendingPermissions).toEqual([]);
    expect(view.plan).toHaveLength(1);
    expect(view.turnCount).toBe(1);
    expect(view.activeTurnId).toBeNull();
  });

  it('appends streamed chunks to the last item and finalises them', () => {
    seq = 0;
    let v = emptyView();
    v = applyEvent(v, ev({ type: 'turn.started', turnId: 't1', index: 0 }));
    v = applyEvent(v, { sessionId: 's1', seq: 0, ts: '', type: 'agent.message.chunk', messageId: 'm1', text: 'Hel' });
    v = applyEvent(v, { sessionId: 's1', seq: 0, ts: '', type: 'agent.message.chunk', messageId: 'm1', text: 'lo' });
    expect(v.items.at(-1)).toMatchObject({ kind: 'agent-message', text: 'Hello', streaming: true });
    v = applyEvent(v, ev({ type: 'agent.message', messageId: 'm1', text: 'Hello' }));
    expect(v.items).toHaveLength(2);
    expect(v.items.at(-1)).toMatchObject({ text: 'Hello', streaming: false });
  });

  it('ignores events it has already applied', () => {
    seq = 0;
    const e = ev({ type: 'notice', level: 'info', text: 'x' });
    const v = applyEvent(applyEvent(emptyView(), e), e);
    expect(v.items).toHaveLength(1);
  });
});

describe('ChunkCoalescer', () => {
  it('joins chunks per message in order', () => {
    const c = new ChunkCoalescer();
    c.push('thought', 't', 'think ');
    c.push('message', 'm', 'a');
    c.push('thought', 't', 'more');
    c.push('message', 'm', 'b');
    expect(c.flushExcept('m')).toEqual([{ kind: 'thought', messageId: 't', text: 'think more', parentToolCallId: null, startedAt: null }]);
    expect(c.flush()).toEqual([{ kind: 'message', messageId: 'm', text: 'ab', parentToolCallId: null, startedAt: null }]);
    expect(c.size).toBe(0);
  });

  it('keeps a thought and a message apart when they share a message id (Claude Code stamps both with the API id)', () => {
    const c = new ChunkCoalescer();
    c.push('thought', 'msg_01', 'Let me check. ');
    c.push('message', 'msg_01', 'The answer');
    c.push('message', 'msg_01', ' is 42.');
    expect(c.flush()).toEqual([
      { kind: 'thought', messageId: 'msg_01', text: 'Let me check. ', parentToolCallId: null, startedAt: null },
      { kind: 'message', messageId: 'msg_01', text: 'The answer is 42.', parentToolCallId: null, startedAt: null },
    ]);
  });

  it('keeps when the first chunk of each message arrived (WA-14)', () => {
    const c = new ChunkCoalescer();
    c.push('message', 'm', 'a', null, '2026-12-01T10:00:01.000Z');
    c.push('message', 'm', 'b', null, '2026-12-01T10:00:02.000Z');
    expect(c.flush()[0]!.startedAt).toBe('2026-12-01T10:00:01.000Z');
  });
});

describe('GN-01 reasoning in the timeline', () => {
  it('folds a run into one item with its steps, and clears the live run when it ends', () => {
    const step = (stepId: string, status: 'running' | 'done', score: number | null = null) =>
      ev({ type: 'reasoning.step', runId: 'r1', stepId, phase: 'sample', label: `Path ${stepId}`, parents: [], status, score, detail: null });
    let v = projectSession([ev({ type: 'reasoning.started', runId: 'r1', method: 'cot-sc', plannedCalls: 2 }), step('s1', 'running'), step('s2', 'running')]);
    expect(v.reasoningRunId).toBe('r1');
    v = applyEvent(v, step('s1', 'done', 7));
    const item = v.items.find((i) => i.kind === 'reasoning');
    expect(item).toMatchObject({ method: 'cot-sc', plannedCalls: 2, calls: 2, outcome: null });
    expect(item?.kind === 'reasoning' && item.steps.map((s) => [s.stepId, s.status, s.score])).toEqual([
      ['s1', 'done', 7],
      ['s2', 'running', null],
    ]);
    v = applyEvent(v, ev({ type: 'reasoning.finished', runId: 'r1', outcome: 'sent', approach: 'patch', calls: 2 }));
    expect(v.reasoningRunId).toBeNull();
    expect(v.items.find((i) => i.kind === 'reasoning')).toMatchObject({ outcome: 'sent', approach: 'patch' });
  });

  it('GN-03: times each step from its events: started with the first report, ended with the last', () => {
    const at = (ts: string, stepId: string, status: 'running' | 'done') =>
      ({ ...ev({ type: 'reasoning.step', runId: 'r2', stepId, phase: 'generate', label: stepId, parents: [], status, score: null, detail: null }), ts }) as SessionEvent;
    let v = projectSession([ev({ type: 'reasoning.started', runId: 'r2', method: 'got', plannedCalls: 3 }), at('2026-01-01T00:00:01.000Z', 's1', 'running')]);
    const steps = () => (v.items.find((i) => i.kind === 'reasoning') as Extract<(typeof v.items)[number], { kind: 'reasoning' }>).steps;
    expect(steps()[0]).toMatchObject({ startedAt: Date.parse('2026-01-01T00:00:01.000Z'), endedAt: null });
    v = applyEvent(v, at('2026-01-01T00:00:04.500Z', 's1', 'done'));
    expect(steps()[0]).toMatchObject({ startedAt: Date.parse('2026-01-01T00:00:01.000Z'), endedAt: Date.parse('2026-01-01T00:00:04.500Z') });
    // A step reported only once (a choice) starts and ends at the same moment.
    v = applyEvent(v, at('2026-01-01T00:00:05.000Z', 's2', 'done'));
    expect(steps()[1]).toMatchObject({ startedAt: Date.parse('2026-01-01T00:00:05.000Z'), endedAt: Date.parse('2026-01-01T00:00:05.000Z') });
  });
});

describe('WA-10 loop warnings in the timeline', () => {
  const detected = (turnId: string, count: number, level: 'warning' | 'severe', subject = 'Read README.md') =>
    ev({ type: 'loop.detected', turnId, pattern: 'repeated-action', subject, count, level, detail: null });

  it('adds a loop item, updates it in place for the same subject, and ends it with the turn', () => {
    seq = 0;
    let v = projectSession([ev({ type: 'turn.started', turnId: 't1', index: 0 }), detected('t1', 4, 'warning')]);
    expect(v.items.filter((i) => i.kind === 'loop')).toEqual([
      { kind: 'loop', key: 'loop:1', turnId: 't1', pattern: 'repeated-action', subject: 'Read README.md', count: 4, level: 'warning', detail: null, state: 'active' },
    ]);
    v = applyEvent(v, detected('t1', 8, 'severe'));
    v = applyEvent(v, detected('t1', 4, 'warning', 'Read a.ts'));
    const loops = v.items.filter((i) => i.kind === 'loop');
    expect(loops.map((i) => i.kind === 'loop' && [i.subject, i.count, i.level, i.key])).toEqual([
      ['Read README.md', 8, 'severe', 'loop:1'],
      ['Read a.ts', 4, 'warning', 'loop:3'],
    ]);
    v = applyEvent(v, ev({ type: 'turn.ended', turnId: 't1', stopReason: 'end_turn', usage: null }));
    expect(v.items.filter((i) => i.kind === 'loop').map((i) => i.kind === 'loop' && i.state)).toEqual(['ended', 'ended']);
  });

  it('marks active warnings of the turn dismissed; they stay dismissed when the turn ends', () => {
    seq = 0;
    let v = projectSession([ev({ type: 'turn.started', turnId: 't1', index: 0 }), detected('t1', 4, 'warning')]);
    v = applyEvent(v, ev({ type: 'loop.dismissed', turnId: 't1' }));
    expect(v.items.find((i) => i.kind === 'loop')).toMatchObject({ state: 'dismissed' });
    v = applyEvent(v, ev({ type: 'turn.ended', turnId: 't1', stopReason: 'end_turn', usage: null }));
    expect(v.items.find((i) => i.kind === 'loop')).toMatchObject({ state: 'dismissed' });
  });
});

describe('RV-16 receipts in the timeline', () => {
  const facts = { filesChanged: 1, additions: 1, deletions: 0, editsReported: 1, commands: 0, commandsFailed: 0 };
  const claims = [{ category: 'tests' as const, quote: 'All tests pass.', status: 'unseen' as const, evidence: null }];
  const issued = (turnId: string, turnIndex: number) => ev({ type: 'receipt.issued', turnId, turnIndex, facts, claims, findings: [], passed: [] });
  const user = (text: string) => ev({ type: 'user.message', content: [{ type: 'text', text }], queued: false });
  const started = (turnId: string, index: number) => ev({ type: 'turn.started', turnId, index });
  const message = (id: string) => ev({ type: 'agent.message', messageId: id, text: id });
  const endTurn = (turnId: string) => ev({ type: 'turn.ended', turnId, stopReason: 'end_turn', usage: null });
  const keys = (events: SessionEvent[]) => projectSession(events).items.map((i) => i.key);

  it('goes at the end of its turn, before the next prompt, also when the next turn has started', () => {
    seq = 0;
    const events = [user('one'), started('t1', 0), message('m1'), endTurn('t1'), user('two'), started('t2', 1), message('m2'), issued('t1', 0)];
    expect(keys(events)).toEqual(['user:0', 'turn:t1', 'agent-message:m1', 'receipt:t1', 'user:4', 'turn:t2', 'agent-message:m2']);
    seq = 0;
    // Without a prompt item before the next separator, it goes right before it.
    const noPrompt = [started('t1', 0), message('m1'), endTurn('t1'), started('t2', 1), issued('t1', 0)];
    expect(keys(noPrompt)).toEqual(['turn:t1', 'agent-message:m1', 'receipt:t1', 'turn:t2']);
    seq = 0;
    expect(keys([started('t1', 0), message('m1'), endTurn('t1'), issued('t1', 0)])).toEqual(['turn:t1', 'agent-message:m1', 'receipt:t1']);
  });

  it('attaches checks to the latest receipt at or before their turn, records acknowledgement and replaces a second receipt', () => {
    seq = 0;
    const events = [
      started('t1', 0),
      endTurn('t1'),
      issued('t1', 0),
      started('t2', 1),
      endTurn('t2'),
      issued('t2', 1),
      ev({ type: 'receipt.checked', turnId: 't3', turnIndex: 2, checks: [{ name: 'Unit', categories: ['tests'], exitCode: 0 }] }),
      ev({ type: 'receipt.acknowledged', turnId: 't1' }),
    ];
    const live = events.reduce(applyEvent, emptyView());
    const receipts = live.items.filter((i) => i.kind === 'receipt');
    expect(receipts.map((r) => r.kind === 'receipt' && [r.turnId, r.acknowledged, r.checks?.length ?? null])).toEqual([
      ['t1', true, null],
      ['t2', false, 1],
    ]);
    // Rebuilding from the stored events gives the same view (AC6).
    expect(projectSession(events)).toEqual(live);
    const again = applyEvent(live, issued('t2', 1));
    expect(again.items.filter((i) => i.kind === 'receipt')).toHaveLength(2);
  });
});

describe('prompt suggestions (ST-11)', () => {
  it('holds the agent suggestion until a prompt or new work spends it', () => {
    seq = 0;
    let v = applyEvent(emptyView(), ev({ type: 'prompt.suggestions', suggestions: ['Run the tests'] }));
    expect(v.promptSuggestions).toEqual(['Run the tests']);
    v = applyEvent(v, ev({ type: 'user.message', content: [{ type: 'text', text: 'Run the tests' }], queued: false }));
    expect(v.promptSuggestions).toEqual([]);
    v = applyEvent(v, ev({ type: 'prompt.suggestions', suggestions: ['Commit it'] }));
    v = applyEvent(v, ev({ type: 'turn.started', turnId: 't2', index: 1 }));
    expect(v.promptSuggestions).toEqual([]);
    v = applyEvent(v, ev({ type: 'prompt.suggestions', suggestions: ['Next'] }));
    v = applyEvent(v, ev({ type: 'prompt.suggestions', suggestions: [] }));
    expect(v.promptSuggestions).toEqual([]);
  });
});

describe('a turn cut short', () => {
  const turn = (stopReason: string) => {
    seq = 0;
    return projectSession([
      ev({ type: 'turn.started', turnId: 't1', index: 0 }),
      ev({ type: 'tool.call', toolCallId: 'done', title: 'Read a.ts', kind: 'read', status: 'completed', content: [], locations: [] }),
      ev({ type: 'tool.call', toolCallId: 'open', title: 'Run tests', kind: 'execute', status: 'in_progress', content: [], locations: [] }),
      ev({ type: 'tool.call', toolCallId: 'waiting', title: 'Edit b.ts', kind: 'edit', status: 'pending', content: [], locations: [] }),
      ev({ type: 'turn.ended', turnId: 't1', stopReason, usage: null }),
    ]);
  };
  const status = (v: ReturnType<typeof turn>, id: string) => v.items.find((i) => i.kind === 'tool-call' && i.toolCallId === id);

  it.each(['crashed', 'interrupted', 'cancelled'])('ends the turn and fails its unfinished tool calls when %s', (reason) => {
    const v = turn(reason);
    expect(v.activeTurnId).toBeNull();
    expect(v.items[0]).toMatchObject({ kind: 'turn', stopReason: reason });
    expect(status(v, 'done')).toMatchObject({ status: 'completed' });
    expect(status(v, 'open')).toMatchObject({ status: 'failed' });
    expect(status(v, 'waiting')).toMatchObject({ status: 'failed' });
  });

  it('leaves a tool call that goes on after a normal end alone', () => {
    const v = turn('end_turn');
    expect(status(v, 'open')).toMatchObject({ status: 'in_progress' });
  });
});

describe('a replayed user message (SR-10, SM-23)', () => {
  it('is marked, so the timeline gives its exchange a boundary of its own', () => {
    seq = 0;
    const v = projectSession([
      ev({ type: 'user.message', content: [{ type: 'text', text: 'from the CLI' }], queued: false, origin: 'cli' }),
      ev({ type: 'user.message', content: [{ type: 'text', text: 'from ADE' }], queued: false, origin: 'composer' }),
    ]);
    expect(v.items.map((i) => i.kind === 'user' && !!i.replayed)).toEqual([true, false]);
  });
});

describe('a session opened mid-stream (WA-01)', () => {
  it('the coalescer says where each chunk starts and shows what it holds without taking it', () => {
    const c = new ChunkCoalescer();
    expect(c.push('message', 'm', 'Hello')).toBe(0);
    expect(c.push('message', 'm', ', wor')).toBe(5);
    expect(c.peek()).toMatchObject([{ kind: 'message', messageId: 'm', text: 'Hello, wor', offset: 0 }]);
    expect(c.flush()).toHaveLength(1);
    // A message that goes on after a flush keeps counting from where it was.
    expect(c.push('message', 'm', 'ld')).toBe(10);
    expect(c.peek()).toMatchObject([{ text: 'ld', offset: 10 }]);
  });

  it('a chunk the opened text already holds is not added twice, and only its new part is', () => {
    const chunk = (text: string, offset?: number): SessionEvent => ({ sessionId: 's1', seq: 0, ts: '', type: 'agent.message.chunk', messageId: 'm', text, ...(offset === undefined ? {} : { offset }) });
    // What the host sent with the opening: the text streamed so far.
    let v = applyEvent(emptyView(), chunk('Hello, wor', 0));
    // Chunks sent before the opening arrive after it.
    v = applyEvent(v, chunk('Hello', 0));
    v = applyEvent(v, chunk(', world', 5));
    v = applyEvent(v, chunk('!', 12));
    expect(v.items).toMatchObject([{ kind: 'agent-message', text: 'Hello, world!', streaming: true }]);
    // A chunk without an offset appends as before.
    v = applyEvent(v, chunk(' Bye'));
    expect(v.items[0]).toMatchObject({ text: 'Hello, world! Bye' });
  });
});
