import { RefreshCw, Server, SquareTerminal } from 'lucide-react';
import { Button, cx } from '@ade/ui';
import type { Workspace } from '@ade/contracts';
import { host } from '../../lib/bridge.ts';
import { openRemoteTerminal, useRemote } from '../../lib/remote.ts';
import { currentWorkspace, useStore } from '../../lib/store.ts';

/** HI-17: says that a workspace is on another computer: an icon and the host in words. */
export function RemoteMarker({ workspace, className }: { workspace: Pick<Workspace, 'remote'>; className?: string }) {
  if (!workspace.remote) return null;
  return (
    <span className={cx('inline-flex items-center gap-1 text-[11px] text-accent-soft', className)}>
      <Server className="size-3.5 shrink-0" aria-hidden="true" />
      <span>on {workspace.remote.host}</span>
    </span>
  );
}

/**
 * HI-17: the connection of the current remote workspace, when it is not simply connected: reconnecting with its
 * countdown, or failed with what helps (try again, or a terminal running ssh to trust the host or sign in).
 */
export function RemoteBanner() {
  const ws = useStore(currentWorkspace);
  const remoteHost = ws?.remote?.host ?? null;
  const status = useRemote((s) => (remoteHost ? s.statuses[remoteHost] : undefined));
  if (!remoteHost || !status || status.kind === 'connected' || status.kind === 'idle') return null;
  const showTerminal = status.action === 'trust-host' || status.action === 'sign-in';
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 border-b border-line bg-accent-tint px-4 py-2">
      <Server className="size-4 shrink-0 text-accent-soft" aria-hidden="true" />
      <span className="min-w-0 flex-1">{status.words}</span>
      {status.kind === 'failed' ? (
        <>
          {showTerminal ? (
            <Button size="dense" onClick={() => void openRemoteTerminal(remoteHost).catch((err: Error) => useStore.getState().toast(err.message, 'danger'))} icon={<SquareTerminal className="size-4" aria-hidden="true" />}>
              Open a terminal running ssh {remoteHost}
            </Button>
          ) : null}
          <Button size="dense" onClick={() => void host.call('remote.retry', { host: remoteHost }).catch((err: Error) => useStore.getState().toast(err.message, 'danger'))} icon={<RefreshCw className="size-4" aria-hidden="true" />}>
            Try again
          </Button>
        </>
      ) : null}
    </div>
  );
}
