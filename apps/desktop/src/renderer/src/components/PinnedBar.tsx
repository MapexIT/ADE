import { maybeTitle } from '@ade/session-core';
import { Pin } from 'lucide-react';
import { Button } from '@ade/ui';
import { useStore } from '../lib/store.ts';
import { SessionMarkOf } from './SessionMark.tsx';
import { Tooltip } from './Tooltip.tsx';

/**
 * PL-14: the top of a panel pinned to one session. Says which session in words, offers to select it in the Sessions
 * list, and to follow the selection again instead.
 */
export function PinnedBar({ sessionId, onFollow }: { sessionId: string; onFollow: () => void }) {
  const title = useStore((s) => maybeTitle(s.sessions[sessionId]) ?? '');
  const selected = useStore((s) => s.selectedSessionId === sessionId);
  return (
    <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-line bg-surface px-2 text-[12px] text-ink-muted" data-testid="pinned-bar">
      <Pin className="size-3.5 shrink-0 text-accent-soft" aria-hidden="true" />
      <span className="flex min-w-[8rem] flex-1 items-center gap-1">
        Pinned to <SessionMarkOf sessionId={sessionId} className="align-middle" />
        <Tooltip label={title}><span className="min-w-0 truncate text-ink">{title}</span></Tooltip>
      </span>
      <span className="ml-auto flex shrink-0 gap-1">
        {!selected ? (
          <Button size="dense" variant="ghost" onClick={() => useStore.getState().selectSession(sessionId)}>
            Select in list
          </Button>
        ) : null}
        <Button size="dense" variant="ghost" onClick={onFollow}>
          Follow the selected session
        </Button>
      </span>
    </div>
  );
}
