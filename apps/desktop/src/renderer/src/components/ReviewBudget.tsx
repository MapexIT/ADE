import { GitCompareArrows, Play } from 'lucide-react';
import { Button, cx } from '@ade/ui';
import { budgetWords } from '@ade/session-core';
import { attempt, useStore } from '../lib/store.ts';
import { host } from '../lib/bridge.ts';
import { useReviewBudget } from '../lib/review-budget.ts';
import { meterFill, rateWords, reviewNextLabel } from '../lib/reading-clock.ts';
import { useSessionIdentities } from '../lib/session-identity.ts';
import { Tooltip } from './Tooltip.tsx';

/** Opens a session on Review. */
function openReview(sessionId: string) {
  const s = useStore.getState();
  s.selectSession(sessionId);
  s.setTab('review');
}

/**
 * PL-21: the review budget at the top of the Sessions list: how much review is waiting against the budget, said in
 * words, a meter, Review next with the reason, and Start anyway for each session the budget holds.
 */
export function ReviewBudgetCard({ onOpen }: { onOpen: () => void }) {
  const workspaceId = useStore((s) => s.workspaceId);
  const view = useReviewBudget(workspaceId);
  const sessions = useStore((s) => s.sessions);
  const names = useSessionIdentities();
  if (!view) return null;
  const off = view.state === 'off';
  // Off with nothing waiting says nothing at all.
  if (off && !view.minutesWaiting && !view.held.length) return null;
  const name = (id: string) => names.get(id)?.name ?? sessions[id]?.title ?? 'A session';
  const words = budgetWords(view.state, view.settings, view.minutesWaiting);
  const over = view.state === 'over';
  // One landed or discarded a moment ago is still in the last count.
  const next = view.next && sessions[view.next.sessionId]?.state === 'ready' ? view.next : null;
  return (
    <section aria-label="Review budget" data-testid="review-budget" className="flex flex-col gap-2 rounded-[var(--radius)] border border-line bg-surface-raised/40 px-3 py-2.5">
      <div className="flex flex-wrap items-baseline gap-x-2 text-[12px]">
        <span className="font-semibold">Review waiting</span>
        <span role="status" data-testid="review-budget-words" className={cx('ml-auto', over ? 'font-semibold text-attention' : 'text-ink-muted')}>
          {words}
        </span>
      </div>
      {off ? null : (
        <Tooltip label={rateWords(view.rate)}>
          <div
            role="meter"
            aria-label={`Review waiting: ${words}`}
            aria-valuemin={0}
            aria-valuemax={view.settings.minutes}
            aria-valuenow={Math.min(view.minutesWaiting, view.settings.minutes)}
            aria-valuetext={words}
            tabIndex={0}
            className="h-1.5 overflow-hidden rounded-full bg-surface-sunken"
          >
            <div
              className={cx('h-full rounded-full transition-[width] duration-200 ease-out motion-reduce:transition-none', over ? 'bg-attention' : 'bg-accent')}
              style={{ width: `${meterFill(view.minutesWaiting, view.settings.minutes) * 100}%` }}
            />
          </div>
        </Tooltip>
      )}
      {view.unmeasured ? <p className="m-0 text-[12px] text-ink-muted">{view.unmeasured === 1 ? 'One finished session could not be measured.' : `${view.unmeasured} finished sessions could not be measured.`}</p> : null}
      {next ? (
        <div className="flex flex-col gap-1">
          <Tooltip label="Review next" description={`${name(next.sessionId)}: ${next.words}`}>
            <Button
              size="dense"
              variant={over ? 'primary' : 'secondary'}
              className="justify-start!"
              data-testid="review-next"
              icon={<GitCompareArrows className="size-4" aria-hidden="true" />}
              onClick={() => {
                onOpen();
                openReview(next.sessionId);
              }}
            >
              Review next
            </Button>
          </Tooltip>
          <p className="m-0 text-[12px] text-ink-muted" data-testid="review-next-why">
            {reviewNextLabel(name(next.sessionId), next.words)}
          </p>
        </div>
      ) : null}
      {view.held.length ? (
        <ul className="m-0 flex list-none flex-col gap-1 p-0" aria-label="Held by the review budget">
          {view.held.map((id) => (
            <li key={id} className="flex flex-wrap items-center gap-2 text-[12px]">
              <span className="min-w-0 flex-1 truncate">{name(id)} waits for the review budget</span>
              <Button
                size="dense"
                variant="ghost"
                data-testid="review-budget-start-anyway"
                icon={<Play className="size-4" aria-hidden="true" />}
                onClick={() => void attempt(() => host.call('reviewBudget.startAnyway', { sessionId: id }))}
              >
                Start anyway
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
