import { Ban, Bot, Check, Clock, CornerLeftUp, LoaderCircle, Network, X } from 'lucide-react';
import { Badge, Button, cx, SectionLabel } from '@ade/ui';
import type { Session } from '@ade/contracts';
import {
  currentActivity,
  emptySubagents,
  stepText,
  SUBAGENT_STATUS_LABELS,
  subagentDigest,
  subagentOrder,
  type Subagent,
  type SubagentState,
  type SubagentStatus,
  type SubagentStep,
} from '@ade/session-core';
import { useMemo, useRef, type KeyboardEvent } from 'react';
import { agentLabel, elapsed, TOOL_STATUS_LABELS } from '../../lib/format.ts';
import { useStore } from '../../lib/store.ts';
import { useTick } from '../../lib/teams.ts';
import { CLI_POLL_MS, useCliSubagents } from '../../lib/subagents.ts';
import { Modal } from '../Modal.tsx';
import { ToolContentView, TOOL_KIND_LABELS } from './TimelineItems.tsx';

const EMPTY_STATE = emptySubagents();
const live = (s: SubagentStatus) => s === 'running' || s === 'background';

/** Status as an icon plus words; violet while it runs, white for the rest (no traffic-light colours). */
export function SubagentStatusIcon({ status, className }: { status: SubagentStatus; className?: string }) {
  const c = cx('size-4 shrink-0', className);
  if (status === 'running') return <LoaderCircle className={cx(c, 'text-accent motion-safe:animate-spin')} aria-hidden="true" />;
  if (status === 'background') return <Clock className={cx(c, 'text-accent')} aria-hidden="true" />;
  if (status === 'finished') return <Check className={cx(c, 'text-ink-muted')} aria-hidden="true" />;
  if (status === 'failed') return <X className={cx(c, 'text-ink')} aria-hidden="true" />;
  return <Ban className={cx(c, 'text-ink-muted')} aria-hidden="true" />;
}

const nameOf = (a: Subagent) => a.description ?? a.title;

/** SA-01: the tree of sub-agents with live status, and the selected one's prompt, activity and summary. */
export function SubagentMonitor({ state, selected, onSelect }: { state: SubagentState; selected: string | null; onSelect: (id: string) => void }) {
  const list = useMemo(() => subagentOrder(state), [state]);
  const running = list.some((a) => live(a.status));
  // Re-render each second for elapsed times while something runs.
  useTick(running ? 1000 : 60_000);
  const current = (selected && state.byId[selected]) || list.find((a) => live(a.status)) || list[0] || null;
  const treeRef = useRef<HTMLUListElement>(null);

  const move = (e: KeyboardEvent<HTMLUListElement>) => {
    if (!current) return;
    const at = list.findIndex((a) => a.id === current.id);
    let next: Subagent | undefined;
    if (e.key === 'ArrowDown') next = list[Math.min(list.length - 1, at + 1)];
    else if (e.key === 'ArrowUp') next = list[Math.max(0, at - 1)];
    else if (e.key === 'Home') next = list[0];
    else if (e.key === 'End') next = list.at(-1);
    else if (e.key === 'ArrowLeft' && current.parentId) next = state.byId[current.parentId];
    else if (e.key === 'ArrowRight' && current.children[0]) next = state.byId[current.children[0]];
    else return;
    e.preventDefault();
    if (next) {
      onSelect(next.id);
      treeRef.current?.querySelector<HTMLElement>(`[data-subagent="${CSS.escape(next.id)}"]`)?.focus();
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ul
        ref={treeRef}
        role="tree"
        aria-label="Sub-agents"
        onKeyDown={move}
        className="m-0 flex max-h-[38%] shrink-0 list-none flex-col gap-1 overflow-auto border-b border-line p-2"
      >
        {list.map((a) => {
          const isSel = current?.id === a.id;
          const activity = currentActivity(state, a);
          return (
            <li
              key={a.id}
              role="treeitem"
              aria-level={a.depth + 1}
              aria-label={`${nameOf(a)}, ${SUBAGENT_STATUS_LABELS[a.status].toLowerCase()}${a.agentType ? `, ${a.agentType}` : ''}${activity ? `, ${activity}` : ''}`}
              aria-selected={isSel}
              tabIndex={isSel ? 0 : -1}
              data-subagent={a.id}
              data-status={a.status}
              onClick={() => onSelect(a.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelect(a.id);
                }
              }}
              style={{ paddingLeft: `${8 + a.depth * 16}px` }}
              className={cx(
                'flex cursor-pointer flex-col gap-0.5 rounded-[var(--radius-small)] border py-1.5 pr-2 transition-colors duration-150 ease-out focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent',
                isSel ? 'border-accent bg-accent-tint' : 'border-transparent hover:bg-surface-raised',
              )}
            >
              <span className="flex min-w-0 items-center gap-2">
                {a.depth > 0 ? <CornerLeftUp className="size-3.5 shrink-0 rotate-90 text-ink-muted" aria-hidden="true" /> : null}
                <SubagentStatusIcon status={a.status} />
                <span className={cx('min-w-0 flex-1 truncate', a.status === 'failed' && 'font-semibold')}>{nameOf(a)}</span>
                <span className="shrink-0 text-[12px] text-ink-muted tabular-nums">{elapsed(a.startedAt, a.endedAt)}</span>
              </span>
              <span className="flex min-w-0 items-center gap-2 pl-6 text-[12px] text-ink-muted">
                <span className="shrink-0">{SUBAGENT_STATUS_LABELS[a.status]}</span>
                {a.agentType ? <span className="shrink-0">· {a.agentType}</span> : null}
                {activity ? <span className="min-w-0 truncate">· {activity}</span> : null}
              </span>
            </li>
          );
        })}
      </ul>
      {current ? <SubagentDetails state={state} agent={current} onSelect={onSelect} /> : null}
    </div>
  );
}

