import { describe, expect, it } from 'vitest';
import { initialState, MemoryRunStore, parseWorkflow, reduce, WorkflowRunner, type NodeExecutor, type RunEvent, type RunState } from '../src/index.ts';

const wf = parseWorkflow(`
name: cost
budgets: { costUsd: 10 }
nodes:
  - { id: a, type: agent, agent: codex, prompt: one }
  - { id: g, type: gate }
edges:
  - { from: a, to: g }
`);
const play = (events: RunEvent[], s: RunState = initialState(wf)) => events.reduce((st, e) => reduce(wf, st, e).state, s);

/** Works until the run stops it, having spent `usd`. */
const spender = (usd: number): NodeExecutor => ({
  type: 'agent',
  execute: (_n, _p, ctx) => new Promise((resolve) => ctx.signal.addEventListener('abort', () => resolve({ outcome: 'fail', packet: {}, costUsd: usd }))),
});

describe('money a stopped step spent still counts (WF-07)', () => {
  it('node.cost adds to what the run cost, even after it ended', () => {
    const running = play([{ type: 'start', at: 1 }, { type: 'node.cost', nodeId: 'a', costUsd: 0.5 }]);
    expect(running.used.costUsd).toBe(0.5);
    const cancelled = play([{ type: 'cancel', at: 2 }, { type: 'node.cost', nodeId: 'a', costUsd: 0.25 }], running);
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.used.costUsd).toBe(0.75);
  });

  it('a result from a launch the run no longer waits for drops its outcome but keeps its cost', () => {
    const s = play([{ type: 'start', at: 1 }, { type: 'node.finished', nodeId: 'a', outcome: 'pass', packet: {}, costUsd: 2, launch: 0, at: 3 }]);
    expect(s.nodes.a?.status).toBe('running');
    expect(s.used.costUsd).toBe(2);
  });

  it('cancelling a run counts what its running step had cost', async () => {
    const store = new MemoryRunStore();
    const runner = new WorkflowRunner(wf, 'r', store, [spender(1.5)]);
    const started = runner.start();
    await new Promise((r) => setTimeout(r, 10));
    await runner.cancel();
    await started;
    expect(runner.current.status).toBe('cancelled');
    expect(runner.current.used.costUsd).toBe(1.5);
    expect(store.load('r')?.used.costUsd).toBe(1.5);
  });

  it('a run ADE closes keeps what its running step had cost', async () => {
    const store = new MemoryRunStore();
    const runner = new WorkflowRunner(wf, 'r', store, [spender(0.75)]);
    void runner.start();
    await new Promise((r) => setTimeout(r, 10));
    await runner.stop();
    expect(store.load('r')?.used.costUsd).toBe(0.75);
  });
});
