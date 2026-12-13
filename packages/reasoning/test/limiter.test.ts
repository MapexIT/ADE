import { describe, expect, it } from 'vitest';
import type { ReasoningSettings } from '@ade/contracts';
import { AgentLimiter, DEFAULT_SETTINGS, ReasoningCancelled, strategyFor, type StepReport, type Thinker } from '../src/index.ts';

const tick = () => new Promise((r) => setTimeout(r, 0));

/** A thinker whose calls stay open until released, counting how many run at once. */
function heldThinker() {
  let running = 0;
  let peak = 0;
  const open: (() => void)[] = [];
  const thinker: Thinker = {
    think: (prompt, signal) =>
      new Promise<string>((resolve, reject) => {
        running++;
        peak = Math.max(peak, running);
        const done = () => {
          running--;
          resolve(prompt.includes('Rate how well') ? '{"score": 5, "reason": "ok"}' : 'FINAL APPROACH:\nplan');
        };
        open.push(done);
        signal.addEventListener('abort', () => {
          running--;
          reject(new ReasoningCancelled());
        });
      }),
  };
  return {
    thinker,
    get running() {
      return running;
    },
    get peak() {
      return peak;
    },
    /** Finishes every call open now. */
    finishAll: () => open.splice(0).forEach((f) => f()),
  };
}

const settings = (s: Partial<ReasoningSettings>): ReasoningSettings => ({ ...DEFAULT_SETTINGS, ...s });

describe('AgentLimiter (GN-01)', () => {
  it('hands out at most the limit and serves waiters in order', async () => {
    const limiter = new AgentLimiter(() => 2);
    const order: number[] = [];
    const a = await limiter.acquire();
    const b = await limiter.acquire();
    const c = limiter.acquire().then((r) => (order.push(3), r));
    const d = limiter.acquire().then((r) => (order.push(4), r));
    await tick();
    expect(limiter.running).toBe(2);
    expect(limiter.queued).toBe(2);
    a();
    a(); // a second release does nothing
    await tick();
    expect(order).toEqual([3]);
    expect(limiter.running).toBe(2);
    b();
    await tick();
    expect(order).toEqual([3, 4]);
    (await c)();
    (await d)();
    expect(limiter.running).toBe(0);
  });

  it('drops a wait when its run is cancelled, so it never takes a slot', async () => {
    const limiter = new AgentLimiter(() => 1);
    const held = await limiter.acquire();
    const ac = new AbortController();
    const waiting = limiter.acquire(ac.signal);
    ac.abort();
    await expect(waiting).rejects.toBeInstanceOf(ReasoningCancelled);
    expect(limiter.queued).toBe(0);
    held();
    expect(limiter.running).toBe(0);
    await expect(limiter.acquire(ac.signal)).rejects.toBeInstanceOf(ReasoningCancelled);
    expect(limiter.running).toBe(0);
  });

  it('applies a lowered limit to the next start and never takes a slot back', async () => {
    let limit = 3;
    const limiter = new AgentLimiter(() => limit);
    const slots = [await limiter.acquire(), await limiter.acquire(), await limiter.acquire()];
    limit = 1;
    expect(limiter.running).toBe(3);
    let next = false;
    const waiting = limiter.acquire().then((r) => ((next = true), r));
    slots[0]!();
    slots[1]!();
    await tick();
    expect(next).toBe(false);
    slots[2]!();
    await tick();
    expect(next).toBe(true);
    (await waiting)();
  });

  it('starts waiting steps at once when the limit is raised', async () => {
    let limit = 1;
    const limiter = new AgentLimiter(() => limit);
    await limiter.acquire();
    let started = false;
    void limiter.acquire().then(() => (started = true));
    await tick();
    expect(started).toBe(false);
    limit = 2;
    limiter.wake();
    await tick();
    expect(started).toBe(true);
  });

  it('treats a limit below 1 as 1', async () => {
    const limiter = new AgentLimiter(() => 0);
    await limiter.acquire();
    let second = false;
    void limiter.acquire().then(() => (second = true));
    await tick();
    expect(second).toBe(false);
  });

  it('two reasoning runs at once never use more helper agents than the shared limit', async () => {
    const limiter = new AgentLimiter(() => 3);
    const agent = heldThinker();
    const steps: StepReport[] = [];
    const run = (signal: AbortSignal) =>
      strategyFor('foa').run('Fix the parser', settings({ method: 'foa', agents: 4, generations: 1 }), {
        thinker: agent.thinker,
        signal,
        random: () => 0.5,
        concurrency: 20,
        report: (s) => void steps.push(s),
        slot: (sig) => limiter.acquire(sig),
      });
    const one = run(new AbortController().signal);
    const two = run(new AbortController().signal);
    for (let i = 0; i < 200 && (agent.running || limiter.queued); i++) {
      await tick();
      expect(agent.running).toBeLessThanOrEqual(3);
      // A step is reported running only once it has an agent.
      const live = new Set(steps.filter((s) => s.status === 'running').map((s) => s.stepId));
      for (const s of steps) if (s.status !== 'running') live.delete(s.stepId);
      expect(live.size).toBeLessThanOrEqual(3);
      agent.finishAll();
    }
    await Promise.all([one, two]);
    expect(agent.peak).toBe(3);
    expect(limiter.running).toBe(0);
  });

  it('gives slots back when a run fails or is cancelled', async () => {
    const limiter = new AgentLimiter(() => 2);
    const failing: Thinker = { think: async () => Promise.reject(new Error('agent crashed')) };
    const ctx = (thinker: Thinker, signal: AbortSignal) => ({ thinker, signal, random: () => 0.5, concurrency: 20, report: () => undefined, slot: (s: AbortSignal) => limiter.acquire(s) });
    await expect(strategyFor('cot-sc').run('t', settings({ method: 'cot-sc', samples: 5 }), ctx(failing, new AbortController().signal))).rejects.toThrow(/Every reasoning path failed/);
    expect(limiter.running).toBe(0);
    expect(limiter.queued).toBe(0);

    const agent = heldThinker();
    const ac = new AbortController();
    const cancelled = strategyFor('cot-sc').run('t', settings({ method: 'cot-sc', samples: 5 }), ctx(agent.thinker, ac.signal));
    await tick();
    expect(limiter.running).toBe(2);
    expect(limiter.queued).toBe(3);
    ac.abort();
    await expect(cancelled).rejects.toBeInstanceOf(ReasoningCancelled);
    await tick();
    expect(limiter.running).toBe(0);
    expect(limiter.queued).toBe(0);
  });
});
