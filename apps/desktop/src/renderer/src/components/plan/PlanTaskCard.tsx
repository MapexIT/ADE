import { Bell, CircleCheck, CircleDashed, Clock, Eye, Lock, type LucideIcon } from 'lucide-react';
import { AGENT_LABELS, type PlanTask, type PlanTaskState, type PlanTaskView } from '@ade/contracts';
import { Button, cx, Spinner } from '@ade/ui';
import { useState, type KeyboardEvent } from 'react';
import { overlapText, STATE_WORD } from '../../lib/plan.ts';
import { peekTarget } from '../../lib/peek.ts';

const STATE_ICON: Record<Exclude<PlanTaskState, 'working'>, LucideIcon> = {
  blocked: Lock,
  ready: CircleDashed,
  queued: Clock,
  'needs-you': Bell,
  'to-review': Eye,
  landed: CircleCheck,
};

/** A task's state: an icon and its word, never colour alone. "Needs you" uses the attention tokens. */
export function PlanStateLabel({ state, className }: { state: PlanTaskState; className?: string }) {
  const Icon = state === 'working' ? null : STATE_ICON[state];
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1.5 rounded-[var(--radius-small)] px-1.5 text-[12px] leading-5 whitespace-nowrap',
        state === 'needs-you' ? 'border border-attention-line bg-attention-tint font-semibold text-attention' : state === 'working' || state === 'landed' ? 'text-accent-soft' : 'text-ink-muted',
        className,
      )}
    >
      {Icon ? <Icon className="size-3.5" aria-hidden="true" /> : <Spinner className="size-3.5" />}
      {STATE_WORD[state]}
    </span>
  );
}

export interface PlanCardProps {
  task: PlanTask;
  view: PlanTaskView | null;
  selected: boolean;
  /** The card's main button takes part in roving focus (one tab stop for the whole board). */
  tabbable: boolean;
  onSelect(): void;
  onStart(): void;
  onKey(e: KeyboardEvent<HTMLButtonElement>): void;
  onRunFirst(otherId: string): void;
}

/**
 * One task on the board: id, title, state and agent on a real button (select; Enter opens Start task), then the
 * collision forecast with "Run T3 first" and "Show files", and "Land after T1" when it sits on an unlanded result.
 */
export function PlanTaskCard({ task, view, selected, tabbable, onSelect, onStart, onKey, onRunFirst }: PlanCardProps) {
  const [shown, setShown] = useState<string | null>(null);
  const state = view?.state ?? 'blocked';
  const running = state === 'working';
  return (
    <div
      className={cx(
        'flex flex-col gap-2 rounded-[var(--radius-card)] border p-2 transition-[border-color,background-color] duration-[var(--motion)] ease-[var(--ease)]',
        selected ? 'border-accent bg-accent-tint' : running ? 'border-accent/50 bg-accent-tint' : 'border-line bg-surface',
      )}
    >
      <button
        type="button"
        data-plan-card={task.id}
        {...(view?.attempts.at(-1) ? peekTarget(view.attempts.at(-1)!.sessionId) : {})}
        tabIndex={tabbable ? 0 : -1}
        aria-pressed={selected}
        aria-label={`${task.id}: ${task.title}. ${view ? STATE_WORD[state] : 'Not checked yet'}`}
        onClick={onSelect}
        onFocus={onSelect}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            onStart();
            return;
          }
          onKey(e);
        }}
        className="flex min-h-11 w-full flex-col items-start gap-1 rounded-[var(--radius)] px-1.5 py-1 text-left hover:bg-surface-raised/50"
      >
        <span className="flex w-full items-center gap-2">
          <span className="font-mono text-[12px] text-ink-muted">{task.id}</span>
          <span className="min-w-0 flex-1 truncate font-semibold text-ink">{task.title}</span>
        </span>
        <span className="flex w-full flex-wrap items-center gap-2">
          {view ? <PlanStateLabel state={state} /> : <span className="text-[12px] text-ink-muted">Not checked yet</span>}
          <span className="text-[12px] text-ink-muted">{task.agent ? AGENT_LABELS[task.agent] : 'Any agent'}</span>
          {task.paths.length ? <span className="text-[12px] text-ink-muted">{task.paths.length === 1 ? task.paths[0] : `${task.paths.length} paths`}</span> : null}
        </span>
      </button>
      {view?.landAfter ? <p className="m-0 px-1.5 text-[12px] font-semibold text-attention">Land after {view.landAfter}</p> : null}
      {view && state === 'blocked' && view.blockedBy.length ? <p className="m-0 px-1.5 text-[12px] text-ink-muted">Waits for {view.blockedBy.join(', ')}</p> : null}
      {view?.overlaps.map((o) => (
        <div key={o.taskId} className="flex flex-col gap-1 rounded-[var(--radius)] border border-line bg-surface-sunken px-2 py-1.5">
          <p className="m-0 text-[12px] text-ink">
            <span className="font-semibold">Forecast:</span> {overlapText(o.files, o.taskId)}
          </p>
          <div className="flex flex-wrap gap-1">
            <Button size="dense" variant="secondary" className="min-h-8 px-2 text-[12px]" onClick={() => onRunFirst(o.taskId)}>
              Run {o.taskId} first
            </Button>
            <Button size="dense" variant="ghost" className="min-h-8 px-2 text-[12px]" aria-expanded={shown === o.taskId} onClick={() => setShown((s) => (s === o.taskId ? null : o.taskId))}>
              {shown === o.taskId ? 'Hide files' : 'Show files'}
            </Button>
          </div>
          {shown === o.taskId ? (
            <ul className="m-0 flex list-none flex-col gap-0.5 p-0 font-mono text-[11.5px] text-ink-muted">
              {o.examples.map((f) => (
                <li key={f} className="truncate">
                  {f}
                </li>
              ))}
              {o.files > o.examples.length ? <li>and {o.files - o.examples.length} more</li> : null}
            </ul>
          ) : null}
        </div>
      ))}
    </div>
  );
}
