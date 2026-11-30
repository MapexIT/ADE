import { Bot } from 'lucide-react';
import { Button } from '@ade/ui';
import type { TerminalInfo } from '@ade/contracts';
import { useStore, EMPTY } from '../../lib/store.ts';
import { useTerminals } from '../../lib/terminals.ts';
import { claudeInTerminal, useCliSubagents } from '../../lib/subagents.ts';

type Term = TerminalInfo & { exited: boolean };

/**
 * WA-12: opens the sub-agent view from a terminal. Shown while Claude Code runs in it as a CLI (its sub-agents come
 * from Claude Code's own transcript), or when the terminal's session has sub-agents (from the session's events).
 */
export function SubagentsButton({ terminal }: { terminal: Term }) {
  const blocks = useTerminals((t) => t.blocks[terminal.id] ?? EMPTY);
  const claude = claudeInTerminal(terminal, blocks);
  const sessionTotal = useStore((s) => (terminal.sessionId ? Object.keys(s.views[terminal.sessionId]?.subagents.byId ?? {}).length : 0));
  if (claude) return <CliButton terminal={terminal} />;
  if (!sessionTotal) return null;
  return <OpenButton terminal={terminal} source="session" count={sessionTotal} />;
}

function CliButton({ terminal }: { terminal: Term }) {
  const cli = useCliSubagents(terminal.cwd);
  const count = cli.status === 'found' ? Object.keys(cli.state.byId).length : null;
  return <OpenButton terminal={terminal} source="cli" count={count} note={cli.status === 'none' ? cli.reason : null} />;
}

function OpenButton({ terminal, source, count, note = null }: { terminal: Term; source: 'session' | 'cli'; count: number | null; note?: string | null }) {
  const session = useStore((s) => (terminal.sessionId ? s.sessions[terminal.sessionId] : undefined));
  const set = useStore((s) => s.set);
  const selectSession = useStore((s) => s.selectSession);
  const setTab = useStore((s) => s.setTab);
  const open = () => {
    if (session) {
      // In the session view, beside the timeline.
      selectSession(session.id);
      setTab('sessions');
      set({ subagents: { sessionId: session.id, source, cwd: terminal.cwd, selected: null } });
    } else set({ subagents: { sessionId: null, source: 'cli', cwd: terminal.cwd, selected: null } });
  };
  return (
    <Button
      size="dense"
      variant="ghost"
      onClick={open}
      icon={<Bot className="size-4" aria-hidden="true" />}
      title={note ?? (source === 'cli' ? 'Sub-agents of Claude Code running in this terminal' : 'Sub-agents of this terminal’s session')}
    >
      Sub-agents{count !== null ? ` · ${count}` : ''}
    </Button>
  );
}
