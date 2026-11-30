import { BellOff, MessageSquarePlus, Shrink } from 'lucide-react';
import { Button } from '@ade/ui';
import { compactionTitle, type TimelineItem } from '@ade/session-core';
import { host } from '../../lib/bridge.ts';
import { remindAfterCompaction } from '../../lib/context.ts';
import { attempt } from '../../lib/store.ts';

/**
 * WA-13: the agent shortened its memory (its context fell by at least 30% and 20,000 tokens in one conversation).
 * Remind puts the user's corrections, lessons, fence and open receipt items in the message box; nothing is sent.
 */
export function CompactionItem({ item, sessionId }: { item: Extract<TimelineItem, { kind: 'context-compacted' }>; sessionId: string }) {
  return (
    <section role="region" aria-label="The agent shortened its memory" className="flex flex-col gap-2.5 rounded-[var(--radius)] border border-attention-line bg-attention-tint p-3">
      <div className="flex items-start gap-2 font-semibold text-attention">
        <Shrink className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 break-words">{compactionTitle(item)}</span>
      </div>
      {item.dismissed ? (
        <div className="text-ink-muted">Marked as not needed.</div>
      ) : (
        <>
          <div className="text-ink-muted">Remind puts your corrections in this session, your lessons, the fence and open receipt items in the message box, to edit and send.</div>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" size="dense" icon={<MessageSquarePlus className="size-4" aria-hidden="true" />} onClick={() => void remindAfterCompaction(sessionId)}>
              Remind
            </Button>
            <Button variant="ghost" size="dense" icon={<BellOff className="size-4" aria-hidden="true" />} onClick={() => void attempt(() => host.call('context.dismissCompaction', { sessionId, seq: item.seq }))}>
              Not needed
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

/** WA-13: where a fresh start began a new conversation; everything above it stays readable. */
export function FreshStartDivider({ item }: { item: Extract<TimelineItem, { kind: 'fresh-start' }> }) {
  const fill = item.before !== null ? ` · context ${item.before}%${item.after !== null ? ` to ${item.after}%` : ''}` : item.after !== null ? ` · context ${item.after}%` : '';
  return (
    <div className="flex items-center gap-3 text-[12px] font-semibold text-accent-soft" role="separator" aria-label={`Fresh start${fill}`}>
      <span className="h-px flex-1 bg-accent/50" />
      Fresh start{fill}
      <span className="h-px flex-1 bg-accent/50" />
    </div>
  );
}
