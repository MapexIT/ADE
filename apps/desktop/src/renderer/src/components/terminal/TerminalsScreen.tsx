import { SessionLabel, SessionMarkOf } from '../SessionMark.tsx';
import { History, Plus, RotateCcw, SquareTerminal, X } from 'lucide-react';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { Badge, Button, cx, EmptyState, SectionLabel } from '@ade/ui';
import type { AgentId, ShellKind, TerminalInfo } from '@ade/contracts';
import { maybeTitle, STATE_LABELS } from '@ade/session-core';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { PanelApiContext, usePanelSession } from '../../lib/panel-session.ts';
import { agentLabel, basename, liveWorktree } from '../../lib/format.ts';
import { attempt, currentWorkspace, selectedSession, useStore, EMPTY } from '../../lib/store.ts';
import { useTerminals } from '../../lib/terminals.ts';
import { latestProblems, useProblems } from '../../lib/problems.ts';
import { SavedCommands } from './SavedCommands.tsx';
import { AskBar, HistoryDialog, SuggestionsBar, useTerminalLayout } from './TerminalExtras.tsx';
import { SmartBlocks } from './SmartBlocks.tsx';
import { CommandHelpPanel } from './CommandHelpPanel.tsx';
import { SplitPane } from '../SplitPane.tsx';
import { TerminalView } from './TerminalView.tsx';
import { WatchControl } from './WatchControl.tsx';
import { ContinueInSessions } from './ContinueInSessions.tsx';
import { TelegramAlertButton } from './TelegramAlertButton.tsx';

import { AGENT_COMMANDS } from '../../lib/agent-ui.ts';
import { SubagentsButton } from './SubagentsButton.tsx';
import { Tooltip } from '../Tooltip.tsx';
import { RenameTerminalButton, TerminalNameField, TerminalTabMenu } from './TerminalName.tsx';
import { terminalLabel } from '../../lib/terminal-name.ts';
import { terminalWorkspace } from '../../lib/telegram-alert-state.ts';
import { platform } from '../../lib/bridge.ts';

/** SM-03: each segment hides when it has no data. */
export function StatusBar({ terminal }: { terminal: TerminalInfo }) {
  const session = useStore((s) => (terminal.sessionId ? s.sessions[terminal.sessionId] : null));
  const workspaceName = useStore((s) => s.workspaces.find((w) => w.id === terminalWorkspace(terminal, s.sessions, s.workspaces, platform()))?.name ?? '');
  const usage = useStore((s) => (terminal.sessionId ? s.views[terminal.sessionId]?.usage : null));
  const blocks = useTerminals((t) => t.blocks[terminal.id] ?? EMPTY);
  const lastDone = [...blocks].reverse().find((b) => b.endedAt !== null);
  const running = blocks.find((b) => b.endedAt === null);
  const problems = useProblems((p) => latestProblems(p.byBlock, terminal.id, blocks));
  const segments: { key: string; text: string; tone?: string }[] = [];
  segments.push({ key: 'loc', text: workspaceName ? `${workspaceName} / ${basename(terminal.cwd)}` : basename(terminal.cwd) });
  if (session?.branch) segments.push({ key: 'git', text: session.branch });
  if (session) segments.push({ key: 'session', text: `${agentLabel(session.agentId)} · ${STATE_LABELS[session.state].toLowerCase()} · ${session.sandboxState.replace('-', ' ')}`, tone: session.state === 'waiting-on-user' ? 'text-attention' : undefined });
  if (running) segments.push({ key: 'proc', text: running.command });
  if (lastDone) segments.push({ key: 'exit', text: `last exit ${lastDone.exitCode}`, tone: lastDone.exitCode ? 'text-danger' : undefined });
  // SM-18: the latest finished block that has problems.
  if (problems) {
    const fresh = problems.previousAt !== null && problems.counts.new > 0;
    segments.push({ key: 'problems', text: `problems ${problems.counts.total}${fresh ? ` · ${problems.counts.new} new` : ''}`, tone: fresh ? 'text-attention' : undefined });
  }
  if (terminal.agentState !== 'none') segments.push({ key: 'agent', text: `agent ${terminal.agentState}`, tone: terminal.agentState === 'waiting' ? 'text-attention' : undefined });
  if (session) segments.push({ key: 'usage', text: terminalUsage(usage ?? null), tone: 'text-ink-muted' });
  if (session?.workItemRef) segments.push({ key: 'wi', text: session.workItemRef });
  return (
    <div aria-label="Status bar" className="flex flex-wrap border-t border-line bg-surface font-mono text-[12px]">
      {segments.map((s) => (
        <span key={s.key} className={cx('border-r border-line px-3 py-1.5', s.tone)}>
          {s.text}
        </span>
      ))}
    </div>
  );
}

