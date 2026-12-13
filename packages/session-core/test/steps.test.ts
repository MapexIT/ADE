import { TRANSIENT_EVENTS, type DistributiveOmit, type NewSessionEvent, type SessionEvent } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import { projectSession } from '../src/projection.ts';
import {
  applyStep,
  applyStepAll,
  currentStep,
  emptySteps,
  MAX_STEPS,
  openTurn,
  previousStep,
  stepLine,
  stepsFrom,
  stepWaited,
  type StepFold,
} from '../src/steps.ts';

const T0 = Date.parse('2026-12-01T10:00:00.000Z');
let seq = 0;
const iso = (secs: number) => new Date(T0 + secs * 1000).toISOString();
const ev = (secs: number, e: DistributiveOmit<NewSessionEvent, 'sessionId'>): SessionEvent => ({ ...e, sessionId: 's1', seq: seq++, ts: iso(secs) }) as SessionEvent;

const start = (secs: number, index = 0, turnId = `t${index}`) => ev(secs, { type: 'turn.started', turnId, index });
const end = (secs: number, stopReason = 'end_turn', turnId = 't0') => ev(secs, { type: 'turn.ended', turnId, stopReason, usage: null });
const tool = (secs: number, toolCallId: string, kind: string, title: string, status = 'pending', extra: object = {}) =>
  ev(secs, { type: 'tool.call', toolCallId, title, kind, status, content: [], locations: [], ...extra } as never);
const update = (secs: number, toolCallId: string, status: string | null, extra: object = {}) =>
  ev(secs, { type: 'tool.update', toolCallId, title: null, status, content: null, ...extra } as never);

const fold = (events: SessionEvent[]) => stepsFrom(events);

