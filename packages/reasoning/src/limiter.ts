import { ReasoningCancelled } from './util.ts';

/** Gives a slot back. Calling it more than once does nothing. */
export type ReleaseSlot = () => void;

interface Waiter {
  grant: (release: ReleaseSlot) => void;
}

/**
 * GN-01: one limit on background helper agents shared by every reasoning run, so two runs at once never start more
 * than the limit between them. The limit is read each time a slot could be handed out, so a changed setting applies
 * to the next agent started; lowering it never takes a slot back from an agent already running. Waiters are served
 * in the order they asked, across runs.
 */
export class AgentLimiter {
  private active = 0;
  private readonly waiting: Waiter[] = [];
  private readonly limit: () => number;

  constructor(limit: () => number) {
    this.limit = limit;
  }

  /** Helper agents holding a slot now. */
  get running(): number {
    return this.active;
  }

  /** Steps waiting for a slot. */
  get queued(): number {
    return this.waiting.length;
  }

  /**
   * Waits for a free slot. Rejects with `ReasoningCancelled` when `signal` aborts first (the wait is dropped, so it
   * never takes a slot later).
   */
  acquire(signal?: AbortSignal): Promise<ReleaseSlot> {
    if (signal?.aborted) return Promise.reject(new ReasoningCancelled());
    return new Promise<ReleaseSlot>((resolve, reject) => {
      const onAbort = () => {
        const i = this.waiting.indexOf(waiter);
        if (i >= 0) this.waiting.splice(i, 1);
        reject(new ReasoningCancelled());
      };
      const waiter: Waiter = {
        grant: (release) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(release);
        },
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiting.push(waiter);
      this.pump();
    });
  }

  /** The limit may have been raised: hands free slots to steps already waiting. */
  wake(): void {
    this.pump();
  }

  private max(): number {
    const n = Math.floor(this.limit());
    return Number.isFinite(n) && n >= 1 ? n : 1;
  }

  private pump() {
    while (this.waiting.length && this.active < this.max()) {
      const waiter = this.waiting.shift()!;
      this.active++;
      let released = false;
      waiter.grant(() => {
        if (released) return;
        released = true;
        this.active--;
        this.pump();
      });
    }
  }
}
