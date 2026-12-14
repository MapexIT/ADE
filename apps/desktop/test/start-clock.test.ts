import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startClock, StartTimeoutError, startTimeoutWords } from '../src/host/session-service.ts';

/** The agent start timeout: its clock and its words. */

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('startClock', () => {
  it('fires once the limit has run', () => {
    const fired = vi.fn();
    startClock(1000, () => false, fired);
    vi.advanceTimersByTime(900);
    expect(fired).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(fired).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5000);
    expect(fired).toHaveBeenCalledTimes(1);
  });

  it('does not run while ADE installs the agent', () => {
    const fired = vi.fn();
    let installing = true;
    startClock(1000, () => installing, fired);
    vi.advanceTimersByTime(10_000);
    expect(fired).not.toHaveBeenCalled();
    installing = false;
    vi.advanceTimersByTime(1100);
    expect(fired).toHaveBeenCalledTimes(1);
  });

  it('stops when told to', () => {
    const fired = vi.fn();
    const stop = startClock(1000, () => false, fired);
    vi.advanceTimersByTime(500);
    stop();
    vi.advanceTimersByTime(5000);
    expect(fired).not.toHaveBeenCalled();
  });

  it('leaves a long gap between ticks out (the computer slept)', () => {
    const fired = vi.fn();
    startClock(60_000, () => false, fired);
    vi.setSystemTime(Date.now() + 3_600_000);
    vi.advanceTimersByTime(250);
    expect(fired).not.toHaveBeenCalled();
  });
});

describe('startTimeoutWords', () => {
  it('says the limit in minutes and seconds', () => {
    expect(startTimeoutWords(180_000)).toBe('3 min');
    expect(startTimeoutWords(30_000)).toBe('30 s');
    expect(startTimeoutWords(90_000)).toBe('1 min 30 s');
    expect(startTimeoutWords(1_800_000)).toBe('30 min');
    expect(new StartTimeoutError(180_000).message).toBe('The agent did not start within 3 min.');
  });
});
