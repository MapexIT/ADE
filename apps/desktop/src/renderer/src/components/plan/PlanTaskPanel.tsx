import { givenTitle } from '@ade/session-core';
import { CheckCheck, ExternalLink, GitPullRequestArrow, Link2, Play, RotateCcw, Trash2, Unlink } from 'lucide-react';
import { AGENT_LABELS, AgentId, PRODUCT_AGENTS, type PlanFile, type PlanTask, type PlanTaskView, type Session } from '@ade/contracts';
import { Button, cx, SectionLabel } from '@ade/ui';
import { useState } from 'react';
import { CHECK_WORD, linesOf, SESSION_WORD } from '../../lib/plan.ts';
import { shortcut } from '../../lib/shortcuts.ts';
import { useStore } from '../../lib/store.ts';
import { Field, inputClass } from '../Modal.tsx';
import { Tooltip } from '../Tooltip.tsx';
import { PlanStateLabel } from './PlanTaskCard.tsx';

export interface PlanTaskPanelProps {
  plan: PlanFile;
  task: PlanTask;
  view: PlanTaskView | null;
  /** The workspace's run configuration names. */
  checks: readonly string[];
  /** Why starting is not possible now (unsaved changes, problems), or null. */
  startBlocked: string | null;
  /** Sessions of the workspace that are not linked to any task of this plan. */
  linkable: readonly Session[];
  onChange(patch: Partial<PlanTask>): void;
  onRemove(): void;
  onStart(): void;
  onMarkDone(): void;
  onLink(sessionId: string): void;
  onUnlink(sessionId: string): void;
}

const startableStates = new Set(['ready', 'to-review', 'needs-you']);

/**
 * The selected task: its fields (saved only with Save), Start task, the attempts (every session started for it) and
 * the evidence from stored events. Remounted per task, so the text fields keep what is being typed.
 */
