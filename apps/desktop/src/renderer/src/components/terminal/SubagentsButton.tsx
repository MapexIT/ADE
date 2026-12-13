import { Layers } from 'lucide-react';
import { Button } from '@ade/ui';
import type { TerminalInfo } from '@ade/contracts';
import { useStore, EMPTY } from '../../lib/store.ts';
import { useTerminals } from '../../lib/terminals.ts';
import { claudeInTerminal, useCliSubagents } from '../../lib/subagents.ts';
import { Tooltip } from '../Tooltip.tsx';

type Term = TerminalInfo & { exited: boolean };

/**
 * WA-12: opens the background work view (sub-agents and background tasks) from a terminal. Shown while Claude Code
 * runs in it as a CLI (read from Claude Code's own transcript), or when the terminal's session has background work
 * (from the session's events).
 */
export function SubagentsButton({ terminal }: { terminal: Term }) {
  const blocks = useTerminals((t) => t.blocks[terminal.id] ?? EMPTY);
  const claude = claudeInTerminal(terminal, blocks);
  const view = useStore((s) => (terminal.sessionId ? s.views[terminal.sessionId] : undefined));
  const sessionTotal = view ? Object.keys(view.subagents.byId).length + view.background.order.length : 0;
  const sessionRunning = view
    ? Object.values(view.subagents.byId).filter((a) => a.status === 'running' || a.status === 'background').length + Object.values(view.background.byId).filter((t) => t.status === 'running').length
    : 0;
  if (claude) return <CliButton terminal={terminal} />;
  if (!sessionTotal) return null;
  return <OpenButton terminal={terminal} source="session" count={sessionTotal} running={sessionRunning} />;
}

function CliButton({ terminal }: { terminal: Term }) {
  const cli = useCliSubagents(terminal.cwd);
  const count = cli.status === 'found' ? Object.keys(cli.state.byId).length + cli.background.order.length : null;
  const running =
    cli.status === 'found'
      ? Object.values(cli.state.byId).filter((a) => a.status === 'running' || a.status === 'background').length + Object.values(cli.background.byId).filter((t) => t.status === 'running').length
      : 0;
  return <OpenButton terminal={terminal} source="cli" count={count} running={running} note={cli.status === 'none' ? cli.reason : null} />;
}

function OpenButton({ terminal, source, count, running, note = null }: { terminal: Term; source: 'session' | 'cli'; count: number | null; running: number; note?: string | null }) {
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
    <Tooltip label={note ?? (source === 'cli' ? 'Sub-agents and background tasks of Claude Code running in this terminal' : 'Sub-agents and background tasks of this terminal’s session')}><Button
      size="dense"
      variant="ghost"
      onClick={open}
      icon={<Layers className="size-4" aria-hidden="true" />}
    >
      Background work{count !== null ? ` · ${count}` : ''}
      {running ? <span className="text-accent-soft">· {running} running</span> : null}
    </Button></Tooltip>
  );
}
