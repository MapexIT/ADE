import type { DistributiveOmit, NewSessionEvent, SessionEvent, SubagentLaunch } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import {
  applyEvent,
  ChunkCoalescer,
  currentActivity,
  deriveSubagents,
  emptyView,
  projectSession,
  subagentCounts,
  subagentDigest,
  subagentOrder,
  stepText,
} from '../src/index.ts';

let seq = 0;
let clock = 0;
/** Each stored event is one second after the last. */
const ev = (e: DistributiveOmit<NewSessionEvent, 'sessionId'>): SessionEvent =>
  ({ sessionId: 's1', seq: seq++, ts: new Date(Date.UTC(2026, 0, 1, 0, 0, clock++)).toISOString(), ...e }) as SessionEvent;
/** A transient chunk reuses the last stored seq. */
const chunk = (e: DistributiveOmit<NewSessionEvent, 'sessionId'>): SessionEvent =>
  ({ sessionId: 's1', seq: Math.max(0, seq - 1), ts: new Date(Date.UTC(2026, 0, 1, 0, 0, clock)).toISOString(), ...e }) as SessionEvent;

const task = (description: string, prompt: string, agentType = 'Explore', background = false): SubagentLaunch => ({ description, prompt, agentType, background });
const launch = (id: string, sub: SubagentLaunch | undefined, parent?: string) =>
  ev({ type: 'tool.call', toolCallId: id, title: 'Task', kind: 'think', status: 'pending', content: [], locations: [], ...(sub ? { subagent: sub } : {}), ...(parent ? { parentToolCallId: parent } : {}) });
const end = (id: string, status: 'completed' | 'failed', text: string, parent?: string) =>
  ev({ type: 'tool.update', toolCallId: id, title: null, status, content: [{ type: 'text', text }], ...(parent ? { parentToolCallId: parent } : {}) });
const tool = (id: string, parent: string, title: string, kind: 'read' | 'edit' | 'execute' | 'search', locations: string[] = []) =>
  ev({ type: 'tool.call', toolCallId: id, title, kind, status: 'in_progress', content: [], locations, parentToolCallId: parent });
const toolEnd = (id: string, status: 'completed' | 'failed', parent?: string, content: { type: 'diff'; path: string; oldText: null; newText: string }[] | null = null) =>
  ev({ type: 'tool.update', toolCallId: id, title: null, status, content, ...(parent ? { parentToolCallId: parent } : {}) });

function scenario() {
  seq = 0;
  clock = 0;
  return [
    ev({ type: 'agent.features', subagents: true }),
    ev({ type: 'turn.started', turnId: 't1', index: 0 }),
    ev({ type: 'agent.message', messageId: 'm0', text: 'Splitting the work.' }),
    // The launch arrives with an empty input, then the complete one (as claude-agent-acp streams it).
    launch('A', { description: null, prompt: null, agentType: null, background: false }),
    ev({ type: 'tool.update', toolCallId: 'A', title: 'Map the auth module', status: null, content: null, subagent: task('Map the auth module', 'Find every sign-in file.') }),
    ev({ type: 'agent.thought', messageId: 'a1', text: 'Looking around.', parentToolCallId: 'A' }),
    tool('r1', 'A', 'Read src/auth/login.ts', 'read', ['src/auth/login.ts:12']),
    toolEnd('r1', 'completed', 'A'),
    launch('B', task('Check refresh', 'Find token refresh.', 'general-purpose'), 'A'),
    tool('r2', 'B', 'Read src/auth/refresh.ts', 'read', ['src/auth/refresh.ts']),
    // An update that lost its parent still belongs to B.
    toolEnd('r2', 'completed'),
    end('B', 'completed', 'Refresh is in src/auth/refresh.ts.', 'A'),
    tool('e1', 'A', 'Edit notes/auth.md', 'edit', ['notes/auth.md']),
    toolEnd('e1', 'completed', 'A', [{ type: 'diff', path: 'notes/auth.md', oldText: null, newText: 'x' }]),
    ev({ type: 'agent.message', messageId: 'a2', text: 'Done mapping.', parentToolCallId: 'A' }),
    end('A', 'completed', 'Sign-in is in src/auth/login.ts.'),
    launch('C', task('Run the auth tests', 'Run them.', 'general-purpose')),
    tool('x1', 'C', 'pnpm test auth', 'execute'),
    toolEnd('x1', 'failed', 'C'),
    end('C', 'failed', 'The test runner could not start.'),
    ev({ type: 'agent.message', messageId: 'm1', text: 'All done.' }),
  ];
}

