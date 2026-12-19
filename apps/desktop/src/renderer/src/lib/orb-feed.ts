import type { SessionEvent } from '@ade/contracts';
import type { OrbInput } from './orb.ts';

/**
 * WA-08: what each orb has not drawn yet. The store hands every live event here (`feedOrb`); an orb listens to its
 * session (`listenOrb`) and its canvas loop takes the counts once a frame (`drain`), so streamed text moves the orb
 * without a React render. A session no orb shows costs nothing, and two orbs of one session each get everything.
 */
const listeners = new Map<string, Set<OrbInput>>();
/** Messages that streamed: their final whole-text event is not counted again. Bounded. */
const streamed = new Set<string>();
const MAX_STREAMED = 200;

/** Whole messages from agents that do not stream count as this many characters at most, so one does not flare. */
export const WHOLE_MESSAGE_CAP = 240;

/** Adds to every listener of the session. */
function add(sessionId: string, key: keyof OrbInput, n = 1): void {
  for (const l of listeners.get(sessionId) ?? []) l[key] += n;
}

export function feedOrb(e: SessionEvent): void {
  switch (e.type) {
    case 'agent.message.chunk':
    case 'agent.thought.chunk': {
      add(e.sessionId, 'chars', e.text.length);
      const key = `${e.sessionId}:${e.messageId}`;
      if (!streamed.has(key)) {
        streamed.add(key);
        if (streamed.size > MAX_STREAMED) streamed.delete(streamed.values().next().value!);
      }
      break;
    }
    case 'agent.message':
    case 'agent.thought':
      if (!streamed.delete(`${e.sessionId}:${e.messageId}`)) add(e.sessionId, 'chars', Math.min(WHOLE_MESSAGE_CAP, e.text.length));
      break;
    case 'tool.call':
      if (e.status === 'failed') add(e.sessionId, 'errors');
      else if (e.status === 'pending' || e.status === 'in_progress') add(e.sessionId, 'tools');
      break;
    case 'tool.update':
      if (e.status === 'failed') add(e.sessionId, 'errors');
      break;
    case 'command.started':
      add(e.sessionId, 'tools');
      break;
    case 'command.exited':
      if (e.killed || (e.exitCode !== null && e.exitCode !== 0)) add(e.sessionId, 'errors');
      break;
    case 'turn.ended':
      if (e.stopReason === 'refusal') add(e.sessionId, 'errors');
      break;
    case 'session.state_changed':
      if (e.to === 'interrupted') add(e.sessionId, 'errors');
      break;
    default:
      break;
  }
}

export interface OrbListener {
  /** What arrived since the last call; the counts start again from zero. */
  drain(): OrbInput;
  stop(): void;
}

/** Starts listening to a session's live events; only what arrives from now on counts. */
export function listenOrb(sessionId: string): OrbListener {
  const mine: OrbInput = { chars: 0, tools: 0, errors: 0 };
  let set = listeners.get(sessionId);
  if (!set) listeners.set(sessionId, (set = new Set()));
  set.add(mine);
  return {
    drain() {
      const out = { ...mine };
      mine.chars = mine.tools = mine.errors = 0;
      return out;
    },
    stop() {
      const s = listeners.get(sessionId);
      s?.delete(mine);
      if (s && !s.size) listeners.delete(sessionId);
    },
  };
}
