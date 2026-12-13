import { Plug, RefreshCw, Server, SquareTerminal } from 'lucide-react';
import { Button, cx, EmptyState } from '@ade/ui';
import { REMOTE_UNSUPPORTED, type Workspace } from '@ade/contracts';
import { host } from '../../lib/bridge.ts';
import { openRemoteTerminal, useRemote } from '../../lib/remote.ts';
import { connectionText, useCountdown } from './RemoteConnection.tsx';
import { currentWorkspace, useStore, type Tab } from '../../lib/store.ts';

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
 * HI-17: the connection of the current remote workspace, when it is not simply connected: reconnecting (with
 * Reconnect now), disconnected by the user (with Connect), or failed with what helps (try again, or a terminal
 * running ssh to trust the host or sign in). The top bar's connection control has every action at any time.
 */
export function RemoteBanner() {
  const ws = useStore(currentWorkspace);
  const remoteHost = ws?.remote?.host ?? null;
  const status = useRemote((s) => (remoteHost ? s.statuses[remoteHost] : undefined));
  const remaining = useCountdown(status?.kind === 'waiting' ? status.retryAt : null);
  if (!remoteHost || !status || status.kind === 'connected' || status.kind === 'idle') return null;
  const showTerminal = status.action === 'trust-host' || status.action === 'sign-in';
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 border-b border-line bg-accent-tint px-4 py-2">
      <Server className="size-4 shrink-0 text-accent-soft" aria-hidden="true" />
      <span className="min-w-0 flex-1">{status.kind === 'waiting' ? connectionText(status, remoteHost, remaining).full : status.words}</span>
      {status.kind === 'disconnected' || status.kind === 'waiting' ? (
        <Button
          size="dense"
          onClick={() => void host.call(status.kind === 'waiting' ? 'remote.reconnect' : 'remote.connect', { host: remoteHost }).catch((err: Error) => useStore.getState().toast(err.message, 'danger'))}
          icon={status.kind === 'waiting' ? <RefreshCw className="size-4" aria-hidden="true" /> : <Plug className="size-4" aria-hidden="true" />}
        >
          {status.kind === 'waiting' ? 'Reconnect now' : 'Connect'}
        </Button>
      ) : null}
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

/** HI-17: pages whose features do not run on a remote workspace yet, and what to call them. */
export const REMOTE_GATED_TABS: Partial<Record<Tab, string>> = {
  worktrees: 'The Worktrees page',
  integrate: 'Integrate',
  bench: 'Bench',
  'pull-requests': 'Pull requests',
};

/** HI-17: shown instead of a page that does not work on a remote workspace yet, saying so in words. */
export function RemoteUnsupported({ feature, hostName }: { feature: string; hostName: string }) {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <EmptyState
        icon={<Server className="size-5" aria-hidden="true" />}
        title={`${feature}: ${REMOTE_UNSUPPORTED.toLowerCase()}`}
        body={`This workspace is on ${hostName}. Sessions, review, landing, files, terminals and runs work there; this page does not yet. Open a local workspace to use it.`}
      />
    </div>
  );
}
