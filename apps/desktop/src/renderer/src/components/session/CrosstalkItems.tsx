import { Flag, MessageSquareDashed, MessageSquareShare } from 'lucide-react';
import { Badge } from '@ade/ui';
import { CLAIM_NOTE, type NoteFrom } from '@ade/contracts';
import type { TimelineItem } from '@ade/session-core';
import { SessionLabel } from '../SessionMark.tsx';

/** CO-16: this session's agent staked a claim through crosstalk. Peers see it in `list_peers`. */
export function ClaimItem({ item }: { item: Extract<TimelineItem, { kind: 'crosstalk-claim' }> }) {
  return (
    <section role="region" aria-label="Claim" className="flex flex-col gap-1.5 rounded-[var(--radius)] border border-line bg-surface p-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Flag className="size-4 shrink-0 text-accent-soft" aria-hidden="true" />
        <span className="font-semibold">Claimed</span>
        <span className="min-w-0 font-mono text-[12px] break-all">{item.paths.join(', ')}</span>
        <Badge className="ml-auto shrink-0">{CLAIM_NOTE}</Badge>
      </div>
      {item.reason ? <p className="m-0 pl-6 break-words text-ink-muted">{item.reason}</p> : null}
      <p className="m-0 pl-6 text-[12px] text-ink-muted">Other sessions of this workspace see it in crosstalk. Nothing stops them from changing these paths.</p>
    </section>
  );
}

const OUTCOME_WORDS = { delivered: 'Delivered by you', dropped: 'Dropped by you' } as const;

/** CO-16: this session's agent left a note for a peer. It reaches the peer only if the user delivers it. */
export function NoteItem({ item }: { item: Extract<TimelineItem, { kind: 'crosstalk-note' }> }) {
  const status = item.outcome ? `${OUTCOME_WORDS[item.outcome]}${item.outcome === 'delivered' && item.edited ? ', edited' : ''}` : 'Waiting for you in Needs you';
  const shown = item.outcome === 'delivered' && item.deliveredText ? item.deliveredText : item.text;
  return (
    <section role="region" aria-label="Note for another session" className="flex flex-col gap-1.5 rounded-[var(--radius)] border border-line bg-surface p-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <MessageSquareDashed className="size-4 shrink-0 text-accent-soft" aria-hidden="true" />
        <span className="font-semibold">Note for</span>
        <SessionLabel sessionId={item.toSessionId} fallback={item.toName} />
        <Badge tone={item.outcome ? 'neutral' : 'accent'} className="ml-auto shrink-0">
          {status}
        </Badge>
      </div>
      <blockquote className="m-0 ml-6 border-l-2 border-line pl-3 whitespace-pre-wrap break-words text-ink-muted">{shown}</blockquote>
    </section>
  );
}

/** CO-16: the line above a delivered note in the target's timeline. */
export function NoteFromLabel({ from }: { from: NoteFrom }) {
  return (
    <div className="ml-auto flex max-w-[75%] items-center gap-1.5 text-[12px] text-accent-soft" data-testid="note-from">
      <MessageSquareShare className="size-3.5 shrink-0" aria-hidden="true" />
      <span>Note from</span>
      <span className="inline-flex min-w-0 items-center">
        <SessionLabel sessionId={from.sessionId} fallback={from.name} size="sm" />,
      </span>
      <span>delivered by you</span>
    </div>
  );
}
