import { describe, expect, it } from 'vitest';
import { initialState, MemoryRunStore, parseWorkflow, reduce, WorkflowRunner, type Effect, type NodeExecutor, type RunEvent, type RunState } from '../src/index.ts';

const wf = parseWorkflow(`
name: chain
budgets: { minutes: 10 }
nodes:
  - { id: a, type: agent, agent: codex, prompt: one }
  - { id: b, type: agent, agent: codex, prompt: two }
  - { id: g, type: gate }
edges:
  - { from: a, to: b }
  - { from: b, to: g }
`);

const parallel = parseWorkflow(`
name: fan
nodes:
  - { id: s, type: agent, agent: codex, prompt: start }
  - { id: x, type: agent, agent: codex, prompt: left }
  - { id: y, type: gate }
  - { id: j, type: agent, agent: codex, prompt: join }
edges:
  - { from: s, to: x }
  - { from: s, to: y }
  - { from: x, to: j }
  - { from: y, to: j }
`);

/** Applies events in order, collecting every effect. */
const run = (events: RunEvent[], w = wf, from?: RunState) => {
  let state = from ?? initialState(w);
  const effects: Effect[] = [];
  for (const e of events) {
    const step = reduce(w, state, e);
    state = step.state;
    effects.push(...step.effects);
  }
  return { state, effects };
};

const started = () => run([{ type: 'start', at: 1 }, { type: 'node.started', nodeId: 'a', at: 2 }]);
const runNodes = (effects: Effect[]) => effects.filter((e): e is Extract<Effect, { type: 'run-node' }> => e.type === 'run-node');

describe('launch counter', () => {
  it('numbers each run-node effect and keeps the count on the node', () => {
    const { state, effects } = started();
    expect(runNodes(effects)).toEqual([{ type: 'run-node', nodeId: 'a', packet: expect.any(Object), launch: 1 }]);
    expect(state.nodes.a!.launch).toBe(1);
  });

  it('takes a result that names the current launch, or none', () => {
    const { state } = started();
    expect(reduce(wf, state, { type: 'node.finished', nodeId: 'a', outcome: 'pass', packet: {}, launch: 1, at: 3 }).state.nodes.a!.status).toBe('passed');
    expect(reduce(wf, state, { type: 'node.finished', nodeId: 'a', outcome: 'pass', packet: {}, at: 3 }).state.nodes.a!.status).toBe('passed');
  });

  it('ignores a result or a session from an older launch', () => {
    const { state } = started();
    const old = { ...state, nodes: { ...state.nodes, a: { ...state.nodes.a!, launch: 2 } } };
    expect(reduce(wf, old, { type: 'node.finished', nodeId: 'a', outcome: 'pass', packet: {}, launch: 1, at: 3 })).toEqual({ state: old, effects: [] });
    expect(reduce(wf, old, { type: 'node.session', nodeId: 'a', sessionId: 's-old', launch: 1 }).state.nodes.a!.sessionId).toBeNull();
    expect(reduce(wf, old, { type: 'node.session', nodeId: 'a', sessionId: 's-new', launch: 2 }).state.nodes.a!.sessionId).toBe('s-new');
  });

  it('retry-from on a paused run whose step still runs starts it once more, and the old result is dropped', () => {
    const { state: s0 } = started();
    const paused: RunState = { ...s0, status: 'paused', pauseReason: 'Paused by the user.' };
    expect(paused.nodes.a!.status).toBe('running');
    const retried = reduce(wf, paused, { type: 'retry-from', nodeId: 'a', at: 4 });
    expect(runNodes(retried.effects)).toEqual([expect.objectContaining({ nodeId: 'a', launch: 2 })]);
    expect(retried.state.status).toBe('running');
    // The executor from before the retry finishes: the run keeps waiting for the new one.
    const late = reduce(wf, retried.state, { type: 'node.finished', nodeId: 'a', outcome: 'fail', packet: { summary: 'old' }, launch: 1, at: 5 });
    expect(late).toEqual({ state: retried.state, effects: [] });
    const done = reduce(wf, retried.state, { type: 'node.finished', nodeId: 'a', outcome: 'pass', packet: { summary: 'new' }, launch: 2, at: 6 });
    expect(done.state.nodes.a!.status).toBe('passed');
    expect(runNodes(done.effects)).toEqual([expect.objectContaining({ nodeId: 'b', launch: 1 })]);
  });

  it('retrying an earlier step drops a later step that was still running without throwing', () => {
    let { state } = run([{ type: 'start', at: 1 }, { type: 'node.finished', nodeId: 'a', outcome: 'pass', packet: {}, launch: 1, at: 2 }]);
    expect(state.nodes.b!.status).toBe('running');
    state = reduce(wf, state, { type: 'retry-from', nodeId: 'a', at: 3 }).state;
    expect(reduce(wf, state, { type: 'node.finished', nodeId: 'b', outcome: 'pass', packet: {}, launch: 1, at: 4 }).state).toEqual(state);
  });
});

