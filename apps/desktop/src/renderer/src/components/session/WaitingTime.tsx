import { cx } from '@ade/ui';
import { useEffect, useState } from 'react';
import { waitingWords } from '../../lib/waiting.ts';

/**
 * UI-R6: how long a request has waited on the user, in muted tabular numbers. It updates once a minute at most and is
 * not a live region, so it never interrupts a screen reader.
 */
export function WaitingTime({ since, className }: { since: string | null | undefined; className?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!since) return;
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, [since]);
  if (!since) return null;
  return <span className={cx('text-[12px] text-ink-muted tabular-nums', className)}>{waitingWords(since, now)}</span>;
}
