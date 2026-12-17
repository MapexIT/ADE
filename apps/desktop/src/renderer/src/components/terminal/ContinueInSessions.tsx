import { MessagesSquare } from 'lucide-react';
import { Button, Spinner } from '@ade/ui';
import { AGENT_LABELS, type TerminalInfo } from '@ade/contracts';
import { continueInSessions, heldCli, useHandovers } from '../../lib/handover.ts';
import { useTerminals } from '../../lib/terminals.ts';
import { Tooltip } from '../Tooltip.tsx';

const NO_BLOCKS: never[] = [];

/**
 * SM-23: the conversation of this terminal's agent CLI goes on as a session. Focusable but disabled until a CLI has run
 * here, so its tooltip can say why. `ade continue` in the terminal does the same.
 */
export function ContinueInSessions({ terminal }: { terminal: TerminalInfo & { exited: boolean } }) {
  const blocks = useTerminals((t) => t.blocks[terminal.id] ?? NO_BLOCKS);
  const busy = useHandovers((h) => !!h.busy[terminal.id]);
  if (!terminal.smart && terminal.kind !== 'agent-ui') return null;
  const cli = heldCli(terminal, blocks);
  const off = !cli || busy;
  return (
    <Tooltip
      label="Continue in Sessions"
      description={cli ? `${cli.running ? `Closes ${AGENT_LABELS[cli.agentId]} here and opens` : 'Opens'} its conversation as a session. Or run: ade continue` : 'Start an agent here first, such as claude, codex or opencode'}
    >
      <Button size="icon" variant="ghost" aria-label="Continue in Sessions" aria-disabled={off || undefined} aria-busy={busy || undefined} className={off ? 'cursor-not-allowed opacity-45' : undefined} onClick={() => !off && void continueInSessions(terminal.id)}>
        {busy ? <Spinner /> : <MessagesSquare className="size-4" aria-hidden="true" />}
      </Button>
    </Tooltip>
  );
}
