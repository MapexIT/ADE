import { Ban, Check, CircleHelp, Clock, CornerLeftUp, Layers, Network, X } from 'lucide-react';
import { Badge, Button, cx, SectionLabel, Spinner } from '@ade/ui';
import type { Session } from '@ade/contracts';
import {
  BACKGROUND_KIND_LABELS,
  backgroundCounts,
  backgroundDigest,
  backgroundList,
  backgroundStatusText,
  BACKGROUND_STATUS_LABELS,
  currentActivity,
  emptyBackground,
  emptySubagents,
  type BackgroundState,
  type BackgroundTask,
  type BackgroundTaskStatus,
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
import { CLI_POLL_MS, useCliSubagents, useTaskOutput, type TaskSource } from '../../lib/subagents.ts';
import { Modal } from '../Modal.tsx';
import { HeaderAction } from './HeaderAction.tsx';
import { ToolContentView, TOOL_KIND_LABELS } from './TimelineItems.tsx';

const EMPTY_STATE = emptySubagents();
const EMPTY_BACKGROUND = emptyBackground();
const live = (s: SubagentStatus) => s === 'running' || s === 'background';
/** A background task's selection key; sub-agents are selected by their own id. */
export const TASK_PREFIX = 'task:';
const taskKey = (id: string) => `${TASK_PREFIX}${id}`;

/** Background task status as an icon plus words, like sub-agents: violet while it runs, white for the rest. */
export function TaskStatusIcon({ status, className }: { status: BackgroundTaskStatus; className?: string }) {
  const c = cx('size-4 shrink-0', className);
  if (status === 'running') return <Spinner className={cx(c, 'text-accent')} />;
  if (status === 'finished') return <Check className={cx(c, 'text-ink-muted')} aria-hidden="true" />;
  if (status === 'failed') return <X className={cx(c, 'text-ink')} aria-hidden="true" />;
  if (status === 'stopped') return <Ban className={cx(c, 'text-ink-muted')} aria-hidden="true" />;
  return <CircleHelp className={cx(c, 'text-ink-muted')} aria-hidden="true" />;
}

const taskName = (t: BackgroundTask) => t.description ?? t.command ?? t.title;

/** Status as an icon plus words; violet while it runs, white for the rest (no traffic-light colours). */
export function SubagentStatusIcon({ status, className }: { status: SubagentStatus; className?: string }) {
  const c = cx('size-4 shrink-0', className);
  if (status === 'running') return <Spinner className={cx(c, 'text-accent')} />;
  if (status === 'background') return <Clock className={cx(c, 'text-accent')} aria-hidden="true" />;
  if (status === 'finished') return <Check className={cx(c, 'text-ink-muted')} aria-hidden="true" />;
  if (status === 'failed') return <X className={cx(c, 'text-ink')} aria-hidden="true" />;
  return <Ban className={cx(c, 'text-ink-muted')} aria-hidden="true" />;
}

const nameOf = (a: Subagent) => a.description ?? a.title;

/**
 * WA-12: background work: the tree of sub-agents and the list of background tasks, each with live status, and the
 * selected one's details (a sub-agent's prompt, activity and summary; a task's command, output and summary).
 */
export function SubagentMonitor({
  state,
  background = EMPTY_BACKGROUND,
  selected,
  onSelect,
  where = null,
}: {
  state: SubagentState;
  background?: BackgroundState;
  selected: string | null;
  onSelect: (id: string) => void;
  where?: TaskSource | null;
}) {
  const list = useMemo(() => subagentOrder(state), [state]);
  const tasks = useMemo(() => backgroundList(background), [background]);
  const running = list.some((a) => live(a.status)) || tasks.some((t) => t.status === 'running');
  // Re-render each second for elapsed times while something runs.
  useTick(running ? 1000 : 60_000);
  const selectedTask = selected?.startsWith(TASK_PREFIX) ? (background.byId[selected.slice(TASK_PREFIX.length)] ?? null) : null;
  const selectedAgent = selected && !selectedTask ? (state.byId[selected] ?? null) : null;
  const fallbackAgent = list.find((a) => live(a.status)) ?? null;
  const fallbackTask = tasks.find((t) => t.status === 'running') ?? null;
  const current: { agent: Subagent } | { task: BackgroundTask } | null = selectedTask
    ? { task: selectedTask }
    : selectedAgent
      ? { agent: selectedAgent }
      : fallbackAgent
        ? { agent: fallbackAgent }
        : fallbackTask
          ? { task: fallbackTask }
          : list[0]
            ? { agent: list[0] }
            : tasks[0]
              ? { task: tasks[0] }
              : null;
  const currentAgent = current && 'agent' in current ? current.agent : null;
  const currentTask = current && 'task' in current ? current.task : null;
  const treeRef = useRef<HTMLUListElement>(null);
  const tasksRef = useRef<HTMLUListElement>(null);

  const move = (e: KeyboardEvent<HTMLUListElement>) => {
    if (!currentAgent) return;
    const at = list.findIndex((a) => a.id === currentAgent.id);
    let next: Subagent | undefined;
    if (e.key === 'ArrowDown') next = list[Math.min(list.length - 1, at + 1)];
    else if (e.key === 'ArrowUp') next = list[Math.max(0, at - 1)];
    else if (e.key === 'Home') next = list[0];
    else if (e.key === 'End') next = list.at(-1);
    else if (e.key === 'ArrowLeft' && currentAgent.parentId) next = state.byId[currentAgent.parentId];
    else if (e.key === 'ArrowRight' && currentAgent.children[0]) next = state.byId[currentAgent.children[0]];
    else return;
    e.preventDefault();
    if (next) {
      onSelect(next.id);
      treeRef.current?.querySelector<HTMLElement>(`[data-subagent="${CSS.escape(next.id)}"]`)?.focus();
    }
  };

  const moveTask = (e: KeyboardEvent<HTMLUListElement>) => {
    if (!currentTask) return;
    const at = tasks.findIndex((t) => t.id === currentTask.id);
    let next: BackgroundTask | undefined;
    if (e.key === 'ArrowDown') next = tasks[Math.min(tasks.length - 1, at + 1)];
    else if (e.key === 'ArrowUp') next = tasks[Math.max(0, at - 1)];
    else if (e.key === 'Home') next = tasks[0];
    else if (e.key === 'End') next = tasks.at(-1);
    else return;
    e.preventDefault();
    if (next) {
      onSelect(taskKey(next.id));
      tasksRef.current?.querySelector<HTMLElement>(`[data-task="${CSS.escape(next.id)}"]`)?.focus();
    }
  };

  const counts = backgroundCounts(background);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex max-h-[42%] shrink-0 flex-col gap-2 overflow-auto border-b border-line p-2">
        {list.length ? (
          <section aria-label="Sub-agents group" className="flex flex-col gap-1">
            <h3 className="m-0 px-1 text-[11px] font-semibold tracking-[0.06em] text-ink-muted uppercase">
              Sub-agents · {list.length}
            </h3>
            <ul ref={treeRef} role="tree" aria-label="Sub-agents" onKeyDown={move} className="m-0 flex list-none flex-col gap-1 p-0">
              {list.map((a) => {
                const isSel = currentAgent?.id === a.id;
                const activity = currentActivity(state, a);
                return (
                  <li
                    key={a.id}
                    role="treeitem"
                    aria-level={a.depth + 1}
                    aria-label={`${nameOf(a)}, ${SUBAGENT_STATUS_LABELS[a.status].toLowerCase()}${a.agentType ? `, ${a.agentType}` : ''}${activity ? `, ${activity}` : ''}`}
                    aria-selected={isSel}
                    tabIndex={isSel || (!currentAgent && a === list[0]) ? 0 : -1}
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
          </section>
        ) : null}
        {tasks.length ? (
          <section aria-label="Background tasks group" className="flex flex-col gap-1">
            <h3 className="m-0 px-1 text-[11px] font-semibold tracking-[0.06em] text-ink-muted uppercase">
              Background tasks · {tasks.length}
              {counts.running ? <span className="ml-1 font-normal tracking-normal normal-case text-accent-soft">· {counts.running} running</span> : null}
            </h3>
            <ul ref={tasksRef} role="listbox" aria-label="Background tasks" onKeyDown={moveTask} className="m-0 flex list-none flex-col gap-1 p-0">
              {tasks.map((t) => {
                const isSel = currentTask?.id === t.id;
                const parent = t.parentId ? state.byId[t.parentId] : null;
                return (
                  <li
                    key={t.id}
                    role="option"
                    aria-label={`${taskName(t)}, ${BACKGROUND_KIND_LABELS[t.kind].toLowerCase()}, ${backgroundStatusText(t).toLowerCase()}`}
                    aria-selected={isSel}
                    tabIndex={isSel || (!currentTask && t === tasks[0]) ? 0 : -1}
                    data-task={t.id}
                    data-status={t.status}
                    onClick={() => onSelect(taskKey(t.id))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelect(taskKey(t.id));
                      }
                    }}
                    className={cx(
                      'flex cursor-pointer flex-col gap-0.5 rounded-[var(--radius-small)] border px-2 py-1.5 transition-colors duration-150 ease-out focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent',
                      isSel ? 'border-accent bg-accent-tint' : 'border-transparent hover:bg-surface-raised',
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <TaskStatusIcon status={t.status} />
                      <span className={cx('min-w-0 flex-1 truncate font-mono text-[12px]', t.status === 'failed' && 'font-semibold')}>{taskName(t)}</span>
                      <span className="shrink-0 text-[12px] text-ink-muted tabular-nums">{elapsed(t.startedAt, t.endedAt)}</span>
                    </span>
                    <span className="flex min-w-0 items-center gap-2 pl-6 text-[12px] text-ink-muted">
                      <span className="shrink-0">{backgroundStatusText(t)}</span>
                      <span className="shrink-0">· {BACKGROUND_KIND_LABELS[t.kind]}</span>
                      {parent ? <span className="min-w-0 truncate">· from {nameOf(parent)}</span> : null}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}
      </div>
      {currentAgent ? <SubagentDetails state={state} agent={currentAgent} onSelect={onSelect} /> : null}
      {currentTask ? <TaskDetails task={currentTask} state={state} where={where} onSelect={onSelect} /> : null}
    </div>
  );
}

function TaskDetails({ task: t, state, where, onSelect }: { task: BackgroundTask; state: SubagentState; where: TaskSource | null; onSelect: (id: string) => void }) {
  const running = t.status === 'running';
  const output = useTaskOutput(where, t.id, running);
  const parent = t.parentId ? state.byId[t.parentId] : null;
  const found = output.status === 'found' ? output : null;
  return (
    <section aria-label={`Background task: ${taskName(t)}`} className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3" data-testid="task-details">
      <div className="flex flex-wrap items-center gap-2">
        <TaskStatusIcon status={t.status} />
        <h3 className="m-0 min-w-0 flex-1 text-[13px] font-semibold break-words">{taskName(t)}</h3>
        <Badge tone={running ? 'accent' : 'neutral'}>{backgroundStatusText(t)}</Badge>
        <Badge>{BACKGROUND_KIND_LABELS[t.kind]}</Badge>
        <span className="text-[12px] text-ink-muted tabular-nums">{elapsed(t.startedAt, t.endedAt)}</span>
      </div>
      {parent ? (
        <div>
          <Button size="dense" variant="ghost" onClick={() => onSelect(parent.id)} icon={<CornerLeftUp className="size-4" aria-hidden="true" />}>
            Started by sub-agent {nameOf(parent)}
          </Button>
        </div>
      ) : null}
      {t.status === 'unknown' ? <p className="m-0 text-[12px] text-ink-muted">The agent stopped before it reported how this task ended.</p> : null}
      <section aria-label="Started with" className="flex flex-col gap-1.5">
        <SectionLabel>Started with</SectionLabel>
        {t.command ? (
          <pre className="m-0 max-h-32 overflow-auto rounded-[var(--radius-small)] border border-line bg-surface-sunken p-2 font-mono text-[12px] whitespace-pre-wrap break-all text-ink">{t.command}</pre>
        ) : (
          <p className="m-0 text-ink-muted">{t.title !== taskName(t) ? t.title : 'Not reported by the agent.'}</p>
        )}
        {t.description && t.command ? <p className="m-0 text-[12px] text-ink-muted">{t.description}</p> : null}
      </section>
      {running ? null : <TaskSummary task={t} output={found} />}
      <section aria-label="Output" className="flex flex-col gap-1.5">
        <SectionLabel>
          Output{found ? ` · ${found.lines} ${found.lines === 1 ? 'line' : 'lines'}${found.truncated ? ' or more' : ''}` : ''}
          {running && found ? ' · live' : ''}
        </SectionLabel>
        {output.status === 'loading' ? (
          <p className="m-0 text-ink-muted">Reading the output…</p>
        ) : found ? (
          found.tail.length ? (
            <pre className="m-0 max-h-72 overflow-auto rounded-[var(--radius-small)] border border-line bg-surface-sunken p-2 font-mono text-[12px] whitespace-pre-wrap break-all text-ink">
              {found.tail.slice(-60).join('\n')}
            </pre>
          ) : (
            <p className="m-0 text-ink-muted">No output yet.</p>
          )
        ) : (
          <div className="flex flex-col gap-1.5">
            <p className="m-0 text-ink-muted">Output not available: {output.status === 'none' ? output.reason : ''}</p>
            {t.launchResult ? (
              <>
                <p className="m-0 text-[12px] text-ink-muted">What the start returned:</p>
                <pre className="m-0 max-h-32 overflow-auto rounded-[var(--radius-small)] border border-line p-2 font-mono text-[12px] whitespace-pre-wrap break-all">{t.launchResult}</pre>
              </>
            ) : null}
          </div>
        )}
      </section>
    </section>
  );
}

function TaskSummary({ task: t, output }: { task: BackgroundTask; output: { lines: number; tail: string[] } | null }) {
  const d = backgroundDigest(t, output);
  return (
    <section aria-label="Summary" className="flex flex-col gap-2 rounded-[var(--radius)] border border-line bg-surface p-3">
      <SectionLabel>Summary</SectionLabel>
      {t.summary ? <p className="m-0">{t.summary}</p> : null}
      <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 text-[13px]">
        <dt className="text-ink-muted">Status</dt>
        <dd className={cx('m-0', t.status === 'failed' && 'font-semibold')}>{BACKGROUND_STATUS_LABELS[t.status]}</dd>
        <dt className="text-ink-muted">Duration</dt>
        <dd className="m-0 tabular-nums">{d.durationMs === null ? 'Not reported' : elapsed(t.startedAt, t.endedAt)}</dd>
        <dt className="text-ink-muted">Exit code</dt>
        <dd className={cx('m-0', d.exitCode !== null && d.exitCode !== 0 && 'font-semibold')}>{d.exitCode === null ? 'Not reported' : d.exitCode}</dd>
        <dt className="text-ink-muted">Output lines</dt>
        <dd className="m-0">{d.outputLines === null ? 'Not available' : d.outputLines}</dd>
        {d.stoppedBy ? (
          <>
            <dt className="text-ink-muted">Stopped by</dt>
            <dd className="m-0">{d.stoppedBy}</dd>
          </>
        ) : null}
        <dt className="text-ink-muted">Last lines</dt>
        <dd className="m-0">
          {d.lastLines.length ? (
            <ul className="m-0 flex list-none flex-col gap-0.5 p-0 font-mono text-[12px]">
              {d.lastLines.map((l, i) => (
                <li key={i} className="break-all">
                  {l}
                </li>
              ))}
            </ul>
          ) : (
            <span className="text-ink-muted">None</span>
          )}
        </dd>
      </dl>
    </section>
  );
}

function SubagentDetails({ state, agent: a, onSelect }: { state: SubagentState; agent: Subagent; onSelect: (id: string) => void }) {
  const activity = currentActivity(state, a);
  const parent = a.parentId ? state.byId[a.parentId] : null;
  return (
    <section aria-label={`Sub-agent: ${nameOf(a)}`} className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3" data-testid="subagent-details">
      <div className="flex flex-wrap items-center gap-2">
        <SubagentStatusIcon status={a.status} />
        <h3 className="m-0 min-w-0 flex-1 text-[13px] font-semibold break-words">{nameOf(a)}</h3>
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
        <SectionLabel>
          Activity <span className="tracking-normal normal-case tabular-nums">· {a.steps.length} {a.steps.length === 1 ? 'step' : 'steps'}</span>
        </SectionLabel>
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
        <dd className="m-0 tabular-nums">{d.durationMs === null ? 'Not reported' : elapsed(a.startedAt, a.endedAt)}</dd>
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
  const background = useStore((s) => s.views[sessionId]?.background ?? EMPTY_BACKGROUND);
  const panel = useStore((s) => s.subagents);
  const set = useStore((s) => s.set);
  if (!Object.keys(state.byId).length && !background.order.length) {
    return (
      <p className="m-0 p-3 text-ink-muted" data-testid="subagents-empty">
        {state.reported === false
          ? `Not supported by this agent. ${agentLabel(agentId)} does not tell ADE about its sub-agents or background tasks.`
          : 'Nothing in the background yet. When the agent starts a sub-agent or a background command, it shows here with what it is doing, live.'}
      </p>
    );
  }
  return (
    <SubagentMonitor
      state={state}
      background={background}
      where={{ source: 'session', sessionId }}
      selected={panel?.selected ?? null}
      onSelect={(id) => panel && set({ subagents: { ...panel, selected: id } })}
    />
  );
}

function CliSource({ cwd }: { cwd: string | null }) {
  const cli = useCliSubagents(cwd);
  const panel = useStore((s) => s.subagents);
  const set = useStore((s) => s.set);
  if (cli.status === 'loading') return <p className="m-0 p-3 text-ink-muted">Reading Claude Code’s transcript…</p>;
  if (cli.status === 'none') return <p className="m-0 p-3 text-ink-muted" data-testid="subagents-empty">{cli.reason}</p>;
  if (!Object.keys(cli.state.byId).length && !cli.background.order.length)
    return <p className="m-0 p-3 text-ink-muted" data-testid="subagents-empty">Nothing in the background in Claude Code’s current conversation yet.</p>;
  return (
    <SubagentMonitor
      state={cli.state}
      background={cli.background}
      where={cwd ? { source: 'cli', cwd } : null}
      selected={panel?.selected ?? null}
      onSelect={(id) => panel && set({ subagents: { ...panel, selected: id } })}
    />
  );
}

const CLI_NOTE = `Read from the transcript Claude Code writes for this folder, every ${CLI_POLL_MS / 1000} s. Something that stopped without saying so may still show as running.`;
const SESSION_NOTE = 'Claude Code does not send the end of a background command to ADE, so ADE reads it from the transcript Claude Code writes for this session.';

/** WA-12: the background work pane beside the session timeline: sub-agents and background tasks. */
export function SessionSubagents({ session }: { session: Session }) {
  const panel = useStore((s) => s.subagents);
  const set = useStore((s) => s.set);
  const hasTasks = useStore((s) => (s.views[session.id]?.background.order.length ?? 0) > 0);
  if (!panel || panel.sessionId !== session.id) return null;
  const cwd = panel.cwd ?? session.worktreePath;
  // Claude Code as a CLI keeps transcripts ADE can read; other agents' CLIs are not supported.
  const cliOffered = session.agentId === 'claude-code' || panel.source === 'cli';
  return (
    <aside aria-label="Background work" className="ade-pane-in flex w-[44%] max-w-[640px] min-w-[320px] shrink-0 flex-col border-l border-line bg-surface-sunken">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <Layers className="size-4 text-accent" aria-hidden="true" />
        <h2 className="m-0 text-[13px] font-semibold">Background work</h2>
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
      {panel.source === 'session' && hasTasks ? <p className="m-0 border-b border-line px-3 py-1.5 text-[12px] text-ink-muted">{SESSION_NOTE}</p> : null}
      {panel.source === 'cli' ? <CliSource cwd={cwd} /> : <SessionSource sessionId={session.id} agentId={session.agentId} />}
    </aside>
  );
}

/** WA-12: a terminal outside any session opened the view; it shows in a dialog. */
export function SubagentDialog() {
  const panel = useStore((s) => s.subagents);
  const set = useStore((s) => s.set);
  const open = !!panel && panel.sessionId === null;
  return (
    <Modal open={open} onOpenChange={(o) => !o && set({ subagents: null })} title="Background work · Claude Code in the terminal" description={CLI_NOTE} wide>
      <div className="flex h-[60vh] min-h-0 flex-col">{open ? <CliSource cwd={panel.cwd} /> : null}</div>
    </Modal>
  );
}

/** WA-12: the header button that opens the pane, with how much background work there is and how much still runs. */
export function SubagentsToggle({ session }: { session: Session }) {
  const total = useStore((s) => Object.keys(s.views[session.id]?.subagents.byId ?? {}).length + (s.views[session.id]?.background.order.length ?? 0));
  const running = useStore(
    (s) =>
      Object.values(s.views[session.id]?.subagents.byId ?? {}).filter((a) => live(a.status)).length +
      Object.values(s.views[session.id]?.background.byId ?? {}).filter((t) => t.status === 'running').length,
  );
  const open = useStore((s) => s.subagents?.sessionId === session.id);
  const set = useStore((s) => s.set);
  return (
    <HeaderAction
      pressed={open}
      onClick={() => set({ subagents: open ? null : { sessionId: session.id, source: 'session', cwd: null, selected: null } })}
      label={`Background work${total ? ` · ${total}` : ''}${running ? ` · ${running} running` : ''}`}
      description={total ? `${total} sub-agent${total === 1 ? '' : 's'} and background task${total === 1 ? '' : 's'}${running ? `, ${running} running` : ''}` : 'Sub-agents and background tasks this session starts show here'}
      icon={<Layers className={cx('size-4', running > 0 && 'text-accent-soft')} aria-hidden="true" />}
      badge={total || null}
    />
  );
}
