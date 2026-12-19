import { describe, expect, it } from 'vitest';
import {
  backoffMs,
  classifySshFailure,
  connectionStep,
  connectionWords,
  DEFAULT_MAX_BACKOFF_MS,
  type ConnectionEvent,
  type ConnectionState,
  type ReconnectOptions,
} from '../src/reconnect.ts';

const WAITING: ConnectionState = { kind: 'waiting', attempt: 2, delayMs: 1000, reason: 'Connection refused', wasConnected: true };
const STATES: [string, ConnectionState][] = [
  ['idle', { kind: 'idle' }],
  ['connecting', { kind: 'connecting', attempt: 1 }],
  ['connected', { kind: 'connected' }],
  ['waiting', WAITING],
  ['failed', { kind: 'failed', reason: 'ssh could not sign in without a prompt.', action: 'sign-in' }],
  ['disconnected', { kind: 'disconnected' }],
];
const EVENTS: [string, ConnectionEvent][] = [
  ['want', { type: 'want' }],
  ['opened', { type: 'opened' }],
  ['failed', { type: 'failed', reason: 'Connection refused', fatal: null }],
  ['failed-fatal', { type: 'failed', reason: 'Host key', fatal: 'trust-host' }],
  ['dropped', { type: 'dropped', reason: 'Connection reset' }],
  ['timer', { type: 'timer' }],
  ['connect', { type: 'connect' }],
  ['reconnect', { type: 'reconnect' }],
  ['disconnect', { type: 'disconnect' }],
  ['settings', { type: 'settings' }],
  ['close', { type: 'close' }],
];

type Row = Record<string, [string, string[]]>;
const STOP_CLOSE = ['cancel-timer', 'stop:close'];
const STOP_USER = ['cancel-timer', 'stop:disconnect'];

/** The expected next state kind and effects for every state and event (automatic reconnect on), written out by hand. */
const TABLE: Record<string, Row> = {
  idle: {
    want: ['connecting', ['start']], opened: ['idle', []], failed: ['idle', []], 'failed-fatal': ['idle', []], dropped: ['idle', []], timer: ['idle', []],
    connect: ['connecting', ['start']], reconnect: ['connecting', ['start']], disconnect: ['disconnected', []], settings: ['idle', []], close: ['idle', []],
  },
  connecting: {
    want: ['connecting', []], opened: ['connected', []], failed: ['waiting', ['schedule']], 'failed-fatal': ['failed', []], dropped: ['waiting', ['schedule']], timer: ['connecting', []],
    connect: ['connecting', []], reconnect: ['connecting', []], disconnect: ['disconnected', STOP_USER], settings: ['connecting', []], close: ['idle', STOP_CLOSE],
  },
  connected: {
    want: ['connected', []], opened: ['connected', []], failed: ['connected', []], 'failed-fatal': ['connected', []], dropped: ['waiting', ['schedule']], timer: ['connected', []],
    connect: ['connected', []], reconnect: ['connecting', ['stop:reconnect', 'start']], disconnect: ['disconnected', STOP_USER], settings: ['connected', []], close: ['idle', STOP_CLOSE],
  },
  waiting: {
    want: ['waiting', []], opened: ['waiting', []], failed: ['waiting', []], 'failed-fatal': ['waiting', []], dropped: ['waiting', []], timer: ['connecting', ['start']],
    connect: ['connecting', ['cancel-timer', 'start']], reconnect: ['connecting', ['cancel-timer', 'start']], disconnect: ['disconnected', STOP_USER], settings: ['waiting', []], close: ['idle', STOP_CLOSE],
  },
  failed: {
    want: ['failed', []], opened: ['failed', []], failed: ['failed', []], 'failed-fatal': ['failed', []], dropped: ['failed', []], timer: ['failed', []],
    connect: ['connecting', ['start']], reconnect: ['connecting', ['start']], disconnect: ['disconnected', STOP_USER], settings: ['failed', []], close: ['idle', STOP_CLOSE],
  },
  disconnected: {
    want: ['disconnected', []], opened: ['disconnected', []], failed: ['disconnected', []], 'failed-fatal': ['disconnected', []], dropped: ['disconnected', []], timer: ['disconnected', []],
    connect: ['connecting', ['start']], reconnect: ['connecting', ['start']], disconnect: ['disconnected', []], settings: ['disconnected', []], close: ['idle', STOP_CLOSE],
  },
};