export function PlanTaskPanel({ plan, task, view, checks, startBlocked, linkable, onChange, onRemove, onStart, onMarkDone, onLink, onUnlink }: PlanTaskPanelProps) {
  const set = useStore((s) => s.set);
  const selectSession = useStore((s) => s.selectSession);
  const setTab = useStore((s) => s.setTab);
  const [paths, setPaths] = useState(task.paths.join('\n'));
  const [linkId, setLinkId] = useState('');
  const state = view?.state ?? null;
  const canStart = !!view && !startBlocked && (startableStates.has(view.state) || (view.state === 'blocked' && !!view.onTop));
  const startWhy = startBlocked ?? (!view ? 'Checking the plan…' : view.state === 'landed' ? 'This task has landed.' : view.state === 'blocked' ? `Waits for ${view.blockedBy.join(', ')} to land.` : view.state === 'working' || view.state === 'queued' ? 'This task is running.' : null);
  const others = plan.tasks.filter((t) => t.id !== task.id);
  const allChecks = [...new Set([...checks, ...task.doneWhen.checks])];
  const open = (sessionId: string, review = false) => {
    selectSession(sessionId);
    setTab(review ? 'review' : 'sessions');
  };
  const retry = !!view && (view.state === 'to-review' || view.state === 'needs-you') && view.attempts.length > 0;

  return (
    <aside aria-label={`Task ${task.id}`} className="flex w-(--rail) shrink-0 flex-col overflow-auto border-l border-line bg-surface">
      <div className="flex flex-col gap-3 border-b border-line p-4">
        <div className="flex items-center gap-2">
          <span className="font-mono text-[12px] text-ink-muted">{task.id}</span>
          <h2 className="m-0 min-w-0 flex-1 truncate text-[16px] font-semibold">{task.title}</h2>
          {state ? <PlanStateLabel state={state} /> : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <Tooltip label="Start task" description={canStart ? 'Shows the agent, profile, base and prompt before anything starts' : (startWhy ?? '')} shortcut={shortcut('plan.start').label}>
            <span>
              <Button variant="primary" size="dense" disabled={!canStart} onClick={onStart} aria-keyshortcuts={shortcut('plan.start').aria} icon={<Play className="size-4" aria-hidden="true" />}>
                Start task
              </Button>
            </span>
          </Tooltip>
          {state === 'landed' && !task.done ? (
            <Button size="dense" onClick={onMarkDone} disabled={!!startBlocked} icon={<CheckCheck className="size-4" aria-hidden="true" />}>
              Mark done in file
            </Button>
          ) : null}
        </div>
        {!canStart && startWhy ? <p className="m-0 text-[12px] text-ink-muted">{startWhy}</p> : null}
        {view?.landAfter ? <p className="m-0 text-[12px] font-semibold text-attention">Land after {view.landAfter}: this attempt started on its unlanded result.</p> : null}
      </div>

      <section aria-label="Attempts" className="flex flex-col gap-2 border-b border-line p-4">
        <SectionLabel>Attempts</SectionLabel>
        {!view?.attempts.length ? <p className="m-0 text-[12px] text-ink-muted">No session has worked on this task yet.</p> : null}
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {[...(view?.attempts ?? [])].reverse().map((a) => (
            <li key={a.sessionId} className="flex flex-col gap-1 rounded-[var(--radius)] border border-line p-2">
              <span className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate">{AGENT_LABELS[a.agentId as AgentId] ?? a.agentId}</span>
                <span className={cx('text-[12px]', a.state === 'waiting-on-user' ? 'font-semibold text-attention' : 'text-ink-muted')}>{SESSION_WORD[a.state]}</span>
              </span>
              {a.onTopOf ? <span className="text-[12px] text-ink-muted">Started on top of {a.onTopOf.taskId}</span> : null}
              <span className="flex flex-wrap gap-1">
                <Button size="dense" variant="ghost" className="px-2 text-[12px]" onClick={() => open(a.sessionId)} icon={<ExternalLink className="size-3.5" aria-hidden="true" />}>
                  Open
                </Button>
                {a.state !== 'discarded' ? (
                  <Button size="dense" variant="ghost" className="px-2 text-[12px]" onClick={() => open(a.sessionId, true)} icon={<GitPullRequestArrow className="size-3.5" aria-hidden="true" />}>
                    Review
                  </Button>
                ) : null}
                <Button size="dense" variant="ghost" className="px-2 text-[12px]" onClick={() => onUnlink(a.sessionId)} icon={<Unlink className="size-3.5" aria-hidden="true" />}>
                  Unlink
                </Button>
              </span>
            </li>
          ))}
        </ul>
        {retry ? (
          <Button size="dense" onClick={onStart} disabled={!!startBlocked} icon={<RotateCcw className="size-4" aria-hidden="true" />}>
            Try again with another agent
          </Button>
        ) : null}
        {linkable.length ? (
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <Field label="Link a session" htmlFor="plan-link">
                <select id="plan-link" value={linkId} onChange={(e) => setLinkId(e.target.value)} className={cx(inputClass, 'min-h-9')}>
                  <option value="">Choose a session</option>
                  {linkable.map((s) => (
                    <option key={s.id} value={s.id}>
                      {givenTitle(s)}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <Button
              size="dense"
              disabled={!linkId || !!startBlocked}
              onClick={() => {
                onLink(linkId);
                setLinkId('');
              }}
              icon={<Link2 className="size-4" aria-hidden="true" />}
            >
              Link
            </Button>
          </div>
        ) : null}
      </section>

      <section aria-label="Evidence" className="flex flex-col gap-2 border-b border-line p-4">
        <SectionLabel>Evidence</SectionLabel>
        {!view?.evidence ? (
          <p className="m-0 text-[12px] text-ink-muted">Evidence comes from the task&apos;s session once one has started.</p>
        ) : (
          <>
            <p className={cx('m-0 font-semibold', view.evidence.complete ? 'text-accent-soft' : 'text-ink')}>
              {view.evidence.complete ? 'Evidence complete' : task.doneWhen.checks.length ? 'Evidence not complete' : 'No checks named, so evidence cannot be complete'}
            </p>
            {view.evidence.checks.length ? (
              <ul aria-label="Checks" className="m-0 flex list-none flex-col gap-1 p-0">
                {view.evidence.checks.map((c) => (
                  <li key={c.name} className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate">{c.name}</span>
                    <span className={cx('text-[12px]', c.status === 'passes' ? 'text-accent-soft' : c.status === 'fails' || c.status === 'not-found' ? 'font-semibold text-danger' : 'text-ink-muted')}>
                      {CHECK_WORD[c.status]}
                      {c.status === 'fails' && c.exitCode !== null ? ` · exit ${c.exitCode}` : ''}
                      {c.status === 'out-of-date' ? ' (files changed since)' : ''}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="m-0 text-[12px] text-ink-muted">
              {view.evidence.outside.length ? `Changed outside the paths: ${view.evidence.outside.join(', ')}` : 'No files changed outside the paths.'}
            </p>
            {view.evidence.receiptItems.length ? (
              <ul aria-label="Open receipt items" className="m-0 flex flex-col gap-1 pl-5 text-[12px]">
                {view.evidence.receiptItems.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            ) : (
              <p className="m-0 text-[12px] text-ink-muted">No open receipt items.</p>
            )}
          </>
        )}
      </section>

      <section aria-label="Task details" className="flex flex-col gap-3 p-4">
        <SectionLabel>Task</SectionLabel>
        <Field label="Id" htmlFor="plan-task-id">
          <input id="plan-task-id" value={task.id} onChange={(e) => onChange({ id: e.target.value })} className={cx(inputClass, 'min-h-9 font-mono')} />
        </Field>
        <Field label="Title" htmlFor="plan-task-title">
          <input id="plan-task-title" value={task.title} onChange={(e) => onChange({ title: e.target.value })} className={cx(inputClass, 'min-h-9')} />
        </Field>
        <Field label="Brief" htmlFor="plan-task-brief" hint="What the agent should do. It starts the prompt.">
          <textarea id="plan-task-brief" value={task.brief} onChange={(e) => onChange({ brief: e.target.value })} rows={5} className={cx(inputClass, 'py-2')} />
        </Field>
        <Field label="Paths it may change" htmlFor="plan-task-paths" hint="One pattern per line, such as src/auth/**. They become the session's fence (at most 20).">
          <textarea
            id="plan-task-paths"
            value={paths}
            onChange={(e) => {
              setPaths(e.target.value);
              onChange({ paths: linesOf(e.target.value) });
            }}
            rows={3}
            className={cx(inputClass, 'py-2 font-mono text-[12px]')}
          />
        </Field>
        <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
          <legend className="mb-1.5 text-[12px] font-semibold text-ink-muted">After (must land first)</legend>
          {!others.length ? <span className="text-[12px] text-ink-muted">No other tasks yet.</span> : null}
          {others.map((o) => (
            <label key={o.id} className="flex min-h-9 items-center gap-2">
              <input
                type="checkbox"
                checked={task.after.includes(o.id)}
                onChange={(e) => onChange({ after: e.target.checked ? [...task.after, o.id] : task.after.filter((a) => a !== o.id) })}
                className="size-4 accent-[var(--accent)]"
              />
              <span className="font-mono text-[12px] text-ink-muted">{o.id}</span>
              <span className="truncate">{o.title}</span>
            </label>
          ))}
        </fieldset>
        <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
          <legend className="mb-1.5 text-[12px] font-semibold text-ink-muted">Done when these checks pass</legend>
          {!allChecks.length ? <span className="text-[12px] text-ink-muted">This workspace has no run configurations yet. Add them on the Run page.</span> : null}
          {allChecks.map((name) => (
            <label key={name} className="flex min-h-9 items-center gap-2">
              <input
                type="checkbox"
                checked={task.doneWhen.checks.includes(name)}
                onChange={(e) => onChange({ doneWhen: { ...task.doneWhen, checks: e.target.checked ? [...task.doneWhen.checks, name] : task.doneWhen.checks.filter((c) => c !== name) } })}
                className="size-4 accent-[var(--accent)]"
              />
              <span className="truncate">{name}</span>
              {!checks.includes(name) ? <span className="text-[12px] font-semibold text-danger">Check not found</span> : null}
            </label>
          ))}
        </fieldset>
        <Field label="Also done when (optional)" htmlFor="plan-task-notes">
          <input
            id="plan-task-notes"
            value={task.doneWhen.notes ?? ''}
            onChange={(e) => onChange({ doneWhen: { checks: task.doneWhen.checks, ...(e.target.value ? { notes: e.target.value } : {}) } })}
            className={cx(inputClass, 'min-h-9')}
          />
        </Field>
        <Field label="Agent" htmlFor="plan-task-agent" hint="Left as any agent, you choose when starting.">
          <select
            id="plan-task-agent"
            value={task.agent ?? ''}
            onChange={(e) => {
              const parsed = AgentId.safeParse(e.target.value);
              const { agent: _agent, ...rest } = task;
              onChange(parsed.success ? { ...rest, agent: parsed.data } : { ...rest, agent: undefined });
            }}
            className={cx(inputClass, 'min-h-9')}
          >
            <option value="">Any agent</option>
            {PRODUCT_AGENTS.map((a) => (
              <option key={a} value={a}>
                {AGENT_LABELS[a]}
              </option>
            ))}
          </select>
        </Field>
        <Button
          variant="danger"
          size="dense"
          className="self-start"
          onClick={() =>
            set({
              confirm: {
                title: `Remove ${task.id}?`,
                body: `${task.id} "${task.title}" leaves the plan, and other tasks no longer wait for it. Its sessions stay. Nothing is saved until you press Save.`,
                confirmLabel: 'Remove task',
                danger: true,
                onConfirm: onRemove,
              },
            })
          }
          icon={<Trash2 className="size-4" aria-hidden="true" />}
        >
          Remove task
        </Button>
      </section>
    </aside>
  );
}