function SubagentDetails({ state, agent: a, onSelect }: { state: SubagentState; agent: Subagent; onSelect: (id: string) => void }) {
  const activity = currentActivity(state, a);
  const parent = a.parentId ? state.byId[a.parentId] : null;
  return (
    <section aria-label={`Sub-agent: ${nameOf(a)}`} className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3" data-testid="subagent-details">
      <div className="flex flex-wrap items-center gap-2">
        <SubagentStatusIcon status={a.status} />
        <h3 className="m-0 min-w-0 flex-1 text-[14px] font-semibold break-words">{nameOf(a)}</h3>
        <Badge tone={live(a.status) ? 'accent' : 'neutral'}>{SUBAGENT_STATUS_LABELS[a.status]}</Badge>
        {a.agentType ? <Badge>{a.agentType}</Badge> : null}
        <span className="text-[12px] text-ink-muted tabular-nums">{elapsed(a.startedAt, a.endedAt)}</span>
      </div>
      {parent ? (
        <div>
          <Button size="dense" variant="ghost" onClick={() => onSelect(parent.id)} icon={<CornerLeftUp className="size-4" aria-hidden="true" />}>
            Started by {nameOf(parent)}
          </Button>
        </div>
      ) : null}
      {activity ? (
        <p className="m-0 rounded-[var(--radius-small)] border border-accent/40 bg-accent-tint px-2.5 py-1.5" role="status" aria-live="polite">
          Now: {activity}
        </p>
      ) : null}
      {a.status === 'background' ? <p className="m-0 text-[12px] text-ink-muted">Started in the background. ADE sees what it does but the agent does not report when it ends.</p> : null}
      <section aria-label="Starting prompt" className="flex flex-col gap-1.5">
        <SectionLabel>Starting prompt</SectionLabel>
        {a.prompt ? (
          <pre className="m-0 max-h-48 overflow-auto rounded-[var(--radius-small)] border border-line bg-surface-sunken p-2 font-sans text-[13px] whitespace-pre-wrap text-ink">{a.prompt}</pre>
        ) : (
          <p className="m-0 text-ink-muted">Not reported by the agent.</p>
        )}
      </section>
      {live(a.status) ? null : <SubagentSummary agent={a} />}
      <section aria-label="Activity" className="flex flex-col gap-1.5">
        <SectionLabel>Activity · {a.steps.length} {a.steps.length === 1 ? 'step' : 'steps'}</SectionLabel>
        {a.steps.length ? (
          <ol className="m-0 flex list-none flex-col gap-2 p-0">
            {a.steps.map((s) => (
              <li key={s.key}>
                <StepView step={s} state={state} onSelect={onSelect} />
              </li>
            ))}
          </ol>
        ) : (
          <p className="m-0 text-ink-muted">Nothing yet.</p>
        )}
      </section>
    </section>
  );
}

