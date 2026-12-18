import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

class FakeChild extends EventEmitter {
  static all: FakeChild[] = [];
  readonly pid = 1000 + FakeChild.all.length;
  readonly posted: unknown[] = [];
  killed = false;
  stdout = null;
  stderr = null;
  constructor() {
    super();
    FakeChild.all.push(this);
  }
  postMessage(m: unknown) {
    this.posted.push(m);
  }
  kill() {
    this.killed = true;
    this.emit('exit', 1);
  }
}

vi.mock('electron', () => ({
  utilityProcess: { fork: () => new FakeChild() },
  MessageChannelMain: class {},
}));

const { ProcessSupervisor } = await import('../src/main/supervisor.ts');

describe('ProcessSupervisor.restart (hunt 7)', () => {
  it('asks the process to shut down gracefully, waits for it, then starts a new one', async () => {
    const statuses: string[] = [];
    const crashes: number[] = [];
    const sup = new ProcessSupervisor({ name: 'host', entry: 'x.js', env: {}, onStatus: (s) => statuses.push(s), onCrash: (c) => crashes.push(c) });
    sup.start();
    const first = FakeChild.all.at(-1)!;
    const done = sup.restart();
    await Promise.resolve();
    expect(first.posted).toEqual([{ type: 'shutdown' }]);
    expect(first.killed).toBe(false);
    expect(FakeChild.all.at(-1)).toBe(first);
    // The host ends its agents, then exits by itself.
    first.emit('exit', 0);
    await done;
    expect(FakeChild.all.at(-1)).not.toBe(first);
    expect(sup.pid).toBe(FakeChild.all.at(-1)!.pid);
    expect(statuses).toEqual(['restarting']);
    expect(crashes).toEqual([]);
  });

  it('kills a process that does not stop within the timeout, then starts a new one', async () => {
    vi.useFakeTimers();
    try {
      const sup = new ProcessSupervisor({ name: 'pty', entry: 'x.js', env: {}, onStatus: () => undefined });
      sup.start();
      const first = FakeChild.all.at(-1)!;
      const done = sup.restart();
      await vi.advanceTimersByTimeAsync(12_000);
      await done;
      expect(first.killed).toBe(true);
      expect(FakeChild.all.at(-1)).not.toBe(first);
    } finally {
      vi.useRealTimers();
    }
  });
});
