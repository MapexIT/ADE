import { maybeTitle } from '@ade/session-core';
import { ClearHistoryButton, DeleteEntryButton } from '../ClearHistoryButton.tsx';
import { ClipboardPaste, Play, Sparkles, X } from 'lucide-react';
import { Badge, Button, cx } from '@ade/ui';
import type { AgentId, HistoryEntry, Session, TerminalInfo, TerminalLayout } from '@ade/contracts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { terminalWorkspace } from '../../lib/telegram-alert-state.ts';
import { host, platform } from '../../lib/bridge.ts';
import { runInTerminal } from '../../lib/guards.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { isRunTerminal } from '../../lib/runs.ts';
import { layoutOf, restoredScrollback } from '../../lib/terminal-layout.ts';
import { scrollback, seedScrollback, useTerminals } from '../../lib/terminals.ts';
import { inputClass, Modal } from '../Modal.tsx';
import { preferredAgentId } from '../../lib/default-agent.ts';
import { Tooltip } from '../Tooltip.tsx';

/** SM-09: commands an agent proposed, waiting as pending blocks. Run (Enter on the button) or dismiss. */
export function SuggestionsBar({ terminal }: { terminal: TerminalInfo }) {
  const all = useStore((s) => s.suggestions);
  const pending = all.filter((s) => s.terminalId === terminal.id || (s.sessionId !== null && s.sessionId === terminal.sessionId && s.terminalId === null)).slice(-3);
  const dismiss = (id: string) => useStore.setState((s) => ({ suggestions: s.suggestions.filter((x) => x.id !== id) }));
  if (!pending.length || terminal.kind === 'agent-ui') return null;
  return (
    <section aria-label="Suggested commands" className="flex flex-col gap-1 border-b border-line bg-surface px-3 py-2">
      {pending.map((s, i) => (
        <div key={s.id} className="flex items-center gap-2 rounded-[var(--radius-small)] border border-dashed border-accent px-2 py-1">
          <span className="text-[12px] text-ink-muted">Suggested by {s.from}</span>
          <Tooltip label={s.command}><code className="min-w-0 flex-1 truncate font-mono text-[12.5px]">
            {s.command}
          </code></Tooltip>
          <Button icon={<Play className="size-4" aria-hidden="true" />}
            size="dense"
            variant="primary"
            autoFocus={i === pending.length - 1}
            onClick={() => {
              dismiss(s.id);
              runInTerminal(terminal.id, s.command);
            }}
          >
            Run
          </Button>
          <Button icon={<X className="size-4" aria-hidden="true" />} size="dense" variant="ghost" onClick={() => dismiss(s.id)} aria-label={`Dismiss ${s.command}`}>
            Dismiss
          </Button>
        </div>
      ))}
    </section>
  );
}

/** SM-10: a question drafted into a command by the chosen agent (read-only); it lands as a suggestion. */
export function AskBar({ terminal }: { terminal: TerminalInfo }) {
  const allAgents = useStore((s) => s.agents);
  const agents = useMemo(() => allAgents.filter((a) => a.health === 'ready'), [allAgents]);
  const toast = useStore((s) => s.toast);
  const [agentId, setAgentId] = useState<AgentId | ''>('');
  const [question, setQuestion] = useState('');
  const [working, setWorking] = useState(false);
  useEffect(() => {
    setAgentId((cur) => (cur && agents.some((a) => a.id === cur) ? cur : preferredAgentId(agents)));
  }, [agents]);
  // HI-17: the drafting agent runs on this computer, where a remote folder does not exist.
  const remote = useStore((s) => !!s.workspaces.find((w) => w.id === terminal.workspaceId)?.remote);
  if (terminal.kind === 'agent-ui' || remote || !agents.length) return null;
  const ask = async () => {
    if (!agentId || !question.trim()) return;
    setWorking(true);
    const res = await attempt(() => host.call('terminal.draftCommand', { agentId, question: question.trim(), cwd: terminal.cwd, shell: terminal.shell }));
    setWorking(false);
    if (!res) return;
    if (!res.command) return toast('The agent did not propose a command.', 'danger');
    setQuestion('');
    const from = agents.find((a) => a.id === agentId)?.label ?? 'an agent';
    useStore.setState((s) => ({ suggestions: [...s.suggestions, { id: crypto.randomUUID(), terminalId: terminal.id, sessionId: null, command: res.command!, from }].slice(-20) }));
  };
  return (
    <form
      aria-label="Ask for a command"
      className="flex items-center gap-2 border-b border-line bg-surface px-3 py-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        void ask();
      }}
    >
      <label htmlFor={`ask-${terminal.id}`} className="sr-only">
        Describe the command you need
      </label>
      <input id={`ask-${terminal.id}`} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Ask for a command, for example: find the five largest files" className={cx(inputClass, 'min-h-9 flex-1')} />
      <label htmlFor={`ask-agent-${terminal.id}`} className="sr-only">
        Agent that drafts the command
      </label>
      <select id={`ask-agent-${terminal.id}`} value={agentId} onChange={(e) => setAgentId(e.target.value as AgentId)} className={cx(inputClass, 'min-h-9 w-40')}>
        {agents.map((a) => (
          <option key={a.id} value={a.id}>
            {a.label}
          </option>
        ))}
      </select>
      <Button busy={working} icon={<Sparkles className="size-4" aria-hidden="true" />} size="dense" type="submit" disabled={working || !question.trim()}>
        {working ? 'Drafting…' : 'Draft'}
      </Button>
    </form>
  );
}