describe('steps fold (WA-14)', () => {
  it('a turn opens with no steps; turn.ended with end_turn closes open steps as done', () => {
    const f = fold([start(0), tool(1, 'c1', 'read', 'Read a', 'pending', { locations: ['src/a.ts'] }), end(3)]);
    expect(f.turns).toHaveLength(1);
    expect(f.turns[0]).toMatchObject({ index: 0, steps: 1, stopReason: 'end_turn', endedAt: T0 + 3000 });
    expect(f.steps[0]).toMatchObject({ state: 'done', endedAt: T0 + 3000, n: 1 });
    expect(openTurn(f)).toBeNull();
  });

  it('a cancelled turn cuts off its open steps', () => {
    const f = fold([start(0), tool(1, 'c1', 'edit', 'Edit a'), end(2, 'cancelled')]);
    expect(f.steps[0]!.state).toBe('cut-off');
    expect(f.turns[0]!.stopReason).toBe('cancelled');
  });

  it('an interrupted session cuts off open steps and ends the turn', () => {
    const f = fold([start(0), tool(1, 'c1', 'edit', 'Edit a'), ev(2, { type: 'session.state_changed', from: 'working', to: 'interrupted', reason: null })]);
    expect(f.steps[0]!.state).toBe('cut-off');
    expect(f.turns[0]).toMatchObject({ stopReason: 'interrupted', endedAt: T0 + 2000 });
  });

  it('chunks open a thinking or writing step and the stored event closes it', () => {
    const f = fold([
      start(0),
      ev(1, { type: 'agent.thought.chunk', messageId: 'm1', text: 'Hm' }),
      ev(2, { type: 'agent.thought.chunk', messageId: 'm1', text: 'm' }),
      ev(3, { type: 'agent.thought', messageId: 'm1', text: 'Hmm' }),
      ev(4, { type: 'agent.message.chunk', messageId: 'm2', text: 'Do' }),
    ]);
    expect(f.steps.map((s) => [s.kind, s.state, s.startedAt - T0, s.endedAt === null ? null : s.endedAt - T0])).toEqual([
      ['thinking', 'done', 1000, 3000],
      ['writing', 'running', 4000, null],
    ]);
    expect(f.steps[0]!.itemKey).toBe('agent-thought:m1');
    expect(stepLine(currentStep(f)!)).toBe('Writing a reply');
  });

  it('a stored message without chunks is one closed step from its startedAt, or with an unknown start', () => {
    const f = fold([
      start(0),
      ev(5, { type: 'agent.message', messageId: 'm1', text: 'hi', startedAt: iso(2) }),
      ev(8, { type: 'agent.thought', messageId: 'm2', text: 'old' }),
    ]);
    expect(f.steps[0]).toMatchObject({ kind: 'writing', startedAt: T0 + 2000, endedAt: T0 + 5000, startKnown: true, state: 'done' });
    expect(f.steps[1]).toMatchObject({ kind: 'thinking', startedAt: T0 + 8000, startKnown: false });
  });

  it('tool kinds map to step kinds; execute is a command, think is thinking, others are tools, a sub-agent call is a sub-agent', () => {
    const f = fold([
      start(0),
      tool(1, 'a', 'read', 'Read', 'completed'),
      tool(2, 'b', 'execute', 'Run x', 'completed'),
      tool(3, 'c', 'think', 'Plan', 'completed'),
      tool(4, 'd', 'switch_mode', 'Mode', 'completed'),
      tool(5, 'e', 'other', 'Thing', 'completed'),
      tool(6, 'f', 'think', 'Task', 'pending', { subagent: { description: 'Map auth', prompt: null, agentType: 'Explore', background: false } }),
    ]);
    expect(f.steps.map((s) => s.kind)).toEqual(['read', 'command', 'thinking', 'tool', 'tool', 'subagent']);
    expect(stepLine(f.steps[5]!)).toBe('Sub-agent: Explore · Map auth');
  });

  it('a call reported already completed or failed opens and closes at once', () => {
    const f = fold([start(0), tool(1, 'a', 'read', 'Read', 'completed'), tool(2, 'b', 'edit', 'Edit', 'failed', { content: [{ type: 'text', text: '\nPermission denied\nmore' }] })]);
    expect(f.steps[0]).toMatchObject({ state: 'done', startedAt: T0 + 1000, endedAt: T0 + 1000 });
    expect(f.steps[1]).toMatchObject({ state: 'failed', result: 'Permission denied' });
  });

  it('tool.update closes the step and refreshes its title and target', () => {
    const f = fold([
      start(0),
      tool(1, 'a', 'read', 'Read'),
      update(2, 'a', 'in_progress', { title: 'Read app.ts', locations: ['C:\\repo\\src\\app.ts:3'] }),
      update(4, 'a', 'completed'),
    ]);
    expect(f.steps[0]).toMatchObject({ title: 'Read app.ts', target: 'C:\\repo\\src\\app.ts:3', state: 'done', endedAt: T0 + 4000 });
    expect(stepLine(f.steps[0]!)).toBe('Reading app.ts:3');
  });

  it('an edit target comes from the diff path when there is no location', () => {
    const f = fold([start(0), tool(1, 'a', 'edit', 'Edit'), update(2, 'a', 'completed', { content: [{ type: 'diff', path: 'n.txt', oldText: null, newText: 'x' }] })]);
    expect(stepLine(f.steps[0]!)).toBe('Editing n.txt');
  });

  it('a command joins the tool step that lists its terminal', () => {
    const f = fold([
      start(0),
      tool(1, 'a', 'execute', 'Run tests', 'in_progress', { content: [{ type: 'terminal', terminalId: 'term1' }] }),
      ev(2, { type: 'command.started', terminalId: 'term1', command: 'pnpm test', cwd: '/r' }),
      ev(5, { type: 'command.exited', terminalId: 'term1', exitCode: 1, signal: null, output: 'a\nb\nc\n', truncated: false, killed: false }),
      update(6, 'a', 'failed'),
    ]);
    expect(f.steps).toHaveLength(1);
    expect(f.steps[0]).toMatchObject({ title: 'Running pnpm test', terminalId: 'term1', result: 'exit 1 · 3 lines', state: 'failed', endedAt: T0 + 6000 });
  });

  it('a command started before its terminal is reported joins the open command tool call', () => {
    const f = fold([
      start(0),
      tool(1, 'a', 'execute', 'Run node x', 'in_progress'),
      ev(2, { type: 'command.started', terminalId: 'term1', command: 'node x', cwd: '/r' }),
      update(2, 'a', null, { content: [{ type: 'terminal', terminalId: 'term1' }] }),
      ev(3, { type: 'command.exited', terminalId: 'term1', exitCode: 0, signal: null, output: 'ok', truncated: false, killed: false }),
      update(3, 'a', 'completed'),
    ]);
    expect(f.steps).toHaveLength(1);
    expect(f.steps[0]).toMatchObject({ title: 'Running node x', result: 'exit 0 · 1 line', state: 'done' });
  });

  it('a command with no tool call is its own step, closed by its exit', () => {
    const f = fold([
      start(0),
      ev(1, { type: 'command.started', terminalId: 'x', command: 'ls', cwd: '/r' }),
      ev(2, { type: 'command.exited', terminalId: 'x', exitCode: null, signal: 'SIGTERM', output: '', truncated: false, killed: true }),
    ]);
    expect(f.steps[0]).toMatchObject({ kind: 'command', itemKey: 'cmd:x', result: 'stopped', state: 'cut-off' });
  });

  it('a permission request makes its tool step wait; the decision adds the wait and resumes it', () => {
    const f = fold([
      start(0),
      tool(1, 'a', 'execute', 'Run npm test'),
      ev(2, { type: 'permission.requested', requestId: 'r1', toolCallId: 'a', title: 'Run npm test', kind: 'execute', detail: null, options: [] }),
    ]);
    expect(currentStep(f)).toMatchObject({ state: 'waiting', waitingSince: T0 + 2000 });
    expect(stepWaited(currentStep(f)!, T0 + 5000)).toBe(3000);
    const g = applyStepAll(f, [
      ev(66, { type: 'permission.decided', requestId: 'r1', decision: { outcome: 'selected', optionId: 'allow' }, decidedBy: 'user', note: null }),
      tool(67, 'b', 'read', 'Read', 'completed'),
      update(70, 'a', 'completed'),
    ]);
    expect(g.steps[0]).toMatchObject({ waitedMs: 64_000, waitingSince: null, state: 'done' });
    expect(g.steps[1]!.waitedMs).toBe(0);
  });

  it('a permission with no tool step opens an approval step that the decision closes', () => {
    const f = fold([
      start(0),
      ev(1, { type: 'permission.requested', requestId: 'r1', toolCallId: 'zz', title: 'Allow it?', kind: null, detail: null, options: [] }),
      ev(4, { type: 'permission.decided', requestId: 'r1', decision: { outcome: 'selected', optionId: 'x' }, decidedBy: 'user', note: null }),
    ]);
    expect(f.steps[0]).toMatchObject({ kind: 'approval', itemKey: 'perm:r1', state: 'done', waitedMs: 3000 });
  });

  it('a form question is a waiting step until it is answered (AP-10)', () => {
    const q = { id: 'question_0', header: null, text: 'Which database?', multiSelect: false, options: [] };
    const asked = [start(0), ev(1, { type: 'question.asked', requestId: 'q1', message: 'Please answer', questions: [q] })];
    const waiting = fold(asked);
    expect(currentStep(waiting)).toMatchObject({ kind: 'approval', itemKey: 'question:q1', state: 'waiting', title: 'Which database?' });
    const done = fold([...asked, ev(5, { type: 'question.answered', requestId: 'q1', outcome: 'skipped', answers: {}, answeredBy: 'user' })]);
    expect(done.steps[0]).toMatchObject({ state: 'done', waitedMs: 4000, result: 'skipped' });
    const several = fold([start(0), ev(1, { type: 'question.asked', requestId: 'q2', message: 'Please answer', questions: [q, { ...q, id: 'question_1' }] })]);
    expect(currentStep(several)?.title).toBe('Please answer');
  });

  it('opening a main-agent step closes the open writing step of that stream', () => {
    const f = fold([start(0), ev(1, { type: 'agent.message.chunk', messageId: 'm', text: 'x' }), tool(3, 'a', 'read', 'Read')]);
    expect(f.steps[0]).toMatchObject({ kind: 'writing', state: 'done', endedAt: T0 + 3000 });
  });

  it('numbers restart in every turn', () => {
    const f = fold([start(0, 0, 't0'), tool(1, 'a', 'read', 'R', 'completed'), tool(2, 'b', 'read', 'R', 'completed'), end(3), start(4, 1, 't1'), tool(5, 'c', 'read', 'R', 'completed')]);
    expect(f.steps.map((s) => s.id)).toEqual(['0:1', '0:2', '1:1']);
    expect(f.turns.map((t) => t.steps)).toEqual([2, 1]);
  });

  it('sub-agent steps are not numbered and are counted on the launch step', () => {
    const sub = { subagent: { description: 'Explore it', prompt: null, agentType: 'Explore', background: false } };
    const f = fold([
      start(0),
      tool(1, 'L', 'think', 'Task', 'pending', sub),
      ev(2, { type: 'agent.thought.chunk', messageId: 'x', text: 'a', parentToolCallId: 'L' }),
      tool(3, 's1', 'read', 'Read', 'completed', { parentToolCallId: 'L' }),
      tool(4, 's2', 'edit', 'Edit', 'completed', { parentToolCallId: 'L' }),
      update(5, 'L', 'completed'),
      tool(6, 'b', 'read', 'R', 'completed'),
    ]);
    expect(f.steps.filter((s) => s.n > 0).map((s) => s.n)).toEqual([1, 2]);
    expect(f.steps.find((s) => s.toolCallId === 'L')!.childSteps).toBe(3);
    expect(f.steps.filter((s) => s.parentToolCallId === 'L').every((s) => s.n === 0)).toBe(true);
    // A sub-agent's thought has no item in the main timeline.
    expect(f.steps.find((s) => s.kind === 'thinking')!.itemKey).toBeNull();
  });

  it('current and previous step', () => {
    const f = fold([start(0), tool(1, 'a', 'read', 'Read', 'pending', { locations: ['package.json'] }), update(3, 'a', 'completed'), tool(4, 'b', 'edit', 'Edit', 'pending', { locations: ['src/app.ts:42'] })]);
    expect(stepLine(currentStep(f)!)).toBe('Editing app.ts:42');
    expect(stepLine(previousStep(f)!)).toBe('Reading package.json');
    const g = applyStep(f, update(5, 'b', 'completed'));
    expect(currentStep(g)).toBeNull();
    expect(previousStep(g)!.toolCallId).toBe('b');
  });

  it('events outside a turn are not steps', () => {
    const f = fold([tool(1, 'a', 'read', 'Read', 'completed'), ev(2, { type: 'agent.message', messageId: 'm', text: 'x' })]);
    expect(f.steps).toHaveLength(0);
  });

  it('caps the steps and marks the turns that lost some', () => {
    const events = [start(0)];
    for (let i = 0; i < MAX_STEPS + 5; i++) events.push(tool(1, `c${i}`, 'read', 'R', 'completed'));
    const f = fold(events);
    expect(f.steps).toHaveLength(MAX_STEPS);
    expect(f.steps[0]!.id).toBe('0:6');
    expect(f.turns[0]).toMatchObject({ steps: MAX_STEPS + 5, cut: true });
    const g = applyStep(f, update(2, `c${MAX_STEPS + 4}`, 'completed', { title: 'New' }));
    expect(g.steps.at(-1)!.title).toBe('New');
  });

  it('applyStepAll equals the reduce, keeps unchanged steps and does not mutate its input', () => {
    const events = [
      start(0),
      ev(1, { type: 'agent.thought.chunk', messageId: 'm1', text: 'a' }),
      ev(2, { type: 'agent.thought', messageId: 'm1', text: 'a' }),
      tool(3, 'a', 'read', 'Read'),
      update(4, 'a', 'completed'),
      tool(5, 'b', 'execute', 'Run'),
      ev(6, { type: 'permission.requested', requestId: 'r', toolCallId: 'b', title: 'Run', kind: 'execute', detail: null, options: [] }),
      ev(9, { type: 'permission.decided', requestId: 'r', decision: { outcome: 'selected', optionId: 'x' }, decidedBy: 'user', note: null }),
      update(10, 'b', 'completed'),
      end(11),
    ];
    const reduced = events.reduce(applyStep, emptySteps());
    expect(applyStepAll(emptySteps(), events)).toEqual(reduced);
    const head = applyStepAll(emptySteps(), events.slice(0, 5));
    const snapshot = structuredClone(head);
    const next = applyStepAll(head, events.slice(5));
    expect(head).toEqual(snapshot);
    expect(next.steps[0]).toBe(head.steps[0]);
    // Chunks of an open step change nothing.
    const open = applyStepAll(emptySteps(), [start(0), ev(1, { type: 'agent.message.chunk', messageId: 'm', text: 'a' })]);
    expect(applyStepAll(open, [ev(2, { type: 'agent.message.chunk', messageId: 'm', text: 'b' })])).toBe(open);
  });

  it('the stored log gives the same steps as the live stream with chunks', () => {
    const live = [
      start(0),
      ev(1, { type: 'agent.thought.chunk', messageId: 'm1', text: 'a' }),
      ev(3, { type: 'agent.thought', messageId: 'm1', text: 'a', startedAt: iso(1) }),
      tool(4, 'a', 'read', 'Read'),
      update(6, 'a', 'completed'),
      ev(7, { type: 'agent.message.chunk', messageId: 'm2', text: 'b' }),
      ev(9, { type: 'agent.message', messageId: 'm2', text: 'b', startedAt: iso(7) }),
      end(10),
    ];
    const stored = live.filter((e) => !TRANSIENT_EVENTS.has(e.type));
    const strip = (f: StepFold) => f.steps.map((s) => ({ ...s }));
    expect(strip(stepsFrom(stored))).toEqual(strip(stepsFrom(live)));
  });

  it('every step item key exists in the projected timeline', () => {
    const events = [
      start(0),
      ev(1, { type: 'agent.thought', messageId: 'm1', text: 'a' }),
      tool(2, 'a', 'read', 'Read', 'completed'),
      ev(3, { type: 'command.started', terminalId: 'x', command: 'ls', cwd: '/r' }),
      ev(4, { type: 'command.exited', terminalId: 'x', exitCode: 0, signal: null, output: '', truncated: false, killed: false }),
      ev(5, { type: 'permission.requested', requestId: 'r1', toolCallId: 'zz', title: 'Allow?', kind: null, detail: null, options: [] }),
      ev(6, { type: 'agent.message', messageId: 'm2', text: 'b' }),
      end(7),
    ];
    const keys = new Set(projectSession(events).items.map((i) => i.key));
    const f = stepsFrom(events);
    expect(f.steps).toHaveLength(5);
    for (const s of f.steps) expect(keys.has(s.itemKey!)).toBe(true);
  });
});