function SubagentSummary({ agent: a }: { agent: Subagent }) {
  const d = subagentDigest(a);
  const list = (items: string[], none = 'None') =>
    items.length ? (
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0 font-mono text-[12px]">
        {items.slice(0, 30).map((x, i) => (
          <li key={i} className="break-all">
            {x}
          </li>
        ))}
        {items.length > 30 ? <li className="font-sans text-ink-muted">and {items.length - 30} more</li> : null}
      </ul>
    ) : (
      <span className="text-ink-muted">{none}</span>
    );
  return (
    <section aria-label="Summary" className="flex flex-col gap-2 rounded-[var(--radius)] border border-line bg-surface p-3">
      <SectionLabel>Summary</SectionLabel>
      {a.result ? <div className="max-h-56 overflow-auto whitespace-pre-wrap">{a.result}</div> : <p className="m-0 text-ink-muted">No final report.</p>}
      <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 text-[13px]">
        <dt className="text-ink-muted">Duration</dt>
        <dd className="m-0">{d.durationMs === null ? 'Not reported' : elapsed(a.startedAt, a.endedAt)}</dd>
        <dt className="text-ink-muted">Tool calls</dt>
        <dd className="m-0">
          {d.toolCalls}
          {d.byKind.length ? ` (${d.byKind.map((k) => `${k.count} ${(TOOL_KIND_LABELS[k.kind] ?? 'Tool').toLowerCase()}`).join(', ')})` : ''}
        </dd>
        <dt className="text-ink-muted">Files changed</dt>
        <dd className="m-0">{list(d.filesChanged)}</dd>
        <dt className="text-ink-muted">Files read</dt>
        <dd className="m-0">{list(d.filesRead)}</dd>
        <dt className="text-ink-muted">Commands</dt>
        <dd className="m-0">{list(d.commands)}</dd>
        <dt className="text-ink-muted">Errors</dt>
        <dd className={cx('m-0', d.errors.length > 0 && 'font-semibold')}>{list(d.errors)}</dd>
        {d.subagents ? (
          <>
            <dt className="text-ink-muted">Sub-agents</dt>
            <dd className="m-0">{d.subagents}</dd>
          </>
        ) : null}
      </dl>
    </section>
  );
}

function StepView({ step: s, state, onSelect }: { step: SubagentStep; state: SubagentState; onSelect: (id: string) => void }) {
  if (s.kind === 'message' || s.kind === 'thought') {
    return (
      <div className={cx('rounded-[var(--radius-small)] px-2.5 py-1.5', s.kind === 'thought' ? 'border-l-2 border-line text-ink-muted' : 'bg-surface')}>
        <div className="text-[11px] font-semibold tracking-[0.06em] text-ink-muted uppercase">{s.kind === 'message' ? 'Message' : 'Thinking'}</div>
        <div className="whitespace-pre-wrap">{stepText(s)}</div>
      </div>
    );
  }
  if (s.kind === 'subagent') {
    const child = state.byId[s.id];
    if (!child) return null;
    return (
      <button
        type="button"
        onClick={() => onSelect(child.id)}
        className="flex w-full items-center gap-2 rounded-[var(--radius-small)] border border-accent/50 px-2.5 py-1.5 text-left hover:bg-accent-tint focus-visible:outline-2 focus-visible:outline-accent"
      >
        <Network className="size-4 shrink-0 text-accent" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">Started sub-agent: {nameOf(child)}</span>
        <span className="text-[12px] text-ink-muted">{SUBAGENT_STATUS_LABELS[child.status]}</span>
      </button>
    );
  }
  if (s.kind !== 'tool') return null;
  return (
    <div className="flex flex-col gap-1.5 rounded-[var(--radius-small)] border border-line px-2.5 py-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">{TOOL_KIND_LABELS[s.toolKind] ?? 'Tool'}</span>
        <span className="min-w-0 flex-1 font-mono text-[12px] break-all">{s.title}</span>
        <span className={cx('text-[12px]', s.status === 'failed' ? 'font-semibold text-ink' : s.status === 'in_progress' || s.status === 'pending' ? 'text-accent-soft' : 'text-ink-muted')}>
          {TOOL_STATUS_LABELS[s.status]}
        </span>
      </div>
      {s.locations.length && !s.title.includes(s.locations[0]!.replace(/:\d+$/, '')) ? <div className="font-mono text-[12px] text-ink-muted">{s.locations.join(', ')}</div> : null}
      {s.content.map((c, i) => (
        <ToolContentView key={i} content={c} />
      ))}
    </div>
  );
}

function SessionSource({ sessionId, agentId }: { sessionId: string; agentId: Session['agentId'] }) {
  const state = useStore((s) => s.views[sessionId]?.subagents ?? EMPTY_STATE);
  const panel = useStore((s) => s.subagents);
  const set = useStore((s) => s.set);
  if (!Object.keys(state.byId).length) {
    return (
      <p className="m-0 p-3 text-ink-muted" data-testid="subagents-empty">
        {state.reported === false
          ? `Not supported by this agent. ${agentLabel(agentId)} does not tell ADE which sub-agent an update comes from.`
          : 'No sub-agents yet. When the agent starts one, it shows here with what it is doing, live.'}
      </p>
    );
  }
  return <SubagentMonitor state={state} selected={panel?.selected ?? null} onSelect={(id) => panel && set({ subagents: { ...panel, selected: id } })} />;
}