describe('WA-12 sub-agent derivation', () => {
  it('builds the tree with nesting, prompts and results', () => {
    const s = deriveSubagents(scenario());
    expect(s.reported).toBe(true);
    expect(s.roots).toEqual(['A', 'C']);
    expect(subagentOrder(s).map((a) => [a.id, a.depth, a.parentId])).toEqual([
      ['A', 0, null],
      ['B', 1, 'A'],
      ['C', 0, null],
    ]);
    const a = s.byId.A!;
    expect(a).toMatchObject({ description: 'Map the auth module', prompt: 'Find every sign-in file.', agentType: 'Explore', title: 'Map the auth module', status: 'finished', result: 'Sign-in is in src/auth/login.ts.' });
    expect(a.children).toEqual(['B']);
    expect(a.steps.map((st) => st.kind)).toEqual(['thought', 'tool', 'subagent', 'tool', 'message']);
    expect(s.byId.B).toMatchObject({ status: 'finished', agentType: 'general-purpose', result: 'Refresh is in src/auth/refresh.ts.' });
    expect(s.byId.B!.steps).toHaveLength(1);
    expect(s.byId.B!.steps[0]).toMatchObject({ kind: 'tool', status: 'completed' });
    expect(s.byId.C).toMatchObject({ status: 'failed', result: 'The test runner could not start.' });
    expect(subagentCounts(s)).toEqual({ total: 3, running: 0 });
  });

  it('keeps sub-agent words out of the main timeline', () => {
    const v = projectSession(scenario());
    const texts = v.items.flatMap((i) => (i.kind === 'agent-message' || i.kind === 'agent-thought' ? [i.text] : []));
    expect(texts).toEqual(['Splitting the work.', 'All done.']);
    expect(Object.keys(v.subagents.byId)).toEqual(['A', 'B', 'C']);
  });

  it('summarises what each sub-agent did, deterministically', () => {
    const s = deriveSubagents(scenario());
    const d = subagentDigest(s.byId.A!);
    expect(d).toMatchObject({ toolCalls: 2, filesChanged: ['notes/auth.md'], filesRead: ['src/auth/login.ts'], commands: [], errors: [], messages: 1, subagents: 1 });
    expect(d.byKind).toEqual([
      { kind: 'edit', count: 1 },
      { kind: 'read', count: 1 },
    ]);
    // Launched at second 3, finished at second 15.
    expect(d.durationMs).toBe(12_000);
    const c = subagentDigest(s.byId.C!);
    expect(c.commands).toEqual(['pnpm test auth']);
    expect(c.errors).toEqual(['pnpm test auth', 'Sub-agent failed: The test runner could not start.']);
    expect(subagentDigest(s.byId.C!)).toEqual(c);
  });

  it('shows live status and current activity while it runs', () => {
    seq = 0;
    clock = 0;
    let v = applyEvent(emptyView(), launch('A', task('Look', 'Look around.')));
    expect(currentActivity(v.subagents, v.subagents.byId.A!)).toBe('Starting');
    v = applyEvent(v, chunk({ type: 'agent.thought.chunk', messageId: 't', text: 'Hmm', parentToolCallId: 'A' }));
    expect(currentActivity(v.subagents, v.subagents.byId.A!)).toBe('Thinking');
    v = applyEvent(v, tool('r', 'A', 'Read a.ts', 'read'));
    expect(currentActivity(v.subagents, v.subagents.byId.A!)).toBe('Read a.ts');
    expect(subagentCounts(v.subagents)).toEqual({ total: 1, running: 1 });
    v = applyEvent(v, chunk({ type: 'agent.message.chunk', messageId: 'm', text: 'Found ', parentToolCallId: 'A' }));
    v = applyEvent(v, chunk({ type: 'agent.message.chunk', messageId: 'm', text: 'it', parentToolCallId: 'A' }));
    expect(currentActivity(v.subagents, v.subagents.byId.A!)).toBe('Writing a message');
    const step = v.subagents.byId.A!.steps.at(-1)!;
    expect(step.kind === 'message' && stepText(step)).toBe('Found it');
    // The stored message replaces the live text, and a message split in two by a flush keeps both parts.
    v = applyEvent(v, ev({ type: 'agent.message', messageId: 'm', text: 'Found it', parentToolCallId: 'A' }));
    v = applyEvent(v, chunk({ type: 'agent.message.chunk', messageId: 'm', text: ' twice', parentToolCallId: 'A' }));
    v = applyEvent(v, ev({ type: 'agent.message', messageId: 'm', text: ' twice', parentToolCallId: 'A' }));
    const last = v.subagents.byId.A!.steps.at(-1)!;
    expect(last.kind === 'message' && stepText(last)).toBe('Found it twice');
    expect(v.subagents.byId.A!.endedAt).toBeNull();
  });

  it('marks running sub-agents cancelled when the turn is cancelled', () => {
    seq = 0;
    clock = 0;
    const s = deriveSubagents([launch('A', task('Look', 'Look.')), launch('B', task('Deeper', 'Deeper.'), 'A'), ev({ type: 'turn.ended', turnId: 't', stopReason: 'cancelled', usage: null })]);
    expect(s.byId.A).toMatchObject({ status: 'cancelled' });
    expect(s.byId.B).toMatchObject({ status: 'cancelled' });
    expect(subagentDigest(s.byId.A!).durationMs).toBe(2000);
  });

  it('does not end a background sub-agent when its launch call returns', () => {
    seq = 0;
    clock = 0;
    const s = deriveSubagents([launch('A', task('Watch', 'Watch the build.', 'general-purpose', true)), end('A', 'completed', 'Launched.'), tool('r', 'A', 'Read log', 'read')]);
    expect(s.byId.A).toMatchObject({ status: 'background', endedAt: null, background: true });
    expect(currentActivity(s, s.byId.A!)).toBe('Read log');
  });

  it('knows when the agent does not report sub-agents', () => {
    seq = 0;
    expect(deriveSubagents([ev({ type: 'agent.features', subagents: false })]).reported).toBe(false);
    expect(deriveSubagents([]).reported).toBeNull();
  });
});

