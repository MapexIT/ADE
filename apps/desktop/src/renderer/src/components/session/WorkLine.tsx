import { ChevronRight, ListTree, LoaderCircle } from 'lucide-react';
import { Badge, cx } from '@ade/ui';
import type { WorkSummary } from '../../lib/calm-timeline.ts';

/**
 * WA-01 readability: the agent's work between what was asked and what it answered, folded into one quiet line.
 * While it runs, the line says what it does now; a failed step is counted in words. One click unfolds every step.
 */
export function WorkLine({ summary, open, live, onToggle }: { summary: WorkSummary; open: boolean; live: boolean; onToggle: () => void }) {
  const Icon = live ? LoaderCircle : ListTree;
  const lead = live ? 'Working' : summary.steps === 0 ? 'Notes along the way' : `Worked through ${summary.steps === 1 ? '1 step' : `${summary.steps} steps`}`;
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      data-testid="work-line"
      className="group flex w-full min-w-0 items-center gap-2 rounded-[var(--radius)] px-2 py-1 text-left text-[12px] text-ink-muted transition-colors duration-150 ease-out hover:bg-surface-raised hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
    >
      <ChevronRight className={cx('size-3.5 shrink-0 transition-transform duration-150 ease-out motion-reduce:transition-none', open && 'rotate-90')} aria-hidden="true" />
      <Icon className={cx('size-3.5 shrink-0', live && 'animate-spin text-accent-soft motion-reduce:animate-none')} aria-hidden="true" />
      <span className={cx('shrink-0 font-medium', live ? 'text-ink' : 'text-ink-muted group-hover:text-ink')}>{lead}</span>
      <span className="min-w-0 truncate">{live && summary.now ? summary.now : summary.parts.join(', ')}</span>
      {summary.failed ? (
        <Badge tone="attention" className="shrink-0">
          {summary.failed} failed
        </Badge>
      ) : null}
      <span className="ml-auto shrink-0 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100">{open ? 'Hide steps' : 'Show steps'}</span>
    </button>
  );
}
