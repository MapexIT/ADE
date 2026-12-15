import { ChevronDown, Circle, CircleCheckBig, CircleDot } from 'lucide-react';
import { cx } from '@ade/ui';
import { useState } from 'react';
import { useStore, EMPTY } from '../../lib/store.ts';

const STATUS = {
  completed: { Icon: CircleCheckBig, word: 'done', tone: 'text-ink-muted' },
  in_progress: { Icon: CircleDot, word: 'in progress', tone: 'text-accent-soft' },
  pending: { Icon: Circle, word: 'to do', tone: 'text-ink-muted' },
} as const;

/**
 * WA-03: the agent's plan, live, as the CLIs' to-do list. One line says how far it is and what it does now; opened, it
 * lists every step. Hidden when no plan was sent.
 */
export function PlanPanel({ sessionId }: { sessionId: string }) {
  const plan = useStore((s) => s.views[sessionId]?.plan ?? EMPTY);
  const [open, setOpen] = useState(true);
  if (!plan.length) return null;
  const done = plan.filter((p) => p.status === 'completed').length;
  const now = plan.find((p) => p.status === 'in_progress');
  return (
    <section aria-label="Plan" className="mx-4 mt-3 flex shrink-0 flex-col rounded-[var(--radius-card)] border border-line bg-surface">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-h-9 items-center gap-3 rounded-[var(--radius-card)] px-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        <span className="font-semibold">Plan</span>
        <span className="text-[12px] tabular-nums text-ink-muted">
          {done} of {plan.length} done
        </span>
        <span aria-hidden="true" className="relative h-1 w-24 overflow-hidden rounded-full bg-line">
          <span className="absolute inset-y-0 left-0 rounded-full bg-accent transition-[width] duration-[var(--motion-slow)] ease-[var(--ease)]" style={{ width: `${(done / plan.length) * 100}%` }} />
        </span>
        <span className="min-w-0 flex-1 truncate text-[12px] text-ink-muted">{open ? '' : (now?.content ?? '')}</span>
        <ChevronDown className={cx('size-4 text-ink-muted', open && 'rotate-180')} aria-hidden="true" />
      </button>
      {open ? (
        <ol className="m-0 flex max-h-40 list-none flex-col gap-1.5 overflow-auto px-3 pb-3 pt-0.5">
          {plan.map((p, i) => {
            const { Icon, word, tone } = STATUS[p.status];
            return (
              <li key={i} className="flex items-start gap-2">
                <Icon className={cx('mt-0.5 size-4 shrink-0', tone)} aria-hidden="true" />
                <span className={cx(p.status === 'completed' && 'text-ink-muted', p.status === 'in_progress' && 'font-semibold')}>
                  {p.content}
                  <span className="text-[12px] font-normal text-ink-muted"> · {word}</span>
                </span>
              </li>
            );
          })}
        </ol>
      ) : null}
    </section>
  );
}