describe('WA-12 coalescing per stream', () => {
  it('flushes only the stream an update belongs to', () => {
    const c = new ChunkCoalescer();
    c.push('message', 'main', 'Main ');
    c.push('message', 'subA', 'From A', 'A');
    c.push('message', 'subB', 'From B', 'B');
    expect(c.flushStream('A')).toEqual([{ kind: 'message', messageId: 'subA', text: 'From A', parentToolCallId: 'A', startedAt: null }]);
    c.push('message', 'main', 'text');
    expect(c.flushStream(null)).toEqual([{ kind: 'message', messageId: 'main', text: 'Main text', parentToolCallId: null, startedAt: null }]);
    expect(c.flush().map((m) => m.messageId)).toEqual(['subB']);
    expect(c.size).toBe(0);
  });
});

describe('WA-12 sub-agents that no longer run', () => {
  const start = () => {
    seq = 0;
    clock = 0;
    return [ev({ type: 'agent.features', subagents: true }), ev({ type: 'turn.started', turnId: 't1', index: 0 })];
  };
  const turnEnd = (stopReason: string) => ev({ type: 'turn.ended', turnId: 't1', stopReason, usage: null, tokens: null });

  it('ends a background sub-agent when a new agent process starts', () => {
    const events = [...start(), launch('A', task('Scan', 'Scan it.', 'Explore', true)), end('A', 'completed', 'Started.'), turnEnd('end_turn')];
    expect(subagentCounts(deriveSubagents(events)).running).toBe(1);
    const s = deriveSubagents([...events, ev({ type: 'agent.features', subagents: true })]);
    expect(s.byId.A!.status).toBe('cancelled');
    expect(subagentCounts(s).running).toBe(0);
  });

  it('finishes a foreground sub-agent whose last update never came when the turn ends, with what it waited for', () => {
    const s = deriveSubagents([...start(), launch('A', task('Scan', 'Scan it.')), launch('B', task('Part', 'One part.'), 'A'), turnEnd('end_turn')]);
    expect([s.byId.A!.status, s.byId.B!.status]).toEqual(['finished', 'finished']);
  });

  it('keeps background work, and what it started, running over a normal turn end', () => {
    const events = [...start(), launch('A', task('Scan', 'Scan it.', 'Explore', true)), end('A', 'completed', 'Started.'), launch('B', task('Part', 'One part.'), 'A'), turnEnd('end_turn')];
    expect(subagentCounts(deriveSubagents(events)).running).toBe(2);
    const done = deriveSubagents([...events, ev({ type: 'background.task', toolCallId: 'A', taskId: 'a1', status: 'completed', exitCode: null, summary: 'Done', stoppedBy: null, outputPath: null })]);
    expect(subagentCounts(done).running).toBe(0);
  });
});