const effectKey = (e: ReturnType<typeof connectionStep>['effects'][number]) => (e.type === 'stop' ? `stop:${e.why}` : e.type);

describe('connectionStep (HI-17)', () => {
  for (const [sk, s] of STATES) {
    for (const [ek, e] of EVENTS) {
      it(`${sk} + ${ek}`, () => {
        const [kind, effects] = TABLE[sk]![ek]!;
        const next = connectionStep(s, e);
        expect(next.state.kind).toBe(kind);
        expect(next.effects.map(effectKey)).toEqual(effects);
        // An event that does not apply leaves the very same state object.
        if (!effects.length && kind === s.kind && !(s.kind === 'connecting' && e.type === 'opened')) expect(next.state).toBe(s);
      });
    }
  }

  it('backs off exponentially from 1 s up to the 5 minute default, then keeps retrying at the cap with no attempt limit', () => {
    let state: ConnectionState = connectionStep({ kind: 'idle' }, { type: 'want' }).state;
    const delays: number[] = [];
    for (let i = 0; i < 40; i++) {
      state = connectionStep(state, { type: 'failed', reason: 'Connection refused', fatal: null }).state;
      expect(state.kind).toBe('waiting');
      if (state.kind !== 'waiting') return;
      delays.push(state.delayMs);
      state = connectionStep(state, { type: 'timer' }).state;
      expect(state.kind).toBe('connecting');
    }
    expect(delays.slice(0, 10)).toEqual([1000, 2000, 4000, 8000, 16000, 32000, 64000, 128000, 256000, 300000]);
    expect(delays.slice(9).every((d) => d === DEFAULT_MAX_BACKOFF_MS)).toBe(true);
    expect(state).toEqual({ kind: 'connecting', attempt: 41 });
  });

  it('holds the delay at a configured maximum', () => {
    const opts: ReconnectOptions = { maxBackoffMs: 10_000, autoReconnect: true };
    expect([1, 2, 3, 4, 5, 6, 99, 10_000].map((a) => backoffMs(a, opts.maxBackoffMs))).toEqual([1000, 2000, 4000, 8000, 10000, 10000, 10000, 10000]);
    const r = connectionStep({ kind: 'connecting', attempt: 7 }, { type: 'failed', reason: 'Timed out', fatal: null }, opts);
    expect(r.state).toEqual({ kind: 'waiting', attempt: 8, delayMs: 10_000, reason: 'Timed out', wasConnected: false });
    expect(r.effects).toEqual([{ type: 'schedule', delayMs: 10_000 }]);
  });

  it('adds up to 10% jitter from the injected randomness, never past the cap or under 1 s', () => {
    expect(backoffMs(3, 300_000, 0.5)).toBe(4000);
    expect(backoffMs(3, 300_000, 0)).toBe(3600);
    expect(backoffMs(3, 300_000, 1)).toBe(4400);
    expect(backoffMs(1, 300_000, 0)).toBe(1000);
    expect(backoffMs(20, 300_000, 1)).toBe(300_000);
    expect(backoffMs(20, 300_000, 0)).toBe(270_000);
    expect(backoffMs(0)).toBe(1000);
    expect(backoffMs(3, 300_000, Number.NaN)).toBe(4000);
    const r = connectionStep({ kind: 'connected' }, { type: 'dropped', reason: 'Broken pipe' }, { maxBackoffMs: 300_000, autoReconnect: true, random: () => 0 });
    expect(r.state).toMatchObject({ kind: 'waiting', delayMs: 1000 });
  });

  it('a drop of an open connection says so and starts a fresh run of retries', () => {
    const r = connectionStep({ kind: 'connected' }, { type: 'dropped', reason: 'Broken pipe' });
    expect(r.state).toEqual({ kind: 'waiting', attempt: 1, delayMs: 1000, reason: 'Broken pipe', wasConnected: true, afterDrop: true });
    expect(connectionWords(r.state, 'devbox')).toBe('Connection lost — reconnecting in 1 s (attempt 1). Broken pipe');
  });

  it('after a drop the waits double too: 1 s, 2 s, 4 s, not 1 s twice', () => {
    let state: ConnectionState = { kind: 'connected' };
    const delays: number[] = [];
    let r = connectionStep(state, { type: 'dropped', reason: 'Broken pipe' });
    state = r.state;
    for (let i = 0; i < 4; i++) {
      if (state.kind === 'waiting') delays.push(state.delayMs);
      state = connectionStep(state, { type: 'timer' }).state;
      r = connectionStep(state, { type: 'failed', reason: 'Refused', fatal: null });
      state = r.state;
    }
    if (state.kind === 'waiting') delays.push(state.delayMs);
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16000]);
    // The attempts are still counted from 1 for the words.
    expect(state).toMatchObject({ kind: 'waiting', attempt: 5, wasConnected: false });
  });

  it('fatal failures still stop and ask, whatever the settings', () => {
    for (const fatal of ['trust-host', 'sign-in', 'install-node', 'update-node', 'check-host'] as const) {
      const r = connectionStep({ kind: 'connecting', attempt: 3 }, { type: 'failed', reason: 'x', fatal });
      expect(r.state).toEqual({ kind: 'failed', reason: 'x', action: fatal });
      expect(r.effects).toEqual([]);
    }
  });

  it('with automatic reconnect off, a failure or a drop stops and asks instead of waiting', () => {
    const off: ReconnectOptions = { maxBackoffMs: 300_000, autoReconnect: false };
    expect(connectionStep({ kind: 'connecting', attempt: 1 }, { type: 'failed', reason: 'Refused', fatal: null }, off)).toEqual({ state: { kind: 'failed', reason: 'Refused', action: 'retry' }, effects: [] });
    expect(connectionStep({ kind: 'connected' }, { type: 'dropped', reason: 'Reset' }, off)).toEqual({ state: { kind: 'failed', reason: 'Reset', action: 'retry' }, effects: [] });
  });

  it('a manual disconnect suppresses automatic retries until Connect or Reconnect now', () => {
    let state = connectionStep({ kind: 'connected' }, { type: 'disconnect' }).state;
    expect(state).toEqual({ kind: 'disconnected' });
    for (const e of [{ type: 'want' }, { type: 'timer' }, { type: 'dropped', reason: 'x' }, { type: 'failed', reason: 'x', fatal: null }, { type: 'settings' }] as ConnectionEvent[]) {
      const r = connectionStep(state, e);
      expect(r.state).toBe(state);
      expect(r.effects).toEqual([]);
    }
    state = connectionStep(state, { type: 'connect' }).state;
    expect(state).toEqual({ kind: 'connecting', attempt: 1 });
    // Disconnect while waiting cancels the pending attempt.
    expect(connectionStep(WAITING, { type: 'disconnect' }).effects).toEqual([{ type: 'cancel-timer' }, { type: 'stop', why: 'disconnect' }]);
  });

  it('Connect and Reconnect now reach connecting from every state that is not already connecting', () => {
    for (const [, s] of STATES) {
      for (const type of ['connect', 'reconnect'] as const) {
        const next = connectionStep(s, { type }).state;
        if (s.kind === 'connected' && type === 'connect') expect(next).toBe(s);
        else expect(next.kind).toBe('connecting');
      }
    }
    // Reconnect now while waiting keeps the attempt count; from failed or disconnected it starts a fresh run.
    expect(connectionStep(WAITING, { type: 'reconnect' }).state).toEqual({ kind: 'connecting', attempt: 2 });
    expect(connectionStep({ kind: 'failed', reason: 'x', action: 'retry' }, { type: 'reconnect' }).state).toEqual({ kind: 'connecting', attempt: 1 });
  });

  it('a settings change shortens a wait past the new maximum and applies to the next wait', () => {
    const long: ConnectionState = { kind: 'waiting', attempt: 12, delayMs: 300_000, reason: 'Refused', wasConnected: false };
    const opts: ReconnectOptions = { maxBackoffMs: 30_000, autoReconnect: true };
    expect(connectionStep(long, { type: 'settings' }, opts)).toEqual({ state: { ...long, delayMs: 30_000 }, effects: [{ type: 'schedule', delayMs: 30_000 }] });
    // A wait already shorter than the maximum is left as it is.
    const short: ConnectionState = { ...long, delayMs: 4000 };
    expect(connectionStep(short, { type: 'settings' }, opts).state).toBe(short);
    // Hunt 7: the time already waited counts: 10 s left of 300 s stays 10 s, not 30 s from now.
    expect(connectionStep(long, { type: 'settings', remainingMs: 10_000 }, opts)).toEqual({ state: long, effects: [] });
    expect(connectionStep(long, { type: 'settings', remainingMs: 30_000 }, opts)).toEqual({ state: long, effects: [] });
    expect(connectionStep(long, { type: 'settings', remainingMs: 200_000 }, opts)).toEqual({ state: { ...long, delayMs: 30_000 }, effects: [{ type: 'schedule', delayMs: 30_000 }] });
    expect(connectionStep(long, { type: 'settings', remainingMs: -5 }, opts).effects).toEqual([]);
    // The next wait uses the new maximum.
    expect(connectionStep({ kind: 'connecting', attempt: 12 }, { type: 'failed', reason: 'Refused', fatal: null }, opts).state).toMatchObject({ delayMs: 30_000 });
    // Turning automatic reconnect off while waiting stops the wait and asks.
    expect(connectionStep(long, { type: 'settings' }, { maxBackoffMs: 300_000, autoReconnect: false })).toEqual({
      state: { kind: 'failed', reason: 'Refused', action: 'retry' },
      effects: [{ type: 'cancel-timer' }],
    });
  });

  it('says every state in words', () => {
    expect(connectionWords({ kind: 'idle' }, 'devbox')).toBe('Not connected to devbox');
    expect(connectionWords({ kind: 'connecting', attempt: 1 }, 'devbox')).toBe('Connecting to devbox');
    expect(connectionWords({ kind: 'connecting', attempt: 3 }, 'devbox')).toBe('Reconnecting to devbox (attempt 3)');
    expect(connectionWords({ kind: 'connected' }, 'devbox')).toBe('Connected to devbox');
    expect(connectionWords({ kind: 'waiting', attempt: 5, delayMs: 80_000, reason: 'Refused.', wasConnected: false }, 'devbox')).toBe('Could not connect — reconnecting in 1 min 20 s (attempt 5). Refused.');
    expect(connectionWords({ kind: 'disconnected' }, 'devbox')).toBe('Disconnected from devbox by you. ADE does not reconnect until you press Connect.');
    expect(connectionWords({ kind: 'failed', reason: 'ssh does not know this host key yet.', action: 'trust-host' }, 'devbox')).toMatch(/^Could not connect to devbox\. ssh does not know this host key yet\. Press Sign in/);
    expect(connectionWords({ kind: 'failed', reason: 'ssh could not sign in without asking you.', action: 'sign-in' }, 'devbox')).toMatch(/^Needs your password: devbox asks you to sign in\. ssh could not sign in without asking you\. Press Sign in/);
    expect(connectionWords({ kind: 'failed', reason: 'x.', action: 'host-changed' }, 'devbox')).toMatch(/ADE never accepts a changed host key/);
    expect(connectionWords({ kind: 'failed', reason: 'Refused.', action: 'retry' }, 'devbox')).toBe('Could not connect to devbox. Refused. Automatic reconnect is off. Try again when the machine is reachable.');
  });
});

describe('classifySshFailure (HI-17)', () => {
  it('tells what needs the user from what can be retried', () => {
    expect(classifySshFailure('Host key verification failed.\r\n').fatal).toBe('trust-host');
    expect(classifySshFailure('@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@\nHost key verification failed.').fatal).toBe('host-changed');
    expect(classifySshFailure('Host key for devbox has changed and you have requested strict checking.').fatal).toBe('host-changed');
    expect(classifySshFailure('me@devbox: Permission denied (publickey,password).')).toEqual({ reason: 'ssh could not sign in without asking you.', fatal: 'sign-in' });
    expect(classifySshFailure('me@devbox: Permission denied (publickey,password).', true)).toEqual({ reason: 'The server did not accept the sign-in.', fatal: 'sign-in' });
    expect(classifySshFailure('ssh: Could not resolve hostname nope: Name or service not known').fatal).toBe('check-host');
    expect(classifySshFailure('ssh: connect to host devbox port 22: Connection refused')).toEqual({ reason: 'ssh: connect to host devbox port 22: Connection refused', fatal: null });
    expect(classifySshFailure('').fatal).toBeNull();
  });
});