export function NewTerminalMenu({ cwd, sessionId, compact, quiet }: { cwd: string | null; sessionId: string | null; compact?: boolean; quiet?: boolean }) {
  const shells = useTerminals((t) => t.shells);
  const createTerminal = useTerminals((t) => t.create);
  const agents = useStore((s) => s.agents);
  const remote = useStore((s) => !!currentWorkspace(s)?.remote);
  if (!cwd) return null;
  const make = (kind: 'smart' | 'plain', shell?: ShellKind) => void attempt(() => createTerminal({ kind, cwd, sessionId, ...(shell ? { shell } : {}) }));
  return (
    <Menu.Root>
      <Menu.Trigger asChild>
        <Button size="dense" variant={compact || quiet ? 'ghost' : 'primary'} aria-label="New terminal" icon={<Plus className="size-4" aria-hidden="true" />}>
          {compact ? null : 'New terminal'}
        </Button>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content sideOffset={6} className="z-50 min-w-56 rounded-[var(--radius)] ade-pop border border-line bg-[var(--surface-glass)] p-1 shadow-[var(--shadow-pop)] backdrop-blur-xl">
          {shells.map((s) => (
            <Menu.Item key={`smart-${s.id}`} onSelect={() => make('smart', s.id)} className="flex min-h-9 cursor-pointer items-center rounded-[var(--radius-small)] px-3 outline-none data-[highlighted]:bg-accent-tint">
              Smart · {s.label}
            </Menu.Item>
          ))}
          <Menu.Separator className="my-1 h-px bg-line" />
          {shells.map((s) => (
            <Menu.Item key={`plain-${s.id}`} onSelect={() => make('plain', s.id)} className="flex min-h-9 cursor-pointer items-center rounded-[var(--radius-small)] px-3 outline-none data-[highlighted]:bg-accent-tint">
              Plain · {s.label}
            </Menu.Item>
          ))}
          {sessionId ? <Menu.Separator className="my-1 h-px bg-line" /> : null}
          {sessionId
            ? agents
                .filter((a) => a.id !== 'fake' && (a.path || remote))
                .map((a) => (
                  <Menu.Item
                    key={a.id}
                    onSelect={() => void attempt(() => createTerminal({ kind: 'agent-ui', cwd, sessionId, command: [AGENT_COMMANDS[a.id as Exclude<AgentId, 'fake'>]], title: `${a.label} UI`, agentId: a.id }))}
                    className="flex min-h-9 cursor-pointer items-center rounded-[var(--radius-small)] px-3 outline-none data-[highlighted]:bg-accent-tint"
                  >
                    Start {a.label} UI
                  </Menu.Item>
                ))
            : null}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** SM-19: the Watch button for the next command, shown while nothing runs (the running header has its own). */
export function IdleWatch({ terminal }: { terminal: TerminalInfo & { exited: boolean } }) {
  const running = useTerminals((t) => (t.blocks[terminal.id] ?? EMPTY).some((b) => b.endedAt === null));
  if (running || terminal.kind === 'agent-ui') return null;
  return <WatchControl terminal={terminal} running={false} />;
}

export function TerminalBody({ terminal }: { terminal: TerminalInfo & { exited: boolean } }) {
  const watched = useTerminals((t) => !!t.attention[terminal.id]);
  const clearAttention = useTerminals((t) => t.clearAttention);
  return (
    <div className="flex h-full min-h-0 flex-col" onPointerDownCapture={watched ? () => clearAttention(terminal.id) : undefined}>
      <div className={cx('flex min-h-0 flex-1', ((terminal.kind === 'agent-ui' && terminal.agentState === 'waiting') || watched) && 'attention-ring border-2')}>
        {terminal.smart ? (
          // The terminal and its command blocks share the width; the divider is dragged and the split remembered.
          <SplitPane
            storageKey="ade.terminal.blocksShare"
            label="Resize the terminal and its command blocks"
            start={<TerminalView id={terminal.id} autoFocus />}
            end={
              <div className="relative h-full min-h-0">
                <SmartBlocks terminalId={terminal.id} />
                <CommandHelpPanel terminalId={terminal.id} />
              </div>
            }
          />
        ) : (
          <div className="min-h-0 min-w-0 flex-1">
            <TerminalView id={terminal.id} autoFocus />
          </div>
        )}
      </div>
      {terminal.smart ? <StatusBar terminal={terminal} /> : null}
    </div>
  );
}

/** Screen 2: terminal list by worktree, the active terminal and its blocks. */
export function TerminalsScreen() {
  const terminals = useTerminals((t) => t.terminals);
  const active = useTerminals((t) => t.active);
  const setActive = useTerminals((t) => t.setActive);
  const close = useTerminals((t) => t.close);
  const attention = useTerminals((t) => t.attention);
  const sessions = useStore((s) => s.sessions);
  const session = useStore(selectedSession);
  const workspace = useStore(currentWorkspace);
  const workspaces = useStore((s) => s.workspaces);
  const workspaceId = workspace?.id ?? null;
  const cwd = liveWorktree(session) ?? workspace?.rootPath ?? null;
  const [history, setHistory] = useState(false);
  // TM-01: the terminal whose name is being typed in the header.
  const [renaming, setRenaming] = useState<string | null>(null);
  const layout = useTerminalLayout();

  const groups = useMemo(() => {
    // By session, not by its title: two sessions can have the same one. A terminal of another repository says which.
    const map = new Map<string, { label: string; list: (TerminalInfo & { exited: boolean })[] }>();
    for (const t of Object.values(terminals)) {
      const home = terminalWorkspace(t, sessions, workspaces, platform());
      const elsewhere = home && home !== workspaceId ? workspaces.find((w) => w.id === home)?.name : undefined;
      const what = t.sessionId ? (maybeTitle(sessions[t.sessionId]) ?? 'Session') : 'Your checkout';
      const key = `${home ?? ''} ${t.sessionId ?? ''}`;
      const group = map.get(key) ?? { label: elsewhere ? `${what} · ${elsewhere}` : what, list: [] };
      group.list.push(t);
      map.set(key, group);
    }
    return [...map.entries()];
  }, [terminals, sessions, workspaces, workspaceId]);

  const current = active ? terminals[active] : undefined;
  return (
    <div className="flex h-full min-h-0">
      {/* With no terminal the list would be an empty column beside the empty state: the empty state alone offers New terminal. */}
      {groups.length || layout.offer ? (
        <aside aria-label="Terminals" className="flex w-72 shrink-0 flex-col gap-2 overflow-auto border-r border-line bg-surface p-3">
          {groups.map(([key, { label, list }]) => (
            <section key={key} className="flex flex-col gap-2">
              <SectionLabel>{label}</SectionLabel>
              {list.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActive(t.id)}
                  data-attention={attention[t.id] ? attention[t.id]!.reason : undefined}
                  className={cx(
                    'flex min-h-11 flex-col gap-0.5 rounded-[var(--radius)] border px-3 py-2 text-left',
                    attention[t.id]
                      ? 'attention-ring border-2 border-attention-line bg-attention-tint'
                      : t.agentState === 'waiting'
                        ? 'border-2 border-attention-line bg-attention-tint'
                        : t.id === active
                          ? 'border-2 border-accent bg-accent-tint'
                          : 'border-line',
                  )}
                >
                  <span className="font-semibold">{terminalLabel(t)}</span>
                  {t.sessionId ? <SessionLabel sessionId={t.sessionId} className="text-[12px]" /> : null}
                  {attention[t.id] ? (
                    <span className={cx('text-ink', attention[t.id]!.reason === 'failed' && 'font-semibold')}>{attention[t.id]!.text}</span>
                  ) : (
                    <span className="text-ink-muted">
                      {t.exited ? 'Exited' : t.agentState === 'waiting' ? 'Waiting for you' : t.agentState === 'working' ? 'Working' : t.watch ? 'Watching' : t.smart ? 'Smart' : 'Plain'}
                    </span>
                  )}
                </button>
              ))}
            </section>
          ))}
          <div className="mt-auto flex flex-col gap-2">
            {layout.offer ? (
              <div className="flex flex-col gap-1.5 rounded-[var(--radius)] border border-dashed border-accent p-2" role="status">
                <span className="text-[12px]">
                  {layout.offer.terminals.length} terminal(s) from your last session, with their scrollback.
                </span>
                <div className="flex flex-wrap gap-2">
                  <Button icon={<RotateCcw className="size-4" aria-hidden="true" />} size="dense" variant="primary" onClick={() => void layout.restore()}>
                    Restore terminals
                  </Button>
                  <Button size="dense" variant="ghost" onClick={layout.dismiss}>
                    Not now
                  </Button>
                </div>
              </div>
            ) : null}
            <Button icon={<History className="size-4" aria-hidden="true" />} size="dense" variant="ghost" onClick={() => setHistory(true)}>
              Command history
            </Button>
            <NewTerminalMenu cwd={cwd} sessionId={liveWorktree(session) ? session!.id : null} />
          </div>
        </aside>
      ) : null}
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        {current ? (
          <>
            <div className="flex items-center gap-2 border-b border-line bg-surface px-3 py-1.5">
              {renaming === current.id ? (
                <TerminalNameField terminal={current} done={() => setRenaming(null)} className="w-80 max-w-full" />
              ) : (
                <>
                  <span className="font-semibold" onDoubleClick={() => setRenaming(current.id)}>
                    {terminalLabel(current)}
                  </span>
                  <RenameTerminalButton terminal={current} start={() => setRenaming(current.id)} />
                </>
              )}
              {/* PL-11: the session this terminal belongs to, by its mark and name. */}
              {current.sessionId ? <SessionLabel sessionId={current.sessionId} className="text-[12px]" nameClassName="text-ink" /> : null}
              <Badge>{current.smart ? 'Smart' : current.kind === 'agent-ui' ? 'Agent UI' : 'Plain · no blocks, no status bar'}</Badge>
              <span className="truncate font-mono text-[12px] text-ink-muted">{current.cwd}</span>
              <span className="ml-auto" />
              <ContinueInSessions terminal={current} />
              <SubagentsButton terminal={current} />
              <IdleWatch terminal={current} />
              <TelegramAlertButton terminal={current} />
              <SavedCommands terminalId={current.id} disabled={current.exited || current.kind === 'agent-ui'} />
              <Tooltip label="Close terminal" description="Ends the shell and anything running in it">
                <Button size="icon" variant="ghost" aria-label="Close terminal" onClick={() => void close(current.id)}>
                  <X className="size-4" aria-hidden="true" />
                </Button>
              </Tooltip>
            </div>
            <SuggestionsBar terminal={current} />
            <AskBar terminal={current} />
            <div className="min-h-0 flex-1">
              <TerminalBody key={current.id} terminal={current} />
            </div>
          </>
        ) : (
          <EmptyState icon={<SquareTerminal className="size-5" />} title="No terminal open" body="Smart terminals turn every command into a block with its exit code. Plain terminals are just a shell." action={<NewTerminalMenu cwd={cwd} sessionId={liveWorktree(session) ? session!.id : null} />} />
        )}
      </main>
      <HistoryDialog open={history} onClose={() => setHistory(false)} terminalId={current && !current.exited ? current.id : null} />
    </div>
  );
}

