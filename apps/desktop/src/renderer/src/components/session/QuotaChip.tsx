import { Hourglass, X } from 'lucide-react';
import type { Session } from '@ade/contracts';
import { isTerminal, QUOTA_KIND_WORDS, resumesText } from '@ade/session-core';
import { host } from '../../lib/bridge.ts';
import { useNow } from '../../lib/quota.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { Tooltip } from '../Tooltip.tsx';

/**
 * SR-11: the session header's word for a usage limit: "Resumes at 15:02" with Cancel while a resume is armed, or
 * "Stopped on a usage limit" while the session waits for the user. Nothing when there is no limit.
 */
export function QuotaChip({ session }: { session: Session }) {
  const quota = useStore((s) => s.views[session.id]?.quota);
  const now = useNow();
  if (!quota?.reached || isTerminal(session.state)) return null;
  const words = quota.armed ? resumesText(quota.armed.at, now) : quota.missed ? 'Resume time passed' : `Stopped: ${QUOTA_KIND_WORDS[quota.reached.kind].toLowerCase()}`;
  return (
    <span className="inline-flex min-h-7 items-center gap-1.5 rounded-[var(--radius-small)] border border-attention-line bg-attention-tint pr-1 pl-2 text-[12px] font-semibold text-attention" role="status">
      <Hourglass className="size-3.5" aria-hidden="true" />
      <span>{words}</span>
      {quota.armed ? (
        <Tooltip label="Cancel the armed resume"><button
          type="button"
          aria-label="Cancel the armed resume"
          onClick={() => void attempt(() => host.call('quota.cancel', { sessionId: session.id }))}
          className="inline-flex min-h-6 items-center gap-1 rounded-[var(--radius-small)] px-1.5 font-normal text-ink transition-colors duration-[var(--motion)] ease-[var(--ease)] hover:bg-accent/20 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
        >
          <X className="size-3.5" aria-hidden="true" />
          Cancel
        </button></Tooltip>
      ) : (
        <span className="pr-1.5" />
      )}
    </span>
  );
}
