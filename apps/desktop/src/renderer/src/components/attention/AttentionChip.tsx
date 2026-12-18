import { Hourglass, Send } from 'lucide-react';
import { useState } from 'react';
import { Button, cx } from '@ade/ui';
import { attentionChipText } from '../../lib/attention-words.ts';
import { deliverNow, useAttention } from '../../lib/attention.ts';
import { useNotices } from '../../lib/notices.ts';
import { attempt } from '../../lib/store.ts';
import { Tooltip } from '../Tooltip.tsx';

const DESCRIPTION =
  'Attention windows are on: finished sessions, pull request changes and notices wait and come together as one summary. Approvals, questions and failures still come at once. Click to open the notifications.';

/**
 * AP-17: "Next delivery 14:30, 6 held" while attention windows are on, with Deliver now while something is held.
 * `inDrawer`: the same line at the top of the notifications drawer, with its words always shown.
 */
export function AttentionChip({ inDrawer = false }: { inDrawer?: boolean }) {
  const status = useAttention((s) => s.status);
  const [busy, setBusy] = useState(false);
  const text = attentionChipText(status);
  if (!status || !text) return null;
  const deliver = async () => {
    setBusy(true);
    await attempt(() => deliverNow());
    setBusy(false);
  };
  const deliverButton =
    status.held > 0 ? (
      <Tooltip label="Deliver now" description={status.summary}>
        <Button size="dense" variant="secondary" busy={busy} onClick={() => void deliver()} icon={<Send className="size-4" aria-hidden="true" />} data-testid={inDrawer ? 'attention-deliver-drawer' : 'attention-deliver'}>
          Deliver now
        </Button>
      </Tooltip>
    ) : null;
  if (inDrawer)
    return (
      <div className="flex items-center gap-2 border-b border-line px-4 py-2" data-testid="attention-drawer-line">
        <Hourglass className="size-4 text-accent-soft" aria-hidden="true" />
        <span className="text-[12px] text-ink-muted">{text}</span>
        <span className="ml-auto" />
        {deliverButton}
      </div>
    );
  return (
    <div role="group" aria-label="Attention windows" className="flex items-center gap-1">
      <Tooltip label={text} description={DESCRIPTION}>
        <Button
          size="dense"
          variant="ghost"
          data-testid="attention-chip"
          className={cx('relative', status.held > 0 ? 'text-accent-soft' : 'text-ink-muted')}
          onClick={() => useNotices.getState().setOpen(true)}
          aria-label={text}
          icon={<Hourglass className="size-4" aria-hidden="true" />}
        >
          <span className="hidden text-ink 2xl:inline" data-fit-hide="1">
            {text}
          </span>
          {/* Where the words do not fit, the count still shows. */}
          {status.held > 0 ? (
            <span aria-hidden="true" className="absolute -top-1 right-0 min-w-4 rounded-full bg-accent px-1 text-center text-[10px] leading-4 font-semibold text-accent-ink 2xl:hidden">
              {status.held > 99 ? '99+' : status.held}
            </span>
          ) : null}
        </Button>
      </Tooltip>
      {deliverButton}
    </div>
  );
}
