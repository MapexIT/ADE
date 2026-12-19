import { remoteWaitWords as waitWords } from '@ade/contracts';

/**
 * HI-17: the connection to one remote host, as a pure state machine. The remote target feeds it what happened and
 * carries out the effects it returns (start `ssh`, arm or cancel the retry timer, stop the connection).
 */
export type FailureAction =
  /** The host key is not known yet: the user checks its fingerprint in ADE's sign-in dialog (Sign in). */
  | 'trust-host'
  /** The host key differs from the one ssh knows: ADE never accepts it; the user checks it outside ADE. */
  | 'host-changed'
  /** `ssh` needs a password, a passphrase, a one-time code or a key the agent does not hold: Sign in asks in ADE. */
  | 'sign-in'
  /** No `node` on the remote machine. */
  | 'install-node'
  /** `node` is older than 18. */
  | 'update-node'
  /** The name does not resolve or `ssh` refused the destination. */
  | 'check-host'
  /** Automatic reconnect is off; Try again (or Reconnect now) starts over. */
  | 'retry';

export type ConnectionState =
  | { kind: 'idle' }
  /**
   * `afterDrop` marks a run of retries that began with a wait (a dropped open connection): its waits are one doubling
   * further along than a run whose first attempt went at once, so the waits go 1 s, 2 s, 4 s in both.
   */
  | { kind: 'connecting'; attempt: number; afterDrop?: true }
  | { kind: 'connected' }
  /** Lost or failed; the next attempt starts after `delayMs`. */
  | { kind: 'waiting'; attempt: number; delayMs: number; reason: string; wasConnected: boolean; afterDrop?: true }
  /** Needs the user before ADE tries again. */
  | { kind: 'failed'; reason: string; action: FailureAction }
  /** The user pressed Disconnect: ADE does not connect again until they press Connect or Reconnect now. */
  | { kind: 'disconnected' };

export type ConnectionEvent =
  /** Something needs the connection (a request, a session, opening the workspace). */
  | { type: 'want' }
  | { type: 'opened' }
  /** An attempt ended before the helper answered. `fatal` is set when retrying cannot help. */
  | { type: 'failed'; reason: string; fatal: FailureAction | null }
  /** The open connection ended. */
  | { type: 'dropped'; reason: string }
  | { type: 'timer' }
  /** The user pressed Connect or Try again: connect now unless already connected. */
  | { type: 'connect' }
  /** The user pressed Reconnect now: like Connect, and an open connection is dropped and opened again. */
  | { type: 'reconnect' }
  /** The user pressed Disconnect. */
  | { type: 'disconnect' }
  /**
   * The reconnect settings changed: a wait longer than the new maximum is shortened, or stopped when retrying is off.
   * `remainingMs`: how long the armed wait still has to run (the whole `delayMs` when not given).
   */
  | { type: 'settings'; remainingMs?: number }
  /** ADE closes the connection (shut down, workspace removed). */
  | { type: 'close' };

/** Why the connection is stopped: ADE closing it, the user's Disconnect, or Reconnect now (it opens again at once). */
export type StopWhy = 'close' | 'disconnect' | 'reconnect';

export type ConnectionEffect = { type: 'start' } | { type: 'schedule'; delayMs: number } | { type: 'cancel-timer' } | { type: 'stop'; why: StopWhy };

/** How ADE reconnects (Settings, `remote.maxBackoffSeconds` and `remote.autoReconnect`). */
export interface ReconnectOptions {
  /** The longest wait between attempts; the doubling stops here and every later attempt waits this long. */
  maxBackoffMs: number;
  /** Off: a lost or failed connection stops and asks instead of retrying. */
  autoReconnect: boolean;
  /** A number in [0, 1) for the jitter; injected so the step stays pure. 0.5 means no jitter. */
  random?: () => number;
}

/** The first wait; each later one doubles, up to the maximum. */
export const BASE_BACKOFF_MS = 1_000;
export const DEFAULT_MAX_BACKOFF_MS = 300_000;
/** Each wait moves by up to this share either way, so several ADE windows do not retry in step. */
export const BACKOFF_JITTER = 0.1;
export const DEFAULT_RECONNECT: ReconnectOptions = { maxBackoffMs: DEFAULT_MAX_BACKOFF_MS, autoReconnect: true };