/** Bottom strip in the sessions layout: the selected session's terminals (TM-02). */
export function TerminalPanel() {
  // PL-14: a pinned panel shows its own session's terminals; the others follow the selection.
  const session = usePanelSession();
  // Each terminal panel remembers its own tab, so two panels can show two terminals.
  const [own, setOwn] = useState<string | null>(null);
  const workspace = useStore(currentWorkspace);
  const terminals = useTerminals((t) => t.terminals);
  const active = useTerminals((t) => t.active);
  const setActive = useTerminals((t) => t.setActive);
  const close = useTerminals((t) => t.close);
  const attention = useTerminals((t) => t.attention);
  // TM-01: the tab whose name is being typed, and the tab whose menu is open (a right-click opens it too).
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const sessionId = liveWorktree(session) ? session!.id : null;
  const workspaces = useStore((s) => s.workspaces);
  // Without a session: the terminals of this repository's checkout, not those opened in another repository.
  const list = Object.values(terminals).filter((t) => t.sessionId === sessionId && (sessionId !== null || terminalWorkspace(t, {}, workspaces, platform()) === (workspace?.id ?? null)));
  const current = list.find((t) => t.id === own) ?? list.find((t) => t.id === active) ?? list[0];
  const cwd = liveWorktree(session) ?? workspace?.rootPath ?? null;
  const empty = list.length === 0;
  // One just opened (New terminal, a command from the message box) is shown, also after another tab was chosen here.
  const revealed = useTerminals((t) => t.revealed);
  const handled = useRef(revealed);
  useEffect(() => {
    if (!revealed || handled.current === revealed) return;
    handled.current = revealed;
    if (useTerminals.getState().terminals[revealed.id]?.sessionId === sessionId) setOwn(revealed.id);
  }, [revealed, sessionId]);
  useCollapseWhenEmpty(empty);
  if (empty) {
    // No terminals: a slim bar instead of an empty pane; the strip shrinks to fit it (useCollapseWhenEmpty).
    return (
      <section aria-label="Terminal" className="flex h-full min-h-0 items-start bg-surface-sunken">
        <div className="flex min-h-9 w-full items-center gap-2 px-3 text-[12px] text-ink-muted">
          <SquareTerminal className="size-4 shrink-0" aria-hidden="true" />
          <span className="truncate">{cwd ? 'Terminals · none in this worktree yet' : 'Open a repository to use terminals.'}</span>
          <NewTerminalMenu cwd={cwd} sessionId={sessionId} quiet />
        </div>
      </section>
    );
  }
  return (
    <section aria-label="Terminal" className="flex h-full min-h-0 flex-col bg-surface-sunken">
      <div className="flex flex-wrap items-center gap-1 border-b border-line px-2">
        {list.map((t) => (
          <span
            key={t.id}
            className="group flex items-center"
            onContextMenu={(e) => {
              e.preventDefault();
              setMenuFor(t.id);
            }}
          >
            {renaming === t.id ? (
              <TerminalNameField terminal={t} done={() => setRenaming(null)} size="sm" className="w-64 py-1" />
            ) : (
              <button
                type="button"
                onClick={() => {
                  setOwn(t.id);
                  setActive(t.id);
                }}
                onDoubleClick={() => setRenaming(t.id)}
                className={cx(
                  'min-h-9 border-b-2 px-3 text-[12.5px]',
                  current?.id === t.id ? 'border-accent text-ink' : 'border-transparent text-ink-muted',
                  (t.agentState === 'waiting' || attention[t.id]) && 'text-attention',
                  attention[t.id] && 'attention-ring rounded-t-[var(--radius-small)] border-2 font-semibold',
                )}
              >
                {t.sessionId ? <SessionMarkOf sessionId={t.sessionId} className="mr-1.5 align-middle" /> : null}
                {terminalLabel(t)}
                {attention[t.id] ? ` · ${attention[t.id]!.text}` : t.agentState === 'waiting' ? ' · waiting' : ''}
              </button>
            )}
            <TerminalTabMenu
              terminal={t}
              open={menuFor === t.id}
              onOpenChange={(o) => setMenuFor(o ? t.id : null)}
              rename={() => {
                setOwn(t.id);
                setActive(t.id);
                setRenaming(t.id);
              }}
              close={() => void close(t.id)}
              // Always there on the shown tab; on the others it shows on hover, on focus and while its menu is open.
              className={current?.id === t.id ? undefined : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100'}
            />
            <button type="button" aria-label={`Close ${terminalLabel(t)}`} onClick={() => void close(t.id)} className="min-h-9 min-w-7 text-ink-muted hover:text-ink">
              ×
            </button>
          </span>
        ))}
        <NewTerminalMenu cwd={cwd} sessionId={sessionId} compact />
        {current ? (
          <span className="ml-auto flex items-center gap-1">
            <ContinueInSessions terminal={current} />
            <SubagentsButton terminal={current} />
            <IdleWatch terminal={current} />
            <TelegramAlertButton terminal={current} />
          </span>
        ) : null}
      </div>
      <div className="min-h-0 flex-1">{current ? <TerminalBody key={current.id} terminal={current} /> : null}</div>
    </section>
  );
}

/** The strip's height while it holds just the slim bar: the dock's tab row plus one 36 px row. */
const COLLAPSED_HEIGHT = 76;
const OPEN_HEIGHT = 240;

/**
 * Collapses the terminal strip to its slim bar while it has no terminals, and gives it its height back when one
 * opens. Only when the strip is a group of its own, so a terminal tab beside other panels never resizes them.
 */
function useCollapseWhenEmpty(empty: boolean) {
  const api = useContext(PanelApiContext);
  const before = useRef<number | null>(null);
  useEffect(() => {
    if (!api || api.group.panels.length !== 1) return;
    if (empty) {
      if (api.height > COLLAPSED_HEIGHT + 24) before.current = api.height;
      api.group.api.setConstraints({ minimumHeight: COLLAPSED_HEIGHT });
      api.group.api.setSize({ height: COLLAPSED_HEIGHT });
    } else if (api.height <= COLLAPSED_HEIGHT + 24) {
      api.group.api.setSize({ height: before.current ?? OPEN_HEIGHT });
    }
  }, [api, empty]);
}

/** WA-13: the context fill when the agent reports it (as the session header's chip says), else counted tokens. */
function terminalUsage(usage: { inputTokens: number | null; contextUsed?: number | null; contextSize?: number | null } | null): string {
  if (usage?.contextUsed != null && usage.contextSize) return `context ${Math.min(100, Math.round((usage.contextUsed / usage.contextSize) * 100))}%`;
  if (usage?.inputTokens != null) return `${usage.inputTokens.toLocaleString('en-GB')} tokens`;
  return 'usage not reported';
}
