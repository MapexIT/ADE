import { describe, expect, it } from 'vitest';
import { MemoryRunStore, Workflow, WorkflowRunner, type NodeExecutor } from '../src/index.ts';

/** `b` builds, `t` checks and always fails; `r` is the loop step. */
async function repeats(loops: number, loopFirst: boolean) {
  const loop = { id: 'r', type: 'loop', max: 9 };
  const steps = [
    { id: 'b', type: 'command', run: ['build'] },
    { id: 't', type: 'command', run: ['check'] },
  ];
  // The order the steps are written in decides which edge closes the cycle, and so where the run begins.
  const nodes = loopFirst ? [loop, ...steps] : [...steps, loop];
  const edges = loopFirst
    ? [{ from: 'r', to: 'b' }, { from: 'b', to: 't' }, { from: 't', to: 'r', when: 'fail' }]
    : [{ from: 'b', to: 't' }, { from: 't', to: 'r', when: 'fail' }, { from: 'r', to: 'b' }];
  const wf = Workflow.parse({ name: 'loops', budgets: { loops }, nodes, edges });
  const calls: string[] = [];
  const ex: NodeExecutor = {
    type: 'command',
    async execute(n) {
      calls.push(n.id);
      return { outcome: n.id === 't' ? 'fail' : 'pass', packet: {} };
    },
  };
  const runner = new WorkflowRunner(wf, 'run', new MemoryRunStore(), [ex]);
  await runner.start();
  expect(runner.current.status).toBe('paused');
  expect(runner.current.pauseReason).toBe(`The run looped more than ${loops} times.`);
  return calls.filter((c) => c === 'b').length - 1;
}

describe('the run-wide loops budget (WF-07)', () => {
  it.each([1, 2, 3])('allows %i repeats when the loop step comes after the check', async (n) => {
    expect(await repeats(n, false)).toBe(n);
  });

  it.each([1, 2, 3])('allows %i repeats when the run reaches the loop step before its cycle', async (n) => {
    expect(await repeats(n, true)).toBe(n);
  });
});