/**
 * The wait before attempt `attempt` (1-based) of a run of retries: 1 s, 2 s, 4 s ... doubling, never longer than
 * `maxMs`. `rand` (0 to 1) moves it by up to 10% either way; 0.5 gives the exact value. Pure.
 */
export function backoffMs(attempt: number, maxMs: number = DEFAULT_MAX_BACKOFF_MS, rand = 0.5): number {
  const cap = Math.max(BASE_BACKOFF_MS, maxMs);
  const exp = Math.min(Math.max(Math.floor(attempt) - 1, 0), 30);
  const raw = Math.min(cap, BASE_BACKOFF_MS * 2 ** exp);
  const r = Number.isFinite(rand) ? Math.min(Math.max(rand, 0), 1) : 0.5;
  const jittered = raw * (1 + BACKOFF_JITTER * (2 * r - 1));
  return Math.round(Math.min(cap, Math.max(BASE_BACKOFF_MS, jittered)));
}

/** One step. Events that do not apply in a state leave it unchanged with no effects. Pure. */
export function connectionStep(
  state: ConnectionState,
  event: ConnectionEvent,
  options: ReconnectOptions = DEFAULT_RECONNECT,
): { state: ConnectionState; effects: ConnectionEffect[] } {
  const same = { state, effects: [] as ConnectionEffect[] };
  const wait = (attempt: number, reason: string, wasConnected: boolean, afterDrop: boolean): { state: ConnectionState; effects: ConnectionEffect[] } => {
    if (!options.autoReconnect) return { state: { kind: 'failed', reason, action: 'retry' }, effects: [] };
    // A run that began with a drop waited before its first attempt, so its waits are one doubling further along.
    const step = afterDrop && !wasConnected ? attempt + 1 : attempt;
    const delayMs = backoffMs(step, options.maxBackoffMs, options.random?.() ?? 0.5);
    const next: ConnectionState = { kind: 'waiting', attempt: attempt + (wasConnected ? 0 : 1), delayMs, reason, wasConnected };
    return { state: afterDrop ? { ...next, afterDrop: true } : next, effects: [{ type: 'schedule', delayMs }] };
  };
  /** The next attempt after a wait, keeping whether the run began with a drop. */
  const resume = (s: Extract<ConnectionState, { kind: 'waiting' }>): ConnectionState => (s.afterDrop ? { kind: 'connecting', attempt: s.attempt, afterDrop: true } : { kind: 'connecting', attempt: s.attempt });
  if (event.type === 'close') {
    if (state.kind === 'idle') return same;
    return { state: { kind: 'idle' }, effects: [{ type: 'cancel-timer' }, { type: 'stop', why: 'close' }] };
  }
  if (event.type === 'disconnect') {
    if (state.kind === 'disconnected') return same;
    if (state.kind === 'idle') return { state: { kind: 'disconnected' }, effects: [] };
    return { state: { kind: 'disconnected' }, effects: [{ type: 'cancel-timer' }, { type: 'stop', why: 'disconnect' }] };
  }
  switch (state.kind) {
    case 'idle':
      if (event.type === 'want' || event.type === 'connect' || event.type === 'reconnect') return { state: { kind: 'connecting', attempt: 1 }, effects: [{ type: 'start' }] };
      return same;
    case 'disconnected':
    case 'failed':
      if (event.type === 'connect' || event.type === 'reconnect') return { state: { kind: 'connecting', attempt: 1 }, effects: [{ type: 'start' }] };
      return same;
    case 'connecting':
      if (event.type === 'opened') return { state: { kind: 'connected' }, effects: [] };
      if (event.type === 'failed' && event.fatal) return { state: { kind: 'failed', reason: event.reason, action: event.fatal }, effects: [] };
      if (event.type === 'failed' || event.type === 'dropped') return wait(state.attempt, event.reason, false, !!state.afterDrop);
      return same;
    case 'connected':
      if (event.type === 'dropped') return wait(1, event.reason, true, true);
      if (event.type === 'reconnect') return { state: { kind: 'connecting', attempt: 1 }, effects: [{ type: 'stop', why: 'reconnect' }, { type: 'start' }] };
      return same;
    case 'waiting':
      if (event.type === 'timer') return { state: resume(state), effects: [{ type: 'start' }] };
      if (event.type === 'connect' || event.type === 'reconnect') return { state: resume(state), effects: [{ type: 'cancel-timer' }, { type: 'start' }] };
      if (event.type === 'settings') {
        if (!options.autoReconnect) return { state: { kind: 'failed', reason: state.reason, action: 'retry' }, effects: [{ type: 'cancel-timer' }] };
        const cap = Math.max(BASE_BACKOFF_MS, options.maxBackoffMs);
        // Hunt 7: the time already waited counts. A wait with less left than the new maximum runs on; a longer one
        // fires after the maximum from now, never later than it would have.
        const remaining = Math.max(0, event.remainingMs ?? state.delayMs);
        if (remaining > cap) return { state: { ...state, delayMs: cap }, effects: [{ type: 'schedule', delayMs: cap }] };
      }
      return same;
  }
}

