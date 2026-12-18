import { describe, expect, it } from 'vitest';
import { MemoryRunStore, parseWorkflow, WorkflowRunner, type ExecutionContext, type NodeExecutor, type NodeResult } from '../src/index.ts';

const wf = parseWorkflow(`
name: stale
budgets: { minutes: 1 }
nodes:
  - { id: a, type: agent, agent: codex, prompt: one }
  - { id: g, type: gate }
edges:
  - { from: a, to: g }
`);

const tick = () => new Promise((r) => setTimeout(r, 10));

describe('an execution the run no longer waits for (WF-08)', () => {
  it('knows it is stale once its step is retried', async () => {
    const runs: { ctx: ExecutionContext; done: (r: NodeResult) => void }[] = [];
    const held: NodeExecutor = { type: 'agent', execute: (_n, _p, ctx) => new Promise((done) => runs.push({ ctx, done })) };
    const runner = new WorkflowRunner(wf, 'r', new MemoryRunStore(), [held]);
    void runner.start();
    await tick();
    // A budget pauses the run while the step still works; the user retries it.
    void runner.tick(2);
    await tick();
    expect(runner.current.status).toBe('paused');
    void runner.retryFrom('a');
    await tick();
    expect(runs).toHaveLength(2);
    expect(runs[0]!.ctx.isCurrent()).toBe(false);
    expect(runs[1]!.ctx.isCurrent()).toBe(true);
    runs[0]!.done({ outcome: 'pass', packet: { summary: 'old' } });
    runs[1]!.done({ outcome: 'pass', packet: { summary: 'new' } });
    await tick();
    expect(runner.current.nodes.a?.output?.summary).toBe('new');
  });
});
