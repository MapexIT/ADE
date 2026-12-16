import type { Session } from '@ade/contracts';
import { isBusy, type ActivityPhase } from '@ade/session-core';
import type { useStore } from './store.ts';

type State = ReturnType<typeof useStore.getState>;

/**
 * What an agent at work is doing, or null when nothing works in this session. An agent that waits for the user does not
 * work. Reasoning agents (GN-01) working for the session count as thinking.
 */
export function phaseAtWork(s: Pick<State, 'activity' | 'views'>, session: Session): ActivityPhase | null {
  if (s.views[session.id]?.reasoningRunId) return 'thinking';
  const phase = s.activity[session.id]?.phase;
  return session.state === 'working' && phase && isBusy(phase) ? phase : null;
}