function CliSource({ cwd }: { cwd: string | null }) {
  const cli = useCliSubagents(cwd);
  const panel = useStore((s) => s.subagents);
  const set = useStore((s) => s.set);
  if (cli.status === 'loading') return <p className="m-0 p-3 text-ink-muted">Reading Claude Code’s transcript…</p>;
  if (cli.status === 'none') return <p className="m-0 p-3 text-ink-muted" data-testid="subagents-empty">{cli.reason}</p>;
  if (!Object.keys(cli.state.byId).length) return <p className="m-0 p-3 text-ink-muted" data-testid="subagents-empty">No sub-agents in Claude Code’s current conversation yet.</p>;
  return <SubagentMonitor state={cli.state} selected={panel?.selected ?? null} onSelect={(id) => panel && set({ subagents: { ...panel, selected: id } })} />;
}

const CLI_NOTE = `Read from the transcript Claude Code writes for this folder, every ${CLI_POLL_MS / 1000} s. A sub-agent that stopped without saying so may still show as running.`;

/** SA-01 / SA-02: the sub-agent pane beside the session timeline. */
export function SessionSubagents({ session }: { session: Session }) {
  const panel = useStore((s) => s.subagents);
  const set = useStore((s) => s.set);
  if (!panel || panel.sessionId !== session.id) return null;
  const cwd = panel.cwd ?? session.worktreePath;
  // Claude Code as a CLI keeps transcripts ADE can read; other agents' CLIs are not supported.
  const cliOffered = session.agentId === 'claude-code' || panel.source === 'cli';
  return (
    <aside aria-label="Sub-agents" className="ade-pane-in flex w-[44%] max-w-[640px] min-w-[320px] shrink-0 flex-col border-l border-line bg-surface-sunken">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <Bot className="size-4 text-accent" aria-hidden="true" />
        <h2 className="m-0 text-[14px] font-semibold">Sub-agents</h2>
        {cliOffered ? (
          <div role="radiogroup" aria-label="Source" className="ml-2 flex gap-0.5 rounded-[var(--radius)] border border-line bg-surface p-0.5">
            {(
              [
                ['session', 'This session'],
                ['cli', 'Claude Code CLI'],
              ] as const
            ).map(([source, label]) => (
              <button
                key={source}
                type="button"
                role="radio"
                aria-checked={panel.source === source}
                onClick={() => set({ subagents: { ...panel, source, selected: null } })}
                className={cx('min-h-7 rounded-[var(--radius-small)] px-2.5 text-[12px]', panel.source === source ? 'bg-accent-tint font-semibold text-ink' : 'text-ink-muted hover:text-ink')}
              >
                {label}
              </button>
            ))}
          </div>
        ) : null}
        <Button size="dense" variant="ghost" className="ml-auto" onClick={() => set({ subagents: null })} icon={<X className="size-4" aria-hidden="true" />}>
          Close
        </Button>
      </div>
      {panel.source === 'cli' ? <p className="m-0 border-b border-line px-3 py-1.5 text-[12px] text-ink-muted">{CLI_NOTE}</p> : null}
      {panel.source === 'cli' ? <CliSource cwd={cwd} /> : <SessionSource sessionId={session.id} agentId={session.agentId} />}
    </aside>
  );
}

/** SA-02: a terminal outside any session opened the view; it shows in a dialog. */
export function SubagentDialog() {
  const panel = useStore((s) => s.subagents);
  const set = useStore((s) => s.set);
  const open = !!panel && panel.sessionId === null;
  return (
    <Modal open={open} onOpenChange={(o) => !o && set({ subagents: null })} title="Sub-agents · Claude Code in the terminal" description={CLI_NOTE} wide>
      <div className="flex h-[60vh] min-h-0 flex-col">{open ? <CliSource cwd={panel.cwd} /> : null}</div>
    </Modal>
  );
}

/** SA-01: the header button that opens the pane, with how many sub-agents there are and how many run. */
export function SubagentsToggle({ session }: { session: Session }) {
  const total = useStore((s) => Object.keys(s.views[session.id]?.subagents.byId ?? {}).length);
  const running = useStore((s) => Object.values(s.views[session.id]?.subagents.byId ?? {}).filter((a) => live(a.status)).length);
  const open = useStore((s) => s.subagents?.sessionId === session.id);
  const set = useStore((s) => s.set);
  return (
    <Button
      size="dense"
      variant="ghost"
      aria-pressed={open}
      className={cx(open && 'border-accent bg-accent-tint')}
      onClick={() => set({ subagents: open ? null : { sessionId: session.id, source: 'session', cwd: null, selected: null } })}
      title={total ? `${total} sub-agent${total === 1 ? '' : 's'}${running ? `, ${running} running` : ''}` : 'Sub-agents this session starts show here'}
      icon={<Bot className="size-4" aria-hidden="true" />}
    >
      Sub-agents{total ? ` · ${total}` : ''}
      {running ? <span className="text-accent-soft">· {running} running</span> : null}
    </Button>
  );
}
