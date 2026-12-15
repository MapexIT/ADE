import { useStore } from './store.ts';
import type { Session } from '@ade/contracts';
import { create } from 'zustand';
import { useAcceptance } from './acceptance.ts';
import { useContextView } from './context.ts';
import { useFenceView } from './fence.ts';
import { useCliUsage } from './usage.ts';

/** A header chip that says nothing yet: not set, or not reported by the agent. */
export type QuietFact = 'fence' | 'context' | 'usage' | 'acceptance';
export const QUIET_WORDS: Record<QuietFact, string> = { fence: 'Fence', context: 'Context', usage: 'Usage', acceptance: 'Acceptance' };

/** Whether the quiet chips show too. One choice for every session, until ADE closes. */
export const useQuietFacts = create<{ shown: boolean; toggle(): void }>((set, get) => ({ shown: false, toggle: () => set({ shown: !get().shown }) }));

/**
 * WA-19: the header's chips that have nothing to say for this session. They wait behind one button, so what is set or
 * reported stands out; a chip comes back by itself as soon as it has something to say.
 */
export function useQuietOnes(session: Session): Set<QuietFact> {
  const fence = useFenceView(session.id);
  const context = useContextView(session.id);
  const usage = useCliUsage(session.agentId);
  const { view: acceptance } = useAcceptance(session.id);
  const asked = useStore((s) => (s.views[session.id]?.items.length ?? 0) > 0);
  const quiet = new Set<QuietFact>();
  if (!asked) return quiet;
  if (!fence?.globs.length) quiet.add('fence');
  if (!context.reported) quiet.add('context');
  if (usage && usage.today.input === null && usage.today.output === null) quiet.add('usage');
  if (!acceptance?.criteria.length) quiet.add('acceptance');
  return quiet;
}
