import { Check, FileClock } from 'lucide-react';
import { useState } from 'react';
import { Button, cx } from '@ade/ui';
import { staleCardTitle, STALE_WORDS, type TimelineItem } from '@ade/session-core';
import { firstFiles, openOnCard, useStaleReads } from '../../lib/stale-reads.ts';
import { useStore } from '../../lib/store.ts';
import { markSeen, StaleActions } from './StaleChip.tsx';

type Item = Extract<TimelineItem, { kind: 'stale' }>;

/**
 * PL-10: the card the first time a file the agent read changes elsewhere, one per turn. It tells the supervisor, never
 * the agent: Tell the agent only drafts a message, Bring the base in opens Review, Seen quietens the files.
 */
export function StaleItem({ item, sessionId }: { item: Item; sessionId: string }) {
  const view = useStaleReads(sessionId);
  const ended = useStore((s) => {
    const state = s.sessions[sessionId]?.state;
    return state === 'landed' || state === 'discarded';
  });
  const [busy, setBusy] = useState(false);
  const open = ended ? [] : openOnCard(item.entries, view);
  const paths = item.entries.map((e) => e.path).filter((p, i, all) => all.indexOf(p) === i);
  const sources = [...new Set(item.entries.map((e) => e.source))];
  const state = ended ? null : open.length ? null : item.entries.every((e) => e.seen) ? STALE_WORDS.seen : 'No longer changed elsewhere, or seen';
  return (
    <section
      role="region"
      aria-label={STALE_WORDS.chip}
      className={cx('ade-fence flex flex-col gap-2 rounded-[var(--radius)] border p-3', open.length ? 'border-attention-line bg-attention-tint' : 'border-line bg-surface')}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <FileClock className={cx('size-4 shrink-0', open.length ? 'text-attention' : 'text-accent-soft')} aria-hidden="true" />
        <span className="font-semibold">{staleCardTitle(paths.length)}</span>
      </div>
      <span className="font-mono text-[12px] break-all">{firstFiles(paths)}</span>
      <span className="text-[12px] text-ink-muted">{sources.map((s) => STALE_WORDS[s]).join(' · ')}</span>
      {state ? (
        <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-ink">
          <Check className="size-3.5" aria-hidden="true" />
          {state}
        </span>
      ) : null}
      {open.length ? (
        <div className="flex flex-wrap items-center gap-2">
          <StaleActions sessionId={sessionId} entries={open} busy={busy} />
          <Button
            size="dense"
            busy={busy}
            icon={<Check className="size-4" aria-hidden="true" />}
            onClick={async () => {
              setBusy(true);
              await markSeen(
                sessionId,
                open.map((e) => e.path),
              );
              setBusy(false);
            }}
          >
            {STALE_WORDS.seen}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
