import { describe, expect, it } from 'vitest';
import { initialState, parseWorkflow, reduce, type RunEvent, type RunState, type Workflow } from '../src/index.ts';

/** `build` goes to `test` and `lint`; both go to a gate; a failing test goes back to `build`. Test comes before lint. */
const wf = parseWorkflow(`
name: Parallel checks
nodes:
  - { id: build, type: agent, agent: codex, prompt: build }
  - { id: test, type: command, run: [test] }
  - { id: lint, type: command, run: [lint] }
  - { id: review, type: gate, question: "Land it?" }
  - { id: land, type: land, mode: commit }
edges:
  - { from: build, to: test }
  - { from: build, to: lint }
  - { from: test, to: review }
  - { from: lint, to: review }
  - { from: test, to: build, when: fail, maxRounds: 3 }
  - { from: review, to: land }
`);

const play = (w: Workflow, events: RunEvent[], from: RunState = initialState(w)) => events.reduce((s, e) => reduce(w, s, e).state, from);
const done = (nodeId: string, outcome: 'pass' | 'fail' = 'pass', more: object = {}): RunEvent => ({ type: 'node.finished', nodeId, outcome, packet: {}, at: 2, ...more });
const start: RunEvent = { type: 'start', at: 1 };

describe('WF-17: a step that runs again', () => {
  it('does not let a join go on with its result from the round before', () => {
    const second = play(wf, [start, done('build'), done('test', 'fail'), done('lint'), done('build'), done('test')]);
    expect(second.nodes.review!.status).toBe('pending');
    expect(second.nodes.lint!.status).toBe('running');
    expect(play(wf, [done('lint')], second).nodes.review!.status).toBe('waiting');
  });

  it('is judged by its last result: a failure that was fixed does not fail the run', () => {
    const end = play(wf, [start, done('build'), done('lint', 'fail'), done('test', 'fail'), done('build'), done('test'), done('lint'), { type: 'gate.decided', nodeId: 'review', approved: true, at: 3 }, done('land')]);
    expect(end.status).toBe('succeeded');
    const bad = play(wf, [start, done('build'), done('lint', 'fail'), done('test'), { type: 'gate.decided', nodeId: 'review', approved: true, at: 3 }, done('land')]);
    expect(bad.status).toBe('failed');
  });
});

describe('WF-07: the cost limit', () => {
  const costly = parseWorkflow(`
name: Costly
budgets: { costUsd: 1 }
nodes:
  - { id: a, type: agent, agent: codex, prompt: a }
  - { id: b, type: agent, agent: codex, prompt: b }
  - { id: c, type: agent, agent: codex, prompt: c }
edges:
  - { from: a, to: b }
  - { from: b, to: c }
`);
  const paused = play(costly, [start, done('a', 'pass', { costUsd: 1.2 })]);

  it('asks, and goes on only with a higher limit: what was spent still counts', () => {
    expect(paused).toMatchObject({ status: 'paused', used: { costUsd: 1.2 } });
    expect(() => play(costly, [{ type: 'resume', at: 3 }], paused)).toThrow(/Raise its cost limit/);
    const on = play(costly, [{ type: 'resume', costLimitUsd: 2, at: 3 }], paused);
    expect(on).toMatchObject({ status: 'running', current: 'b', used: { costUsd: 1.2 } });
    expect(play(costly, [done('b', 'pass', { costUsd: 0.5 })], on)).toMatchObject({ status: 'running', current: 'c' });
    expect(play(costly, [done('b', 'pass', { costUsd: 1 })], on)).toMatchObject({ status: 'paused' });
  });
  it('retries a step from the pause only once the limit is above what was spent', () => {
    expect(() => play(costly, [{ type: 'retry-from', nodeId: 'a', at: 3 }], paused)).toThrow(/Raise its cost limit/);
    expect(play(costly, [{ type: 'retry-from', nodeId: 'a', at: 3 }], { ...paused, costLimitUsd: 2 })).toMatchObject({ status: 'running', current: 'a' });
  });
});

it('hands on what changed while a gate waited', () => {
  const s = play(wf, [start, done('build'), done('test'), done('lint')]);
  const { state } = reduce(wf, s, { type: 'gate.decided', nodeId: 'review', approved: true, packet: { summary: 'the new plan' }, at: 3 });
  expect(state.nodes.land!.input!.summary).toBe('the new plan');
});
