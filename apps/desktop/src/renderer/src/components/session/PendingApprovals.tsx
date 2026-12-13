import { ChevronDown, ChevronUp, LocateFixed, ShieldAlert } from 'lucide-react';
import { Badge, Button } from '@ade/ui';
import { useMemo, useState } from 'react';
import { pendingApprovals, pendingApprovalsText } from '../../lib/pending-approvals.ts';
import { EMPTY, useStore } from '../../lib/store.ts';
import { ApprovalCard } from './TimelineItems.tsx';
// AP-13
import { FileText } from 'lucide-react';
import { planReviewHeading, planVersionOf } from '@ade/session-core';
import { isPlanItem, planWaitingText, useSessionDrafts } from '../../lib/plan-review.ts';

/**
 * AP-02: the approvals still waiting, pinned under the timeline so they never scroll away while the agent keeps
 * working. The bar counts them; opening it lists every undecided request with its own Allow and Reject buttons.
 * The parent keys it by session, so another session starts closed.
 */
export function PendingApprovals({ sessionId }: { sessionId: string }) {
  const items = useStore((s) => s.views[sessionId]?.items ?? EMPTY);
  const pending = useMemo(() => pendingApprovals(items), [items]);
  const set = useStore((s) => s.set);
  const [open, setOpen] = useState(false);
  // AP-13: a plan to review is named as such, with its draft comments counted; it is reviewed in the timeline.
  const fold = useStore((s) => s.views[sessionId]?.planReviews);
  const drafts = useSessionDrafts(sessionId).length;
  const planText = (requestId: string) => planWaitingText(planReviewHeading((fold && planVersionOf(fold, requestId)?.version) ?? 1), drafts);
  const plans = pending.filter(isPlanItem);
  const others = pending.filter((p) => !isPlanItem(p));
  const summary = [...plans.map((p) => planText(p.requestId)), ...(others.length ? [pendingApprovalsText(others)] : [])].join(' · ');

  if (!pending.length) return null;
  const listId = `pending-approvals-${sessionId}`;
  return (
    <section aria-label="Approvals waiting" className="mx-4 mb-2 flex shrink-0 flex-col gap-2 rounded-[var(--radius)] border-2 border-attention-line bg-attention-tint p-2" data-testid="pending-approvals">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((o) => !o)}
        className="flex min-h-9 w-full items-center gap-2 rounded-[var(--radius-small)] px-1.5 text-left text-attention focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        <ShieldAlert className="size-4 shrink-0" aria-hidden="true" />
        <Badge tone="attention" data-testid="pending-approvals-count">{pending.length}</Badge>
        <span className="font-semibold">{summary}</span>
        <span className="flex-1" />
        <span className="text-[12px] text-ink-muted">{open ? 'Hide' : 'Show'}</span>
        {open ? <ChevronDown className="size-4 shrink-0" aria-hidden="true" /> : <ChevronUp className="size-4 shrink-0" aria-hidden="true" />}
      </button>
      {open ? (
        <ol id={listId} className="flex max-h-[45vh] flex-col gap-2 overflow-auto">
          {pending.map((item) => (
            <li key={item.key} className="flex flex-col gap-1">
              {isPlanItem(item) ? (
                <div className="flex items-center gap-2 rounded-[var(--radius)] border border-line bg-surface px-3 py-2">
                  <FileText className="size-4 text-ink-muted" aria-hidden="true" />
                  <span className="font-semibold">{planText(item.requestId)}</span>
                  <span className="text-ink-muted">Review it in the timeline.</span>
                </div>
              ) : (
                <ApprovalCard item={item} sessionId={sessionId} />
              )}
              <div>
                <Button
                  size="dense"
                  variant="ghost"
                  icon={<LocateFixed className="size-4" aria-hidden="true" />}
                  onClick={() => set({ timelineFocus: { sessionId, key: item.key, seq: Date.now() } })}
                >
                  Show in timeline
                </Button>
              </div>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}
