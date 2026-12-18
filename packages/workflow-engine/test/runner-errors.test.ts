import { describe, expect, it } from 'vitest';
import { MemoryRunStore, parseWorkflow, WorkflowRunner, type NodeExecutor, type RunState } from '../src/index.ts';

const wf = parseWorkflow(`
name: two gates
nodes:
  - { id: a, type: agent, agent: codex, prompt: one }
  - { id: g, type: gate }
  - { id: b, type: agent, agent: codex, prompt: two }
edges:
  - { from: a, to: g }
  - { from: g, to: b }
`);
const agent = (): NodeExecutor => ({ type: 'agent', execute: async () => ({ outcome: 'pass', packet: {} }) });

describe('the runner queue', () => {
  it('an event that cannot be applied fails only its caller; the next one still runs', async () => {
    const runner = new WorkflowRunner(wf, 'r', new MemoryRunStore(), [agent()]);
    await runner.start();
    expect(runner.current.status).toBe('waiting-gate');
    await expect(runner.decideGate('b', true)).rejects.toThrow('b is not waiting for a decision.');
    await runner.decideGate('g', true);
    expect(runner.current.status).toBe('succeeded');
  });

  it('a step result that cannot be saved goes to onError, and later decisions still work', async () => {
    const store = new MemoryRunStore();
    let failOnce = true;
    const save = store.save.bind(store);
    store.save = (id: string, name: string, s: RunState) => {
      if (failOnce && s.nodes.a?.status === 'passed') {
        failOnce = false;
        throw new Error('disk full');
      }
      save(id, name, s);
    };
    const errors: string[] = [];
    const runner = new WorkflowRunner(wf, 'r', store, [agent()], { onError: (e) => errors.push(e.message) });
    await runner.start();
    expect(errors).toEqual(['disk full']);
    await runner.decideGate('g', true);
    expect(runner.current.status).toBe('succeeded');
  });

  it('abandon stops the step at work and saves nothing more', async () => {
    const store = new MemoryRunStore();
    let aborted = false;
    const slow: NodeExecutor = {
      type: 'agent',
      execute: (_n, _p, ctx) =>
        new Promise((resolve) => {
          ctx.signal.addEventListener('abort', () => {
            aborted = true;
            resolve({ outcome: 'fail', packet: {}, costUsd: 1 });
          });
        }),
    };
    const runner = new WorkflowRunner(wf, 'r', store, [slow]);
    const started = runner.start();
    await new Promise((r) => setTimeout(r, 10));
    const saved = structuredClone(store.load('r'));
    runner.abandon();
    await started;
    expect(aborted).toBe(true);
    expect(store.load('r')).toEqual(saved);
  });
});
