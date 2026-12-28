import { SquareTerminal } from 'lucide-react';
import { AGENT_LABELS, type Session } from '@ade/contracts';
import { continueInTerminal, terminalBlocked } from '../../lib/handover.ts';
import { useStore } from '../../lib/store.ts';
import { HeaderAction } from './HeaderAction.tsx';

/** SM-23: this conversation goes on in the agent's own CLI, in a smart terminal on the Terminals page. */
export function ContinueInTerminal({ session }: { session: Session }) {
  const installed = useStore((s) => !!s.agents.find((a) => a.id === session.agentId)?.path);
  const remote = useStore((s) => !!s.workspaces.find((w) => w.id === session.workspaceId)?.remote);
  const blocked = terminalBlocked(session, installed, remote);
  return (
    <HeaderAction
      label="Continue in terminal"
      description={blocked ?? `Opens this conversation in ${AGENT_LABELS[session.agentId]} on the Terminals page. Continue in Sessions there brings it back.`}
      aria-disabled={blocked ? true : undefined}
      className={blocked ? 'cursor-not-allowed opacity-45' : undefined}
      onClick={() => !blocked && continueInTerminal(session)}
      icon={<SquareTerminal className="size-4" aria-hidden="true" />}
      data-testid="continue-in-terminal"
    />
  );
}
