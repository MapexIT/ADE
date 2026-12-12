import { X } from 'lucide-react';
import { Button } from '@ade/ui';
import { useEffect, useState } from 'react';
import { host } from '../../lib/bridge.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { Tooltip } from '../Tooltip.tsx';

/**
 * PL-13: closes a session from its card in the Sessions list. The first press arms it and says what happens; a second
 * press within 4 seconds closes it: the turn is cancelled, the agent stops and the worktree goes, with the changes kept
 * as a patch for 30 days (RV-08). Nothing lands.
 */
export function CloseSessionButton({ sessionId, name }: { sessionId: string; name: string }) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);

  const close = async () => {
    setArmed(false);
    setBusy(true);
    const res = await attempt(() => host.call('sessions.close', { sessionId }));
    setBusy(false);
    if (res) useStore.getState().toast(res.patchPath ? `Closed ${name}. Its changes are kept as a patch for 30 days.` : `Closed ${name}.`);
  };

  return (
    <>
      <Tooltip label={armed ? 'Press again to close' : 'Close session'}>
      <Button
        size={armed ? 'dense' : 'icon'}
        variant={armed ? 'attention' : 'ghost'}
        className={armed ? 'shrink-0 px-2' : undefined}
        aria-label={armed ? `Confirm closing session ${name}` : `Close session ${name}`}
        disabled={busy}
        data-testid="close-session"
        onClick={() => (armed ? void close() : setArmed(true))}
      >
        <X className="size-4" aria-hidden="true" />
        {armed ? 'Close' : null}
      </Button>
      </Tooltip>
      {armed || busy ? (
        <p role="status" className="absolute right-0 top-full z-10 m-0 mt-1 w-64 rounded-[var(--radius)] border border-line bg-surface-raised px-3 py-2 text-[12px] text-ink">
          {busy ? 'Closing…' : 'Press Close again to stop the agent and remove the worktree. Changes not landed are kept as a patch for 30 days.'}
        </p>
      ) : null}
    </>
  );
}
