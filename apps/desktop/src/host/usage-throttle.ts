/**
 * WA-14: passes each session's usage reports on at most once per `intervalMs`, trailing edge: the first report goes
 * out at once, later ones within the interval wait and only the newest of them is sent when it ends. Sessions do
 * not delay each other. Timer functions are injected so tests can drive time.
 */
export interface ThrottleTimers {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const realTimers: ThrottleTimers = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export class UsageThrottle<T extends { sessionId: string }> {
  private readonly last = new Map<string, number>();
  private readonly pending = new Map<string, { value: T; timer: unknown }>();

  constructor(
    private readonly publish: (value: T) => void,
    private readonly intervalMs = 1000,
    private readonly timers: ThrottleTimers = realTimers,
  ) {}

  push(value: T): void {
    const id = value.sessionId;
    const waiting = this.pending.get(id);
    if (waiting) {
      waiting.value = value;
      return;
    }
    const now = this.timers.now();
    const since = now - (this.last.get(id) ?? -Infinity);
    if (since >= this.intervalMs) {
      this.send(value);
      return;
    }
    const entry: { value: T; timer: unknown } = { value, timer: null };
    entry.timer = this.timers.setTimeout(() => {
      this.pending.delete(id);
      this.send(entry.value);
    }, this.intervalMs - since);
    this.pending.set(id, entry);
  }

  private send(value: T) {
    this.last.set(value.sessionId, this.timers.now());
    this.publish(value);
  }

  /** Drops waiting reports and their timers. */
  dispose(): void {
    for (const { timer } of this.pending.values()) this.timers.clearTimeout(timer);
    this.pending.clear();
    this.last.clear();
  }
}