const SOURCE_LABEL: Record<HistoryEntry['source'], string> = { terminal: 'Terminal', run: 'Run', agent: 'Agent', powershell: 'PowerShell history', bash: 'Bash history' };
const savedByShell = (r: HistoryEntry) => r.source === 'powershell' || r.source === 'bash';

/** SM-11: one search over terminal commands, runs and the commands agents ran, in every worktree. */
export function HistoryDialog({ open, onClose, terminalId }: { open: boolean; onClose: () => void; terminalId: string | null }) {
  const workspaceId = useStore((s) => s.workspaceId);
  const sessions = useStore((s) => s.sessions);
  const [query, setQuery] = useState('');
  const [all, setAll] = useState(false);
  const [results, setResults] = useState<HistoryEntry[]>([]);
  const [epoch, setEpoch] = useState(0);
  /** The row Up and Down choose and Enter pastes, as at a shell prompt. */
  const [sel, setSel] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => setSel(0), [results]);
  const paste = (r: HistoryEntry | undefined) => {
    if (!terminalId || !r) return;
    runInTerminal(terminalId, r.command, { enter: false });
    onClose();
  };
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => {
      void host.call('history.search', { query, ...(all || !workspaceId ? {} : { workspaceId }) }).then(setResults).catch(() => setResults([]));
    }, 150);
    return () => clearTimeout(t);
  }, [open, query, all, workspaceId, epoch]);
  /** HI-13: forgets terminal commands (one, or all in this scope). Runs and agent commands go with their run or session. */
  const forget = async (commands?: string[]) => {
    const scope = all || !workspaceId ? {} : { workspaceId };
    const res = await attempt(() => host.call('history.clear', commands ? { ...scope, commands } : scope));
    if (!res) return;
    if (!commands) useStore.getState().toast(res.deleted === 1 ? 'Forgot 1 terminal command.' : `Forgot ${res.deleted} terminal commands.`);
    setEpoch((n) => n + 1);
  };
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()} title="Command history" description="Commands from your terminals, runs and agents in every worktree, and the history PowerShell and bash saved themselves." wide>
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <label htmlFor="history-q" className="sr-only">
            Search commands
          </label>
          <input
            id="history-q"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                e.preventDefault();
                const next = Math.max(0, Math.min(results.length - 1, sel + (e.key === 'ArrowDown' ? 1 : -1)));
                setSel(next);
                listRef.current?.querySelector(`[data-row="${next}"]`)?.scrollIntoView({ block: 'nearest' });
              } else if (e.key === 'Enter' && results[sel]) {
                e.preventDefault();
                paste(results[sel]);
              }
            }}
            aria-describedby="history-keys"
            placeholder="Search commands"
            className={cx(inputClass, 'flex-1')}
          />
          <label className="flex min-h-11 items-center gap-2 text-[13px]">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} className="size-4 accent-[var(--accent)]" />
            Every repository
          </label>
          {results.some((r) => r.source === 'terminal') ? <ClearHistoryButton confirmLabel="Forget terminal commands" onConfirm={() => forget()} /> : null}
        </div>
        <p id="history-keys" className="m-0 text-[12px] text-ink-muted">
          Up and Down choose a command{terminalId ? '; Enter pastes it into the terminal without running it' : ''}.{' '}
          {results[sel] ? <span className="sr-only">Chosen: {results[sel].command}</span> : null}
        </p>
        <p className="m-0 text-[12px] text-ink-muted">Clearing forgets commands typed in terminals. Runs are deleted from Run history, and agent commands with their session.</p>
        {results.length === 0 ? <p className="m-0 text-ink-muted">No matching commands.</p> : null}
        <ul ref={listRef} className="m-0 flex max-h-[55vh] list-none flex-col gap-1 overflow-auto p-0">
          {results.map((r, i) => (
            <li
              key={`${r.source}:${r.command}:${i}`}
              data-row={i}
              data-chosen={i === sel || undefined}
              aria-current={i === sel || undefined}
              onMouseEnter={() => setSel(i)}
              className={cx('flex items-center gap-2 rounded-[var(--radius-small)] border px-2 py-1.5', i === sel ? 'border-accent bg-accent-tint' : 'border-line')}
            >
              <Badge tone={r.source === 'agent' ? 'accent' : 'neutral'}>{SOURCE_LABEL[r.source]}</Badge>
              <Tooltip label={r.command}><code className="min-w-0 flex-1 truncate font-mono text-[12.5px]">
                {r.command}
              </code></Tooltip>
              <span className="text-[12px] text-ink-muted">
                {savedByShell(r) ? 'saved by the shell' : `${r.sessionId ? (maybeTitle(sessions[r.sessionId]) ?? 'a session') : 'your checkout'} · ${new Date(r.at).toLocaleDateString('en-GB')}`}
              </span>
              {r.exitCode !== null && r.exitCode !== 0 ? <Badge tone="danger">exit {r.exitCode}</Badge> : null}
              <Button icon={<ClipboardPaste className="size-4" aria-hidden="true" />}
                size="dense"
                disabled={!terminalId}
                onClick={() => paste(r)}
              >
                Paste
              </Button>
              {r.source === 'terminal' ? <DeleteEntryButton label={`Forget ${r.command}`} onDelete={() => void forget([r.command])} /> : null}
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}

/**
 * SM-13: saves the workspace's terminals (with scrollback) as they change, and offers to restore them when the
 * workspace opens without any.
 */
export function useTerminalLayout() {
  const workspaceId = useStore((s) => s.workspaceId);
  const sessions = useStore((s) => s.sessions);
  const [saved, setSaved] = useState<TerminalLayout | null>(null);
  const none = useTerminals((t) => !ownShells(t.terminals, sessions, workspaceId).length);

  useEffect(() => {
    let live = true;
    setSaved(null);
    // Saved since ADE started: those terminals are open now, or the user closed them.
    if (!workspaceId || savedNow.has(workspaceId)) return;
    void host.call('layout.get', { workspaceId }).then((l) => live && setSaved(l)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [workspaceId]);

  const offer = saved && none && saved.terminals.length ? saved : null;
  const restore = async () => {
    if (!offer) return;
    restoring = true;
    try {
      const create = useTerminals.getState().create;
      const ids: string[] = [];
      for (const t of offer.terminals) {
        if (t.sessionId && !sessions[t.sessionId]) continue;
        const info = await attempt(() => create({ kind: t.kind, cwd: t.cwd, sessionId: t.sessionId, workspaceId, ...(t.shell ? { shell: t.shell as never } : {}), title: t.title, ...(t.telegram !== undefined ? { telegram: t.telegram } : {}), ...(t.name ? { name: t.name } : {}) }));
        if (info) {
          seedScrollback(info.id, restoredScrollback(t.scrollback));
          ids.push(info.id);
        }
      }
      const pick = ids[offer.activeIndex] ?? ids[0];
      if (pick) useTerminals.getState().setActive(pick);
      setSaved(null);
    } finally {
      restoring = false;
    }
  };
  return { offer, restore, dismiss: () => setSaved(null) };
}

/** True while saved terminals are being opened again: a layout with half of them must not replace the saved one. */
let restoring = false;
/** Workspaces whose layout was saved since ADE started. */
const savedNow = new Set<string>();

/** The shells of a workspace: those of its sessions, and those opened in it without one. */
const ownShells = (all: ReturnType<typeof useTerminals.getState>['terminals'], sessions: Record<string, Session>, workspaceId: string | null) =>
  Object.values(all).filter((t) => !t.exited && t.kind !== 'agent-ui' && (t.sessionId ? !!sessions[t.sessionId] : terminalWorkspace(t, sessions, useStore.getState().workspaces, platform()) === workspaceId));

/** SM-13: saves the open workspace's terminals while ADE runs, whichever page is shown. */
export function KeepTerminalLayout() {
  const workspaceId = useStore((s) => s.workspaceId);
  const sessions = useStore((s) => s.sessions);
  const terminals = useTerminals((t) => t.terminals);
  const active = useTerminals((t) => t.active);
  const mine = ownShells(terminals, sessions, workspaceId);
  // Closed by the user, not ended with ADE (those stay in the list as exited): next time there is nothing to bring back.
  const allClosed = !mine.length && !Object.values(terminals).some((t) => (t.sessionId ? !!sessions[t.sessionId] : terminalWorkspace(t, sessions, useStore.getState().workspaces, platform()) === workspaceId));

  // Save a few seconds after the terminals change, and every 30 seconds for the scrollback.
  // SM-22: a changed Telegram switch is saved with the terminal, like a new terminal; TM-01: so is a new name.
  const key = mine.map((t) => `${t.id}:${t.telegram}:${t.name ?? ''}`).join(',');
  useEffect(() => {
    if (!workspaceId || (!mine.length && !(allClosed && savedNow.has(workspaceId)))) return;
    const save = () => {
      if (restoring) return;
      savedNow.add(workspaceId);
      // As they are now: a terminal may have moved to another folder since this effect ran.
      const layout = layoutOf(ownShells(useTerminals.getState().terminals, useStore.getState().sessions, workspaceId), active, scrollback, isRunTerminal);
      void host.call('layout.save', { workspaceId, layout }).catch(() => undefined);
    };
    const first = setTimeout(save, 3000);
    const every = setInterval(save, 30_000);
    return () => {
      clearTimeout(first);
      clearInterval(every);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId, key, active, allClosed]);

  return null;
}
