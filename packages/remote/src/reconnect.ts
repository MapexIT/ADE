/**
 * HI-17: the connection to one remote host, as a pure state machine. The remote target feeds it what happened and
 * carries out the effects it returns (start `ssh`, arm or cancel the retry timer, stop the connection).
 */
export type FailureAction =
  /** The host key is new or changed: the user trusts it in `ssh`'s own prompt, in an ADE terminal. */
  | 'trust-host'
  /** `ssh` needs a password, a passphrase or a key the agent does not hold: the user signs in in a terminal. */
  | 'sign-in'
  /** No `node` on the remote machine. */
  | 'install-node'
  /** `node` is older than 18. */
  | 'update-node'
  /** The name does not resolve or `ssh` refused the destination. */
  | 'check-host'
  /** Retries ran out; Try again starts over. */
  | 'retry';

export type ConnectionState =
  | { kind: 'idle' }
  | { kind: 'connecting'; attempt: number }
  | { kind: 'connected' }
  /** Lost or failed; the next attempt starts after `delayMs`. */
  | { kind: 'waiting'; attempt: number; delayMs: number; reason: string; wasConnected: boolean }
  /** Needs the user before ADE tries again. */
  | { kind: 'failed'; reason: string; action: FailureAction };

export type ConnectionEvent =
  /** Something needs the connection (a request, a session, opening the workspace). */
  | { type: 'want' }
  | { type: 'opened' }
  /** An attempt ended before the helper answered. `fatal` is set when retrying cannot help. */
  | { type: 'failed'; reason: string; fatal: FailureAction | null }
  /** The open connection ended. */
  | { type: 'dropped'; reason: string }
  | { type: 'timer' }
  /** The user pressed Try again. */
  | { type: 'retry' }
  /** ADE closes the connection (shut down, workspace removed). */
  | { type: 'close' };

export type ConnectionEffect = { type: 'start' } | { type: 'schedule'; delayMs: number } | { type: 'cancel-timer' } | { type: 'stop' };

/** Attempts in one run of retries before ADE stops and asks. */
export const MAX_ATTEMPTS = 6;
const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000];

/** The wait before attempt `attempt` (1-based) of a run of retries. Pure. */
export const backoffMs = (attempt: number): number => BACKOFF_MS[Math.min(Math.max(attempt - 1, 0), BACKOFF_MS.length - 1)]!;

/** One step. Events that do not apply in a state leave it unchanged with no effects. Pure. */
export function connectionStep(state: ConnectionState, event: ConnectionEvent): { state: ConnectionState; effects: ConnectionEffect[] } {
  const same = { state, effects: [] as ConnectionEffect[] };
  if (event.type === 'close') {
    if (state.kind === 'idle') return same;
    return { state: { kind: 'idle' }, effects: [{ type: 'cancel-timer' }, { type: 'stop' }] };
  }
  switch (state.kind) {
    case 'idle':
      if (event.type === 'want' || event.type === 'retry') return { state: { kind: 'connecting', attempt: 1 }, effects: [{ type: 'start' }] };
      return same;
    case 'connecting':
      if (event.type === 'opened') return { state: { kind: 'connected' }, effects: [] };
      if (event.type === 'failed' && event.fatal) return { state: { kind: 'failed', reason: event.reason, action: event.fatal }, effects: [] };
      if (event.type === 'failed' || event.type === 'dropped') {
        if (state.attempt >= MAX_ATTEMPTS) return { state: { kind: 'failed', reason: event.reason, action: 'retry' }, effects: [] };
        const delayMs = backoffMs(state.attempt);
        return { state: { kind: 'waiting', attempt: state.attempt + 1, delayMs, reason: event.reason, wasConnected: false }, effects: [{ type: 'schedule', delayMs }] };
      }
      return same;
    case 'connected':
      if (event.type === 'dropped') {
        const delayMs = backoffMs(1);
        return { state: { kind: 'waiting', attempt: 1, delayMs, reason: event.reason, wasConnected: true }, effects: [{ type: 'schedule', delayMs }] };
      }
      return same;
    case 'waiting':
      if (event.type === 'timer') return { state: { kind: 'connecting', attempt: state.attempt }, effects: [{ type: 'start' }] };
      if (event.type === 'retry') return { state: { kind: 'connecting', attempt: state.attempt }, effects: [{ type: 'cancel-timer' }, { type: 'start' }] };
      return same;
    case 'failed':
      if (event.type === 'retry') return { state: { kind: 'connecting', attempt: 1 }, effects: [{ type: 'start' }] };
      return same;
  }
}

/** The state in words for the workspace marker and banners (UK English, sentence case). Pure. */
export function connectionWords(state: ConnectionState, host: string): string {
  switch (state.kind) {
    case 'idle':
      return `Not connected to ${host}`;
    case 'connecting':
      return state.attempt > 1 ? `Reconnecting to ${host} (attempt ${state.attempt} of ${MAX_ATTEMPTS})` : `Connecting to ${host}`;
    case 'connected':
      return `Connected to ${host}`;
    case 'waiting': {
      const seconds = Math.round(state.delayMs / 1000);
      return `${state.wasConnected ? 'Connection lost' : 'Could not connect'} — reconnecting in ${seconds} s (attempt ${state.attempt} of ${MAX_ATTEMPTS}). ${state.reason}`;
    }
    case 'failed':
      return `Could not connect to ${host}. ${state.reason} ${ACTION_WORDS[state.action]}`;
  }
}

export const ACTION_WORDS: Record<FailureAction, string> = {
  'trust-host': 'Open a terminal to check and trust the host key in ssh, then try again.',
  'sign-in': 'Open a terminal to sign in with ssh (or add your key to ssh-agent), then try again.',
  'install-node': 'Install Node.js 18 or newer on the remote machine, on the PATH of a non-interactive shell, then try again.',
  'update-node': 'Update Node.js on the remote machine to version 18 or newer, then try again.',
  'check-host': 'Check the host name, or its entry in your SSH config, then try again.',
  retry: 'Try again when the machine is reachable.',
};

/**
 * Reads why `ssh` failed from what it printed (OpenSSH's messages, the same on Windows and Linux). Returns the
 * action that helps, or null when retrying might. Pure.
 */
export function classifySshFailure(stderr: string): { reason: string; fatal: FailureAction | null } {
  const text = stderr.trim();
  const last = text.split(/\r?\n/).filter(Boolean).pop() ?? '';
  if (/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED|No (?:ED25519|RSA|ECDSA)? ?host key is known/i.test(text))
    return { reason: 'ssh could not verify the host key.', fatal: 'trust-host' };
  if (/Permission denied|Too many authentication failures|no such identity/i.test(text)) return { reason: 'ssh could not sign in without a prompt.', fatal: 'sign-in' };
  if (/Could not resolve hostname|Name or service not known|nodename nor servname|Bad port|Bad owner or permissions/i.test(text))
    return { reason: last || 'ssh could not use that destination.', fatal: 'check-host' };
  if (/Connection refused|timed out|No route to host|Network is unreachable|Connection reset|Connection closed|kex_exchange_identification/i.test(text))
    return { reason: last || 'The machine did not answer.', fatal: null };
  return { reason: last || 'ssh ended without saying why.', fatal: null };
}
