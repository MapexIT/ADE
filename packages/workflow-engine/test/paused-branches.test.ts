import { describe, expect, it } from 'vitest';
import { initialState, parseWorkflow, reduce, type Effect, type RunEvent, type RunState, type Workflow } from '../src/index.ts';

/** Applies events in order, collecting every effect. */
const run = (w: Workflow, events: RunEvent[], from?: RunState) => {
  let state = from ?? initialState(w);
  const effects: Effect[] = [];
  for (const e of events) {
    const step = reduce(w, state, e);
    state = step.state;
    effects.push(...step.effects);
  }
  return { state, effects };
};

// Two starts: an agent branch with a budget of one turn, and a gate branch.
const twoBranches = parseWorkflow(`
name: two branches
budgets: { turns: 1 }
nodes:
  - { id: a, type: agent, agent: codex, prompt: one }
  - { id: b, type: agent, agent: codex, prompt: two }
  - { id: g, type: gate }
  - { id: c, type: agent, agent: codex, prompt: after the gate }
edges:
  - { from: a, to: b }
  - { from: g, to: c }
`);

describe('a gate decided while another branch has paused the run', () => {
  const paused = () =>
    run(twoBranches, [
      { type: 'start', at: 1 },
      { type: 'node.finished', nodeId: 'a', outcome: 'pass', packet: {}, turns: 1, launch: 1, at: 2 },
    ]);

  it('the budget pause holds b back while the gate waits', () => {
    const { state } = paused();
    expect(state.status).toBe('paused');
    expect(state.blocked.map((b) => b.nodeId)).toEqual(['b']);
    expect(state.nodes.g!.status).toBe('waiting');
  });

  it('stays paused, holds the gate’s next step back too, and resume starts both', () => {
    const { state } = paused();
    const decided = run(twoBranches, [{ type: 'gate.decided', nodeId: 'g', approved: true, at: 3 }], state);
    expect(decided.state.status).toBe('paused');
    expect(decided.effects.filter((e) => e.type === 'run-node')).toEqual([]);
    expect(decided.state.blocked.map((b) => b.nodeId).sort()).toEqual(['b', 'c']);
    const resumed = run(twoBranches, [{ type: 'resume', at: 4 }], decided.state);
    expect(resumed.state.status).toBe('running');
    expect(resumed.effects.filter((e) => e.type === 'run-node').map((e) => (e as { nodeId: string }).nodeId).sort()).toEqual(['b', 'c']);
  });

  it('a gate with no next step leaves the run paused, so it can still resume', () => {
    const wf = parseWorkflow(`
name: lone gate
budgets: { turns: 1 }
nodes:
  - { id: a, type: agent, agent: codex, prompt: one }
  - { id: b, type: agent, agent: codex, prompt: two }
  - { id: g, type: gate }
edges:
  - { from: a, to: b }
`);
    const { state } = run(wf, [
      { type: 'start', at: 1 },
      { type: 'node.finished', nodeId: 'a', outcome: 'pass', packet: {}, turns: 1, launch: 1, at: 2 },
      { type: 'gate.decided', nodeId: 'g', approved: true, at: 3 },
    ]);
    expect(state.status).toBe('paused');
    expect(() => reduce(wf, state, { type: 'resume', at: 4 })).not.toThrow();
    const resumed = reduce(wf, state, { type: 'resume', at: 4 });
    expect(resumed.effects).toContainEqual(expect.objectContaining({ type: 'run-node', nodeId: 'b' }));
  });
});

describe('retry from a step while other branches are held back by a pause', () => {
  const parallel = parseWorkflow(`
name: parallel
nodes:
  - { id: x, type: agent, agent: codex, prompt: left }
  - { id: y, type: command, run: [pnpm, test] }
edges: []
`);

  it('starts the held-back steps outside the retried part too', () => {
    const { state } = run(parallel, [
      { type: 'start', at: 1 },
      { type: 'interrupt', reason: 'ADE was closed', at: 2 },
    ]);
    expect(state.status).toBe('paused');
    expect(state.blocked.map((b) => b.nodeId).sort()).toEqual(['x', 'y']);
    const retried = run(parallel, [{ type: 'retry-from', nodeId: 'x', at: 3 }], state);
    const started = retried.effects.filter((e) => e.type === 'run-node').map((e) => (e as { nodeId: string }).nodeId).sort();
    expect(started).toEqual(['x', 'y']);
    expect(retried.state.blocked).toEqual([]);
    // The run only finishes once y has run as well.
    const xDone = run(parallel, [{ type: 'node.finished', nodeId: 'x', outcome: 'pass', packet: {}, at: 4 }], retried.state);
    expect(xDone.state.status).toBe('running');
  });

  it('does not start a held-back step twice when it lies after the retried step', () => {
    const chain = parseWorkflow(`
name: chain
nodes:
  - { id: a, type: agent, agent: codex, prompt: one }
  - { id: b, type: agent, agent: codex, prompt: two }
edges:
  - { from: a, to: b }
`);
    const { state } = run(chain, [
      { type: 'start', at: 1 },
      { type: 'node.finished', nodeId: 'a', outcome: 'pass', packet: {}, launch: 1, at: 2 },
      { type: 'interrupt', reason: 'ADE was closed', at: 3 },
    ]);
    expect(state.blocked.map((b) => b.nodeId)).toEqual(['b']);
    const retried = run(chain, [{ type: 'retry-from', nodeId: 'a', at: 4 }], state);
    expect(retried.effects.filter((e) => e.type === 'run-node').map((e) => (e as { nodeId: string }).nodeId)).toEqual(['a']);
  });
});

it('a retry in one branch does not hide that the other one failed', () => {
  const wf = parseWorkflow(`
name: failed elsewhere
nodes:
  - { id: a, type: agent, agent: codex, prompt: one }
  - { id: b, type: agent, agent: codex, prompt: two }
  - { id: g, type: gate }
edges:
  - { from: b, to: g }
`);
  const before = run(wf, [
    { type: 'start', at: 1 },
    { type: 'node.finished', nodeId: 'a', outcome: 'fail', packet: {}, turns: 1, launch: 1, at: 2 },
    { type: 'node.finished', nodeId: 'b', outcome: 'pass', packet: {}, turns: 1, launch: 1, at: 3 },
    { type: 'retry-from', nodeId: 'b', at: 4 },
  ]).state;
  const end = run(wf, [
    { type: 'node.finished', nodeId: 'b', outcome: 'pass', packet: {}, turns: 1, launch: before.nodes.b!.launch!, at: 5 },
    { type: 'gate.decided', nodeId: 'g', approved: true, at: 6 },
  ], before).state;
  expect(end.status).toBe('failed');
});
