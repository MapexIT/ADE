import { describe, expect, it } from 'vitest';
import { DEFAULT_LIMITS, DEFAULT_START_TIMEOUT_SECONDS, Limits, MAX_TURN_MINUTES, MAX_TURNS, parseSetting, readAgentLimit, readLimits, readSetting, readStartTimeout, START_TIMEOUT_SETTING } from '../src/settings.ts';
import { readRemoteReconnect, remoteWaitWords } from '../src/remote.ts';

describe('Limits', () => {
  it('accepts positive whole numbers up to the maximum, and null for no limit', () => {
    expect(Limits.safeParse({ maxTurns: 1, maxTurnMinutes: 1 }).success).toBe(true);
    expect(Limits.safeParse({ maxTurns: MAX_TURNS, maxTurnMinutes: MAX_TURN_MINUTES }).success).toBe(true);
    expect(Limits.safeParse({ maxTurns: null, maxTurnMinutes: null }).success).toBe(true);
  });

  it('refuses 0, negatives, too-large values and non-numbers, and fractions of a turn', () => {
    // Minutes may be a fraction (Settings rounds what is typed); turns are whole.
    expect(Limits.safeParse({ maxTurns: 10, maxTurnMinutes: 1.5 }).success).toBe(true);
    for (const bad of [0, -1, MAX_TURN_MINUTES + 1, Number.NaN, Number.POSITIVE_INFINITY, '', '60', undefined]) {
      expect(Limits.safeParse({ maxTurns: 10, maxTurnMinutes: bad }).success).toBe(false);
    }
    for (const bad of [0, -5, 2.5, MAX_TURNS + 1, '', undefined]) {
      expect(Limits.safeParse({ maxTurns: bad, maxTurnMinutes: 10 }).success).toBe(false);
    }
  });

  it('keeps the longest turn timer within what setTimeout can wait', () => {
    expect(MAX_TURN_MINUTES * 60_000).toBeLessThan(2 ** 31);
  });

  it('reads stored values that do not fit as the defaults', () => {
    expect(readLimits(null)).toEqual(DEFAULT_LIMITS);
    expect(readLimits(undefined)).toEqual(DEFAULT_LIMITS);
    expect(readLimits({ maxTurns: 0, maxTurnMinutes: 60 })).toEqual(DEFAULT_LIMITS);
    expect(readLimits({ maxTurns: 5, maxTurnMinutes: null })).toEqual({ maxTurns: 5, maxTurnMinutes: null });
  });

  it('keeps a stored limit that fits when the other one does not', () => {
    // Settings files from before limits were checked: a cleared field was stored as 0, a typo as a huge number.
    expect(readLimits({ maxTurns: 5, maxTurnMinutes: 10 ** 9 })).toEqual({ maxTurns: 5, maxTurnMinutes: DEFAULT_LIMITS.maxTurnMinutes });
    expect(readLimits({ maxTurns: 0, maxTurnMinutes: 120 })).toEqual({ maxTurns: DEFAULT_LIMITS.maxTurns, maxTurnMinutes: 120 });
    expect(readLimits({ maxTurns: null, maxTurnMinutes: 0 })).toEqual({ maxTurns: null, maxTurnMinutes: DEFAULT_LIMITS.maxTurnMinutes });
    expect(readLimits({ maxTurns: 20 })).toEqual({ maxTurns: 20, maxTurnMinutes: DEFAULT_LIMITS.maxTurnMinutes });
    expect(readLimits('60')).toEqual(DEFAULT_LIMITS);
  });
});

describe('parseSetting', () => {
  it('checks the keys the host trusts', () => {
    expect(parseSetting('limits', { maxTurns: 0, maxTurnMinutes: 60 }).ok).toBe(false);
    expect(parseSetting('limits', { maxTurns: 3, maxTurnMinutes: 60 })).toEqual({ ok: true, value: { maxTurns: 3, maxTurnMinutes: 60 } });
    expect(parseSetting('concurrencyCap', 0).ok).toBe(false);
    expect(parseSetting('concurrencyCap', null).ok).toBe(false);
    expect(parseSetting('concurrencyCap', 4).ok).toBe(true);
    expect(parseSetting('app.keepRunningInBackground', 'no').ok).toBe(false);
    expect(parseSetting('app.keepRunningInBackground', false)).toEqual({ ok: true, value: false });
  });

  it('fills defaults for object settings', () => {
    expect(parseSetting('loops', {})).toEqual({ ok: true, value: { enabled: true, stopTurn: false } });
  });

  it('leaves other keys free-form', () => {
    expect(parseSetting('lastWorkspaceId', 'abc')).toEqual({ ok: true, value: 'abc' });
    expect(parseSetting('toString', 1)).toEqual({ ok: true, value: 1 });
  });
});