describe('interrupt (WF-07)', () => {
  const reason = 'ADE was closed while the run was running.';

  it('pauses a running run and holds the running step back with its input', () => {
    const { state } = started();
    const { state: s, effects } = reduce(wf, state, { type: 'interrupt', reason, at: 9 });
    expect(effects).toEqual([{ type: 'paused', reason }]);
    expect(s.status).toBe('paused');
    expect(s.pauseReason).toBe(reason);
    expect(s.active).toEqual([]);
    expect(s.current).toBe('a');
    expect(s.nodes.a!.status).toBe('pending');
    expect(s.blocked).toEqual([{ nodeId: 'a', token: { packet: state.nodes.a!.input, outcome: 'pass' } }]);
  });

  it('resume after an interrupt runs the step again', () => {
    const { state } = started();
    const interrupted = reduce(wf, state, { type: 'interrupt', reason, at: 9 }).state;
    const resumed = reduce(wf, interrupted, { type: 'resume', at: 10 });
    expect(resumed.state.status).toBe('running');
    expect(runNodes(resumed.effects)).toEqual([expect.objectContaining({ nodeId: 'a' })]);
    const launch = runNodes(resumed.effects)[0]!.launch;
    expect(launch).toBeGreaterThan(1);
    // A late result from before the interrupt is not taken; the new launch's result is.
    expect(reduce(wf, resumed.state, { type: 'node.finished', nodeId: 'a', outcome: 'pass', packet: {}, launch: 1, at: 11 }).state).toEqual(resumed.state);
    const next = reduce(wf, resumed.state, { type: 'node.finished', nodeId: 'a', outcome: 'pass', packet: {}, launch, at: 11 });
    expect(runNodes(next.effects).map((e) => e.nodeId)).toEqual(['b']);
  });

  it('a run a budget paused while its step ran keeps its reason and restarts the step on resume', () => {
    const { state } = started();
    const paused = reduce(wf, state, { type: 'tick', minutes: 11 }).state;
    const { state: s, effects } = reduce(wf, paused, { type: 'interrupt', reason, at: 9 });
    expect(effects).toEqual([]);
    expect(s.pauseReason).toBe(paused.pauseReason);
    expect(s.blocked.map((b) => b.nodeId)).toEqual(['a']);
    const resumed = reduce(wf, s, { type: 'resume', at: 10 });
    expect(runNodes(resumed.effects).map((e) => e.nodeId)).toEqual(['a']);
  });

  it('keeps a gate that waits in a parallel branch active', () => {
    const { state } = run([{ type: 'start', at: 1 }, { type: 'node.finished', nodeId: 's', outcome: 'pass', packet: {}, at: 2 }], parallel);
    expect(state.active.sort()).toEqual(['x', 'y']);
    const s = reduce(parallel, state, { type: 'interrupt', reason, at: 3 }).state;
    expect(s.active).toEqual(['y']);
    expect(s.nodes.y!.status).toBe('waiting');
    expect(s.blocked.map((b) => b.nodeId)).toEqual(['x']);
    const resumed = reduce(parallel, s, { type: 'resume', at: 4 });
    expect(runNodes(resumed.effects).map((e) => e.nodeId)).toEqual(['x']);
    expect(resumed.state.active.sort()).toEqual(['x', 'y']);
  });

  it('changes nothing for a run waiting at a gate only, or one that has ended', () => {
    const atGate = run([{ type: 'start', at: 1 }, { type: 'node.finished', nodeId: 'a', outcome: 'pass', packet: {}, at: 2 }, { type: 'node.finished', nodeId: 'b', outcome: 'pass', packet: {}, at: 3 }]).state;
    expect(atGate.status).toBe('waiting-gate');
    expect(reduce(wf, atGate, { type: 'interrupt', reason, at: 4 })).toEqual({ state: atGate, effects: [] });
    const cancelled = reduce(wf, started().state, { type: 'cancel', at: 4 }).state;
    expect(reduce(wf, cancelled, { type: 'interrupt', reason, at: 5 })).toEqual({ state: cancelled, effects: [] });
  });
});

