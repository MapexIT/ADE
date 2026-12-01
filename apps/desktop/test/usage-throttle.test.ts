import { describe, expect, it } from 'vitest';
import { UsageThrottle, type ThrottleTimers } from '../src/host/usage-throttle.ts';

/** A hand-driven clock: `advance` runs timers that fall due, in order. */
function fakeTimers() {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const api: ThrottleTimers = {
    now: () => now,
    setTimeout: (fn, ms) => {
      const id = next++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (h) => void timers.delete(h as number),
  };
  const advance = (ms: number) => {
    const target = now + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].fn();
    }
    now = target;
  };
  return { api, advance, pending: () => timers.size };
}

type U = { sessionId: string; v: number };

describe('usage throttle (WA-14)', () => {
  it('sends the first report at once and at most one a second after it, the newest winning', () => {
    const t = fakeTimers();
    const out: U[] = [];
    const th = new UsageThrottle<U>((u) => out.push(u), 1000, t.api);
    th.push({ sessionId: 'a', v: 1 });
    expect(out.map((u) => u.v)).toEqual([1]);
    t.advance(100);
    th.push({ sessionId: 'a', v: 2 });
    t.advance(100);
    th.push({ sessionId: 'a', v: 3 });
    expect(out.map((u) => u.v)).toEqual([1]);
    t.advance(799);
    expect(out.map((u) => u.v)).toEqual([1]);
    t.advance(1);
    expect(out.map((u) => u.v)).toEqual([1, 3]);
    // The next one within a second of that waits too.
    th.push({ sessionId: 'a', v: 4 });
    expect(out.map((u) => u.v)).toEqual([1, 3]);
    t.advance(1000);
    expect(out.map((u) => u.v)).toEqual([1, 3, 4]);
    t.advance(5000);
    th.push({ sessionId: 'a', v: 5 });
    expect(out.map((u) => u.v)).toEqual([1, 3, 4, 5]);
  });

  it('sessions do not delay each other', () => {
    const t = fakeTimers();
    const out: U[] = [];
    const th = new UsageThrottle<U>((u) => out.push(u), 1000, t.api);
    th.push({ sessionId: 'a', v: 1 });
    th.push({ sessionId: 'b', v: 1 });
    th.push({ sessionId: 'a', v: 2 });
    th.push({ sessionId: 'c', v: 1 });
    expect(out.map((u) => `${u.sessionId}${u.v}`)).toEqual(['a1', 'b1', 'c1']);
    t.advance(1000);
    expect(out.map((u) => `${u.sessionId}${u.v}`)).toEqual(['a1', 'b1', 'c1', 'a2']);
  });

  it('dispose drops waiting reports', () => {
    const t = fakeTimers();
    const out: U[] = [];
    const th = new UsageThrottle<U>((u) => out.push(u), 1000, t.api);
    th.push({ sessionId: 'a', v: 1 });
    th.push({ sessionId: 'a', v: 2 });
    th.dispose();
    expect(t.pending()).toBe(0);
    t.advance(2000);
    expect(out).toHaveLength(1);
  });
});