describe('agent limits (PL-02, GN-01)', () => {
  it('takes 1 to 20 sessions at once, so values stored under the old maximum of 10 still fit', () => {
    for (const ok of [1, 3, 10, 20]) expect(parseSetting('concurrencyCap', ok)).toEqual({ ok: true, value: ok });
    for (const bad of [0, 21, 2.5, '3', null, Number.NaN]) expect(parseSetting('concurrencyCap', bad).ok).toBe(false);
  });

  it('takes 1 to 20 background agents for reasoning methods', () => {
    for (const ok of [1, 3, 20]) expect(parseSetting('reasoning.maxConcurrentAgents', ok)).toEqual({ ok: true, value: ok });
    for (const bad of [0, -1, 21, 1.5, '3', null, undefined, Number.POSITIVE_INFINITY]) expect(parseSetting('reasoning.maxConcurrentAgents', bad).ok).toBe(false);
  });

  it('reads a stored limit that does not fit as the default', () => {
    expect(readAgentLimit(undefined, 20, 3)).toBe(3);
    expect(readAgentLimit(0, 20, 3)).toBe(3);
    expect(readAgentLimit(21, 20, 3)).toBe(3);
    expect(readAgentLimit(2.5, 20, 3)).toBe(3);
    expect(readAgentLimit(7, 20, 3)).toBe(7);
  });
});

describe('remote reconnect settings (HI-17)', () => {
  it('takes a maximum wait from 5 s to 1 h in whole seconds, and a reconnect toggle', () => {
    expect(parseSetting('remote.maxBackoffSeconds', 300)).toEqual({ ok: true, value: 300 });
    expect(parseSetting('remote.maxBackoffSeconds', 5)).toEqual({ ok: true, value: 5 });
    expect(parseSetting('remote.maxBackoffSeconds', 3600)).toEqual({ ok: true, value: 3600 });
    for (const bad of [4, 3601, 1.5, '300', null, Number.NaN]) expect(parseSetting('remote.maxBackoffSeconds', bad).ok).toBe(false);
    expect(parseSetting('remote.autoReconnect', false)).toEqual({ ok: true, value: false });
    expect(parseSetting('remote.autoReconnect', 'no').ok).toBe(false);
  });

  it('reads stored values with the defaults for anything that does not fit', () => {
    expect(readRemoteReconnect(undefined, undefined)).toEqual({ maxBackoffSeconds: 300, autoReconnect: true });
    expect(readRemoteReconnect(60, false)).toEqual({ maxBackoffSeconds: 60, autoReconnect: false });
    expect(readRemoteReconnect(1, 'x')).toEqual({ maxBackoffSeconds: 300, autoReconnect: true });
  });

  it('says a wait in words', () => {
    expect([0, 400, 1000, 1100, 45_000, 60_000, 80_000, 300_000, 3_600_000, 3_661_000].map(remoteWaitWords)).toEqual([
      '0 s', '1 s', '1 s', '1 s', '45 s', '1 min', '1 min 20 s', '5 min', '1 h', '1 h 1 min 1 s',
    ]);
  });
});

describe('agent start timeout', () => {
  it('takes 0 (off) or whole seconds from 30 to 1800, under sessions.startTimeoutSeconds', () => {
    expect(START_TIMEOUT_SETTING).toBe('sessions.startTimeoutSeconds');
    for (const ok of [0, 30, 180, 1800]) expect(parseSetting(START_TIMEOUT_SETTING, ok)).toEqual({ ok: true, value: ok });
    for (const bad of [1, 29, 1801, 60.5, -30, '180', null, Number.NaN]) expect(parseSetting(START_TIMEOUT_SETTING, bad).ok).toBe(false);
    const refused = parseSetting(START_TIMEOUT_SETTING, 10);
    expect(refused.ok ? '' : refused.message).toMatch(/0 for no limit, or from 30 to 1800 seconds/);
  });

  it('reads 3 minutes by default, and for anything stored that does not fit', () => {
    expect(DEFAULT_START_TIMEOUT_SECONDS).toBe(180);
    expect(readStartTimeout(undefined)).toBe(180);
    expect(readStartTimeout(5)).toBe(180);
    expect(readStartTimeout(0)).toBe(0);
    expect(readStartTimeout(45)).toBe(45);
  });
});

describe('readSetting', () => {
  it('uses a stored value only when it fits the key, as the Settings dialog shows it', () => {
    expect(readSetting('concurrencyCap', 4, 3)).toBe(4);
    for (const bad of [2.5, 25, 0, '5', null, 'abc']) expect(readSetting('concurrencyCap', bad, 3)).toBe(3);
    expect(readSetting('sandbox.byDefault', false, true)).toBe(false);
    for (const bad of [null, 'false', 0]) expect(readSetting('sandbox.byDefault', bad, true)).toBe(true);
    for (const bad of ['yes', 1, null]) expect(readSetting('connectors.shareWithAgents', bad, false)).toBe(false);
    expect(readSetting('connectors.shareWithAgents', true, false)).toBe(true);
  });

  it('passes other keys through, with the fallback for nothing stored', () => {
    expect(readSetting('runner.forAgents', null, true)).toBe(true);
    expect(readSetting('runner.forAgents', false, true)).toBe(false);
  });
});