/** The state in words for the workspace marker and banners (UK English, sentence case). Pure. */
export function connectionWords(state: ConnectionState, host: string): string {
  switch (state.kind) {
    case 'idle':
      return `Not connected to ${host}`;
    case 'connecting':
      return state.attempt > 1 ? `Reconnecting to ${host} (attempt ${state.attempt})` : `Connecting to ${host}`;
    case 'connected':
      return `Connected to ${host}`;
    case 'waiting':
      return `${state.wasConnected ? 'Connection lost' : 'Could not connect'} — reconnecting in ${waitWords(state.delayMs)} (attempt ${state.attempt}). ${state.reason}`;
    case 'failed':
      if (state.action === 'sign-in') return `Needs your password: ${host} asks you to sign in. ${state.reason} ${ACTION_WORDS[state.action]}`;
      return `Could not connect to ${host}. ${state.reason} ${ACTION_WORDS[state.action]}`;
    case 'disconnected':
      return `Disconnected from ${host} by you. ADE does not reconnect until you press Connect.`;
  }
}

export const ACTION_WORDS: Record<FailureAction, string> = {
  'trust-host': 'Press Sign in to check the host key fingerprint in ADE and trust it.',
  'host-changed':
    'ADE never accepts a changed host key, because it can mean someone is intercepting the connection. If the machine was reinstalled or its key replaced on purpose, check the new fingerprint with whoever runs it, remove the old key with ssh-keygen -R and the host name, then try again.',
  'sign-in': 'Press Sign in to type your password, passphrase or code in ADE. Signing in with a key held by ssh-agent needs no prompt at all.',
  'install-node': 'Install Node.js 18 or newer on the remote machine, on the PATH of a non-interactive shell, then try again.',
  'update-node': 'Update Node.js on the remote machine to version 18 or newer, then try again.',
  'check-host': 'Check the host name, or its entry in your SSH config, then try again.',
  retry: 'Automatic reconnect is off. Try again when the machine is reachable.',
};

/**
 * Reads why `ssh` failed from what it printed (OpenSSH's messages, the same on Windows and Linux). Returns the
 * action that helps, or null when retrying might. `interactive`: the attempt could ask through ADE's sign-in dialog,
 * so a refusal means what was typed was not accepted. Pure.
 */
export function classifySshFailure(stderr: string, interactive = false): { reason: string; fatal: FailureAction | null } {
  const text = stderr.trim();
  const last = text.split(/\r?\n/).filter(Boolean).pop() ?? '';
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key for \S+ has changed|HOST KEY HAS CHANGED/i.test(text))
    return { reason: 'The host key is not the one ssh knows for this machine.', fatal: 'host-changed' };
  if (/Host key verification failed|No (?:ED25519|RSA|ECDSA)? ?host key is known/i.test(text))
    return { reason: interactive ? 'ssh could not verify the host key.' : 'ssh does not know this host key yet.', fatal: 'trust-host' };
  if (/Permission denied|Too many authentication failures|no such identity/i.test(text))
    return { reason: interactive ? 'The server did not accept the sign-in.' : 'ssh could not sign in without asking you.', fatal: 'sign-in' };
  if (/Could not resolve hostname|Name or service not known|nodename nor servname|Bad port|Bad owner or permissions/i.test(text))
    return { reason: last || 'ssh could not use that destination.', fatal: 'check-host' };
  if (/Connection refused|timed out|No route to host|Network is unreachable|Connection reset|Connection closed|kex_exchange_identification/i.test(text))
    return { reason: last || 'The machine did not answer.', fatal: null };
  return { reason: last || 'ssh ended without saying why.', fatal: null };
}
