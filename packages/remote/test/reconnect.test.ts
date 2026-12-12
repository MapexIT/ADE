import { describe, expect, it } from 'vitest';
import {
  backoffMs,
  classifySshFailure,
  connectionStep,
  connectionWords,
  MAX_ATTEMPTS,
  type ConnectionEvent,
  type ConnectionState,
} from '../src/reconnect.ts';

const STATES: ConnectionState[] = [
  { kind: 'idle' },
  { kind: 'connecting', attempt: 1 },
  { kind: 'connecting', attempt: MAX_ATTEMPTS },
  { kind: 'connected' },
  { kind: 'waiting', attempt: 2, delayMs: 1000, reason: 'Connection refused', wasConnected: true },
  { kind: 'failed', reason: 'ssh could not sign in without a prompt.', action: 'sign-in' },
];
const EVENTS: ConnectionEvent[] = [
  { type: 'want' },
  { type: 'opened' },
  { type: 'failed', reason: 'Connection refused', fatal: null },
  { type: 'failed', reason: 'Host key', fatal: 'trust-host' },
  { type: 'dropped', reason: 'Connection reset' },
  { type: 'timer' },
  { type: 'retry' },
  { type: 'close' },
];

/** The expected next state kind and effect types for every state and event, written out by hand. */
const TABLE: Record<string, Record<string, [string, string[]]>> = {
  idle: {
    want: ['connecting', ['start']], opened: ['idle', []], failed: ['idle', []], 'failed-fatal': ['idle', []],
    dropped: ['idle', []], timer: ['idle', []], retry: ['connecting', ['start']], close: ['idle', []],
  },
  'connecting-1': {
    want: ['connecting', []], opened: ['connected', []], failed: ['waiting', ['schedule']], 'failed-fatal': ['failed', []],
    dropped: ['waiting', ['schedule']], timer: ['connecting', []], retry: ['connecting', []], close: ['idle', ['cancel-timer', 'stop']],
  },
  'connecting-max': {
    want: ['connecting', []], opened: ['connected', []], failed: ['failed', []], 'failed-fatal': ['failed', []],
    dropped: ['failed', []], timer: ['connecting', []], retry: ['connecting', []], close: ['idle', ['cancel-timer', 'stop']],
  },
  connected: {
    want: ['connected', []], opened: ['connected', []], failed: ['connected', []], 'failed-fatal': ['connected', []],
    dropped: ['waiting', ['schedule']], timer: ['connected', []], retry: ['connected', []], close: ['idle', ['cancel-timer', 'stop']],
  },
  waiting: {
    want: ['waiting', []], opened: ['waiting', []], failed: ['waiting', []], 'failed-fatal': ['waiting', []],
    dropped: ['waiting', []], timer: ['connecting', ['start']], retry: ['connecting', ['cancel-timer', 'start']], close: ['idle', ['cancel-timer', 'stop']],
  },
  failed: {
    want: ['failed', []], opened: ['failed', []], failed: ['failed', []], 'failed-fatal': ['failed', []],
    dropped: ['failed', []], timer: ['failed', []], retry: ['connecting', ['start']], close: ['idle', ['cancel-timer', 'stop']],
  },
};

const stateKey = (s: ConnectionState) => (s.kind === 'connecting' ? (s.attempt >= MAX_ATTEMPTS ? 'connecting-max' : 'connecting-1') : s.kind);
const eventKey = (e: ConnectionEvent) => (e.type === 'failed' && e.fatal ? 'failed-fatal' : e.type);

describe('connectionStep (HI-17)', () => {
  for (const s of STATES) {
    for (const e of EVENTS) {
      it(`${stateKey(s)} + ${eventKey(e)}`, () => {
        const [kind, effects] = TABLE[stateKey(s)]![eventKey(e)]!;
        const next = connectionStep(s, e);
        expect(next.state.kind).toBe(kind);
        expect(next.effects.map((x) => x.type)).toEqual(effects);
        // An event that does not apply leaves the very same state object.
        if (!effects.length && kind === s.kind && !(s.kind === 'connecting' && e.type === 'opened')) expect(next.state).toBe(s);
      });
    }
  }

  it('backs off 1, 2, 4, 8, 15, 30 seconds and then gives up with Try again', () => {
    let state: ConnectionState = connectionStep({ kind: 'idle' }, { type: 'want' }).state;
    const delays: number[] = [];
    for (;;) {
      const r = connectionStep(state, { type: 'failed', reason: 'Connection refused', fatal: null });
      state = r.state;
      if (state.kind !== 'waiting') break;
      delays.push(state.delayMs);
      state = connectionStep(state, { type: 'timer' }).state;
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000, 15000]);
    expect(state).toEqual({ kind: 'failed', reason: 'Connection refused', action: 'retry' });
    expect(backoffMs(99)).toBe(30_000);
    expect(backoffMs(0)).toBe(1000);
  });

  it('a drop of an open connection says so and starts a fresh run of retries', () => {
    const r = connectionStep({ kind: 'connected' }, { type: 'dropped', reason: 'Broken pipe' });
    expect(r.state).toEqual({ kind: 'waiting', attempt: 1, delayMs: 1000, reason: 'Broken pipe', wasConnected: true });
    expect(connectionWords(r.state, 'devbox')).toBe('Connection lost — reconnecting in 1 s (attempt 1 of 6). Broken pipe');
  });

  it('says every state in words', () => {
    expect(connectionWords({ kind: 'idle' }, 'devbox')).toBe('Not connected to devbox');
    expect(connectionWords({ kind: 'connecting', attempt: 1 }, 'devbox')).toBe('Connecting to devbox');
    expect(connectionWords({ kind: 'connecting', attempt: 3 }, 'devbox')).toBe('Reconnecting to devbox (attempt 3 of 6)');
    expect(connectionWords({ kind: 'connected' }, 'devbox')).toBe('Connected to devbox');
    expect(connectionWords({ kind: 'failed', reason: 'ssh could not verify the host key.', action: 'trust-host' }, 'devbox')).toMatch(/^Could not connect to devbox\. ssh could not verify the host key\. Open a terminal/);
  });
});

describe('classifySshFailure (HI-17)', () => {
  it('tells what needs the user from what can be retried', () => {
    expect(classifySshFailure('Host key verification failed.\r\n').fatal).toBe('trust-host');
    expect(classifySshFailure('@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@').fatal).toBe('trust-host');
    expect(classifySshFailure('me@devbox: Permission denied (publickey,password).').fatal).toBe('sign-in');
    expect(classifySshFailure('ssh: Could not resolve hostname nope: Name or service not known').fatal).toBe('check-host');
    expect(classifySshFailure('ssh: connect to host devbox port 22: Connection refused')).toEqual({ reason: 'ssh: connect to host devbox port 22: Connection refused', fatal: null });
    expect(classifySshFailure('').fatal).toBeNull();
  });
});