describe('cancel', () => {
  it('cancels a live run once', () => {
    const { state, effects } = reduce(wf, started().state, { type: 'cancel', at: 3 });
    expect(state.status).toBe('cancelled');
    expect(effects).toEqual([{ type: 'finished', status: 'cancelled' }]);
  });

  it.each(['succeeded', 'failed', 'cancelled'] as const)('is a no-op on a run that %s', (status) => {
    const ended: RunState = { ...started().state, status };
    expect(reduce(wf, ended, { type: 'cancel', at: 3 })).toEqual({ state: ended, effects: [] });
  });
});

describe('runner after a restart (WF-07)', () => {
  it('resuming an interrupted run starts the step again and finishes', async () => {
    const calls: string[] = [];
    const agent: NodeExecutor = {
      type: 'agent',
      async execute(node) {
        calls.push(node.id);
        return { outcome: 'pass', packet: {} };
      },
    };
    const store = new MemoryRunStore();
    // What the host had saved when ADE closed during step a, after recover() interrupted it.
    const saved = reduce(wf, started().state, { type: 'interrupt', reason: 'closed', at: 3 }).state;
    const runner = new WorkflowRunner(wf, 'r', store, [agent], {}, saved);
    await runner.resume();
    expect(calls).toEqual(['a', 'b']);
    expect(runner.current.status).toBe('waiting-gate');
    expect(runner.current.current).toBe('g');
  });
});

describe('runner cancel (WF-16)', () => {
  const twoAgents = parseWorkflow(`
name: pair
nodes:
  - { id: left, type: agent, agent: codex, prompt: left }
  - { id: right, type: agent, agent: codex, prompt: right }
`);

  it('a step waiting its turn never starts, and cancel returns once the running step stops', async () => {
    const calls: string[] = [];
    let running: (() => void) | null = null;
    const agent: NodeExecutor = {
      type: 'agent',
      execute(node, _packet, ctx) {
        calls.push(node.id);
        // Runs until the run is cancelled, as an agent turn does.
        return new Promise((resolve) => {
          const stop = () => resolve({ outcome: 'fail', packet: { summary: 'cancelled' } });
          if (ctx.signal.aborted) stop();
          ctx.signal.addEventListener('abort', stop);
          running = stop;
        });
      },
    };
    const runner = new WorkflowRunner(twoAgents, 'c', new MemoryRunStore(), [agent], {}, undefined, { exclusive: ['agent'] });
    void runner.start();
    await expect.poll(() => running).not.toBeNull();
    expect(calls).toHaveLength(1);
    await runner.cancel();
    expect(runner.current.status).toBe('cancelled');
    // Let any queued work run: the second step must still not start.
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toHaveLength(1);
  });

  it('a gate rejection that ends the run stops the running step and never starts the one waiting its turn', async () => {
    const wf = parseWorkflow(`
name: reject
nodes:
  - { id: left, type: agent, agent: codex, prompt: left }
  - { id: right, type: agent, agent: codex, prompt: right }
  - { id: check, type: gate }
`);
    const calls: string[] = [];
    let aborted = 0;
    const agent: NodeExecutor = {
      type: 'agent',
      execute(node, _packet, ctx) {
        calls.push(node.id);
        return new Promise((resolve) => {
          const stop = () => {
            aborted++;
            resolve({ outcome: 'fail', packet: { summary: 'cancelled' } });
          };
          if (ctx.signal.aborted) stop();
          ctx.signal.addEventListener('abort', stop);
        });
      },
    };
    const runner = new WorkflowRunner(wf, 'g', new MemoryRunStore(), [agent], {}, undefined, { exclusive: ['agent'] });
    void runner.start();
    await expect.poll(() => runner.current.nodes.check!.status).toBe('waiting');
    await expect.poll(() => calls.length).toBe(1);
    // Rejected, and the gate has no fail connection: the whole run stops.
    await runner.decideGate('check', false);
    expect(runner.current.status).toBe('cancelled');
    expect(aborted).toBe(1);
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toHaveLength(1);
  });
});
