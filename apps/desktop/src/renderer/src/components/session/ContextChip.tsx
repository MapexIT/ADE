import * as Popover from '@radix-ui/react-popover';
import { Gauge, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { Button, cx } from '@ade/ui';
import type { ContextView, Session } from '@ade/contracts';
import { contextChipText, forecastText, isTerminal, turnGrowth } from '@ade/session-core';
import { canFreshStart, openFreshStart, useContextView } from '../../lib/context.ts';
import { Tooltip } from '../Tooltip.tsx';

const tokens = (n: number) => Math.round(n).toLocaleString('en-GB');
const signed = (n: number) => `${n >= 0 ? '+' : '−'}${tokens(Math.abs(n))}`;

/** A thin violet bar; the words beside it carry the meaning. */
export function FillBar({ percent, className }: { percent: number; className?: string }) {
  return (
    <span aria-hidden="true" className={cx('relative inline-block h-1 overflow-hidden rounded-full bg-line', className)}>
      <span className="absolute inset-y-0 left-0 rounded-full bg-accent transition-[width] duration-[var(--motion)] ease-[var(--ease)]" style={{ width: `${percent}%` }} />
    </span>
  );
}

/**
 * WA-13: the context chip in the session header ("Context 62%", "Context 84% · nearly full" or "Context not
 * reported") and its popover: tokens used of the window, the fill at each turn end, the recent growth, an estimate
 * of the turns left, and Fresh start.
 */
export function ContextChip({ session }: { session: Session }) {
  const view = useContextView(session.id);
  const [open, setOpen] = useState(false);
  const ended = isTerminal(session.state);
  if (ended && !view.reported) return null;
  const label = contextChipText(view);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Tooltip label="Context" description="How full the agent's context window is, from its own usage reports.">
        <Popover.Trigger asChild>
          <button
            type="button"
            aria-label={`${label}. Show context details`}
            className={cx(
              'inline-flex min-h-7 items-center gap-1.5 rounded-[var(--radius-small)] border px-2 text-[12px] transition-[border-color,background-color] duration-[var(--motion)] ease-[var(--ease)]',
              'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
              view.nearlyFull ? 'border-attention-line bg-attention-tint font-semibold text-attention' : 'border-line bg-surface-raised/50 text-ink-muted hover:border-line-strong hover:text-ink',
            )}
          >
            <Gauge className="size-3.5" aria-hidden="true" />
            <span>{label}</span>
            {view.percent !== null ? <FillBar percent={view.percent} className="w-10" /> : null}
          </button>
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          collisionPadding={12}
          aria-label="Context"
          className="ade-pop z-50 flex w-[24rem] max-w-[calc(100vw-24px)] flex-col gap-3 rounded-[var(--radius)] border border-line bg-[var(--surface-glass)] p-4 shadow-[var(--shadow-pop)] backdrop-blur-xl"
        >
          {open ? (
            <ContextDetails
              view={view}
              session={session}
              onFreshStart={() => {
                setOpen(false);
                openFreshStart(session.id);
              }}
            />
          ) : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function ContextDetails({ view, session, onFreshStart }: { view: ContextView; session: Session; onFreshStart: () => void }) {
  const growth = turnGrowth(view.perTurn);
  const recent = view.perTurn.slice(-8);
  const ready = canFreshStart(session);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-ink">Context</span>
        {view.nearlyFull ? <span className="text-[12px] font-semibold text-attention">Nearly full</span> : null}
      </div>
      {view.used !== null && view.size !== null && view.percent !== null ? (
        <div className="flex flex-col gap-1.5">
          <span className="text-ink">
            {tokens(view.used)} of {tokens(view.size)} tokens in context ({view.percent}%)
          </span>
          <FillBar percent={view.percent} className="w-full" />
          <span className="text-[12px] text-ink-muted">“Nearly full” from {view.warnAt}% (Settings).</span>
        </div>
      ) : view.reported ? (
        <p className="m-0 text-ink-muted">A new conversation started. The fill shows once the agent reports it.</p>
      ) : (
        <p className="m-0 text-ink-muted">This agent has not reported how full its context is. ADE reads it from the agent&apos;s usage reports and never guesses it.</p>
      )}
      {recent.length ? (
        <div className="flex flex-col gap-1">
          <span className="text-[12px] font-semibold text-ink-muted">At each turn end</span>
          <ol aria-label="Fill at each turn end" className="m-0 flex list-none flex-col gap-1 p-0">
            {recent.map((t) => {
              const i = view.perTurn.indexOf(t);
              const grew = i > 0 ? growth[i - 1] : null;
              const percent = Math.min(100, Math.round((t.used / t.size) * 100));
              return (
                <li key={t.turnId} className="grid grid-cols-[4.5rem_1fr_3rem_5.5rem] items-center gap-2 text-[12px]">
                  <span className="text-ink-muted">Turn {t.index + 1}</span>
                  <FillBar percent={percent} className="w-full" />
                  <span className="text-right text-ink">{percent}%</span>
                  <span className="text-right text-ink-muted">{grew === null || grew === undefined ? '' : signed(grew)}</span>
                </li>
              );
            })}
          </ol>
        </div>
      ) : null}
      {view.forecastTurns !== null ? <p className="m-0 text-ink">{forecastText(view.forecastTurns)}</p> : null}
      {view.compactions.length ? (
        <p className="m-0 text-[12px] text-ink-muted">
          The agent shortened its memory {view.compactions.length === 1 ? 'once' : `${view.compactions.length} times`} in this session.
        </p>
      ) : null}
      <div className="flex flex-col gap-1.5">
        <Button size="dense" variant={view.nearlyFull ? 'primary' : 'secondary'} disabled={!ready} onClick={onFreshStart} icon={<RotateCcw className="size-4" aria-hidden="true" />}>
          Fresh start
        </Button>
        <span className="text-[12px] text-ink-muted">
          {ready
            ? 'A new conversation with the same agent in the same worktree, given a brief you check first.'
            : 'Available when the session is Ready.'}
        </span>
      </div>
    </div>
  );
}
