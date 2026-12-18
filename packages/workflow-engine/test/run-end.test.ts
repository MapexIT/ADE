import { describe, expect, it } from 'vitest';
import { initialState, parseWorkflow, reduce, type RunEvent, type RunState } from '../src/index.ts';

const play = (wf: ReturnType<typeof parseWorkflow>, events: RunEvent[], s: RunState = initialState(wf)) => events.reduce((st, e) => reduce(wf, st, e).state, s);

// Two parallel branches: `a` works while `g` waits for a decision.
const parallel = parseWorkflow(`
name: parallel
nodes:
  - { id: a, type: agent, agent: codex, prompt: one }
  - { id: g, type: gate }
`);

describe('how a run ends (WF-16, WF-07)', () => {
  it('cancelling stops the steps still at work or waiting', () => {
    const s = play(parallel, [{ type: 'start', at: 1 }, { type: 'cancel', at: 5 }]);
    expect(s.status).toBe('cancelled');
    expect(s.nodes.a).toMatchObject({ status: 'stopped', endedAt: 5 });
    expect(s.nodes.g).toMatchObject({ status: 'stopped', endedAt: 5 });
    expect(s.active).toEqual([]);
  });

  it('a gate rejected with nowhere to go stops the parallel step still at work', () => {
    const s = play(parallel, [{ type: 'start', at: 1 }, { type: 'gate.decided', nodeId: 'g', approved: false, at: 7 }]);
    expect(s.status).toBe('cancelled');
    expect(s.nodes.g?.status).toBe('failed');
    expect(s.nodes.a).toMatchObject({ status: 'stopped', endedAt: 7 });
  });

  it('a run a budget paused that then finishes keeps no pause reason', () => {
    const wf = parseWorkflow(`
name: one
budgets: { minutes: 1 }
nodes:
  - { id: a, type: agent, agent: codex, prompt: one }
`);
    const paused = play(wf, [{ type: 'start', at: 1 }, { type: 'tick', minutes: 2 }]);
    expect(paused.status).toBe('paused');
    expect(paused.pauseReason).not.toBeNull();
    const s = play(wf, [{ type: 'node.finished', nodeId: 'a', outcome: 'pass', packet: {}, launch: 1, at: 9 }], paused);
    expect(s.status).toBe('succeeded');
    expect(s.pauseReason).toBeNull();
  });
});
