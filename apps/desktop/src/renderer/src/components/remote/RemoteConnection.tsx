import * as Popover from '@radix-ui/react-popover';
import { Activity, Plug, PlugZap, RefreshCw, Server, Settings, Unplug } from 'lucide-react';
import { useEffect, useState } from 'react';
import { readRemoteReconnect, remoteWaitWords, type RemoteCheckResult, type RemoteStatus } from '@ade/contracts';
import { Button, cx } from '@ade/ui';
import { host } from '../../lib/bridge.ts';
import { useRemote } from '../../lib/remote.ts';
import { currentWorkspace, useStore } from '../../lib/store.ts';
import { Tooltip } from '../Tooltip.tsx';

/** Session states in which an agent is running and would be stopped by Disconnect. */
const LIVE_STATES = new Set(['starting', 'working', 'waiting-on-user']);

const METHODS = { connect: 'remote.connect', disconnect: 'remote.disconnect', reconnect: 'remote.reconnect' } as const;

/** The remaining wait, ticking once a second while `retryAt` is set. */
export function useCountdown(retryAt: number | null): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (retryAt === null) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [retryAt]);
  return retryAt === null ? null : Math.max(0, retryAt - now);
}

/** HI-17: the short label on the top bar button and the full sentence for the popover, both in words. Pure. */
export function connectionText(status: RemoteStatus | undefined, hostName: string, remainingMs: number | null): { short: string; full: string } {
  if (!status) return { short: 'Not connected', full: `Not connected to ${hostName}` };
  switch (status.kind) {
    case 'connected': {
      const ms = status.latencyMs !== null ? ` · ${status.latencyMs} ms` : '';
      return { short: `Connected${ms}`, full: `Connected to ${hostName}${ms}` };
    }
    case 'connecting':
      return status.attempt && status.attempt > 1
        ? { short: `Reconnecting (attempt ${status.attempt})`, full: `Reconnecting to ${hostName} (attempt ${status.attempt})` }
        : { short: 'Connecting', full: `Connecting to ${hostName}` };
    case 'waiting': {
      const wait = remoteWaitWords(remainingMs ?? 0);
      const attempt = status.attempt ? ` (attempt ${status.attempt})` : '';
      const lead = status.wasConnected ? 'Connection lost.' : 'Could not connect.';
      return { short: `Reconnecting in ${wait}`, full: `${lead} Reconnecting in ${wait}${attempt}.${status.reason ? ` ${status.reason}` : ''}` };
    }
    case 'disconnected':
      return { short: 'Disconnected by you', full: status.words };
    case 'failed':
      if (status.action === 'sign-in') return { short: 'Needs your password', full: status.words };
      return { short: 'Failed', full: `Failed: ${status.words}` };
    case 'idle':
      return { short: 'Not connected', full: `${status.words}. ADE connects when something needs it.` };
  }
}

/**
 * HI-17: the connection of the current remote workspace, always in the top bar while a remote workspace is the
 * current one (and not rendered at all otherwise). Its popover has Connect, Disconnect, Check connection and
 * Reconnect now, the state in words with a live countdown, and the last check's result.
 */
export function RemoteConnectionControl() {
  const ws = useStore(currentWorkspace);
  const hostName = ws?.remote?.host ?? null;
  if (!ws || !hostName) return null;
  return <ConnectionPopover workspaceId={ws.id} hostName={hostName} />;
}

function ConnectionPopover({ workspaceId, hostName }: { workspaceId: string; hostName: string }) {
  const status = useRemote((s) => s.statuses[hostName]);
  const liveSessions = useStore((s) => Object.values(s.sessions).filter((x) => x.workspaceId === workspaceId && LIVE_STATES.has(x.state)).length);
  const toast = useStore((s) => s.toast);
  const set = useStore((s) => s.set);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<null | 'connect' | 'disconnect' | 'reconnect' | 'check'>(null);
  const [check, setCheck] = useState<RemoteCheckResult | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [reconnect, setReconnect] = useState<{ maxBackoffSeconds: number; autoReconnect: boolean } | null>(null);
  const remaining = useCountdown(status?.kind === 'waiting' ? status.retryAt : null);
  const text = connectionText(status, hostName, remaining);
  const kind = status?.kind ?? 'idle';

  useEffect(() => {
    if (!open) return;
    setConfirm(false);
    void Promise.all([host.call('settings.get', { key: 'remote.maxBackoffSeconds' }), host.call('settings.get', { key: 'remote.autoReconnect' })]).then(
      ([max, auto]) => setReconnect(readRemoteReconnect(max.value, auto.value)),
      () => undefined,
    );
  }, [open]);
  // A check belongs to the host it was made for.
  useEffect(() => setCheck(null), [hostName]);

  const run = async (what: 'connect' | 'disconnect' | 'reconnect') => {
    setBusy(what);
    try {
      const next = await host.call(METHODS[what], { host: hostName });
      useRemote.setState((s) => ({ statuses: { ...s.statuses, [next.host]: next } }));
    } catch (err) {
      toast((err as Error).message, 'danger');
    } finally {
      setBusy(null);
      setConfirm(false);
    }
  };
  const runCheck = async () => {
    setBusy('check');
    try {
      setCheck(await host.call('remote.check', { host: hostName }));
    } catch (err) {
      toast((err as Error).message, 'danger');
    } finally {
      setBusy(null);
    }
  };
  const disconnect = () => (liveSessions && !confirm ? setConfirm(true) : void run('disconnect'));

  const Icon = kind === 'connected' ? PlugZap : kind === 'disconnected' || kind === 'failed' ? Unplug : kind === 'idle' ? Plug : RefreshCw;
  const canConnect = kind !== 'connected' && kind !== 'connecting';
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Tooltip label={`Connection to ${hostName}`} description={`${text.full}. Click for Connect, Disconnect, Check connection and Reconnect now.`}>
        <Popover.Trigger asChild>
          <Button
            size="dense"
            variant={kind === 'connected' ? 'secondary' : 'attention'}
            data-testid="remote-connection"
            aria-label={`Remote connection: ${text.full}`}
            icon={<Icon className={cx('size-4', kind === 'connected' ? 'text-accent-soft' : '', kind === 'connecting' && 'motion-safe:animate-spin')} aria-hidden="true" />}
          >
            <span className="max-w-48 truncate">{text.short}</span>
          </Button>
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          collisionPadding={8}
          aria-label={`Connection to ${hostName}`}
          className="ade-pop z-50 flex w-[24rem] flex-col gap-3 rounded-[var(--radius)] border border-line bg-[var(--surface-glass)] p-3 shadow-[var(--shadow-pop)] backdrop-blur-xl"
        >
          <div className="flex items-center gap-2">
            <Server className="size-4 shrink-0 text-accent-soft" aria-hidden="true" />
            <h2 className="m-0 text-[13px] font-semibold">Connection to {hostName}</h2>
          </div>
          <p role="status" data-testid="remote-connection-state" className="m-0 text-[13px] text-ink">
            {text.full}
          </p>
          {kind === 'failed' && status?.action && status.action !== 'retry' ? (
            <p className="m-0 text-[12px] text-ink-muted">
              ADE does not retry this on its own: it needs you first.{' '}
              {status.action === 'sign-in' || status.action === 'trust-host' ? 'Connect asks in ADE, as Sign in in the banner does.' : 'The banner above the page says what helps.'}
            </p>
          ) : null}
          <div className="grid grid-cols-2 gap-2">
            <Button size="dense" busy={busy === 'connect'} disabled={!canConnect || busy !== null} onClick={() => void run('connect')} icon={<Plug className="size-4" aria-hidden="true" />}>
              Connect
            </Button>
            <Button size="dense" busy={busy === 'disconnect'} disabled={kind === 'disconnected' || busy !== null} onClick={disconnect} icon={<Unplug className="size-4" aria-hidden="true" />}>
              Disconnect
            </Button>
            <Button size="dense" busy={busy === 'check'} disabled={busy !== null} onClick={() => void runCheck()} icon={<Activity className="size-4" aria-hidden="true" />}>
              Check connection
            </Button>
            <Button size="dense" busy={busy === 'reconnect'} disabled={busy !== null || kind === 'connecting'} onClick={() => void run('reconnect')} icon={<RefreshCw className="size-4" aria-hidden="true" />}>
              Reconnect now
            </Button>
          </div>
          {confirm ? (
            <div role="alert" className="flex flex-col gap-2 rounded-[var(--radius-small)] border border-accent bg-accent-tint p-3 text-[12px]">
              <p className="m-0 font-semibold text-ink">
                {liveSessions === 1 ? 'One session is working' : `${liveSessions} sessions are working`} on {hostName}.
              </p>
              <p className="m-0 text-ink">
                Disconnecting ends their agents and the commands they run there; the turns stop. Worktrees and changes stay on {hostName}. Terminals run their own ssh and stay open. ADE does not reconnect until you press Connect.
              </p>
              <div className="flex gap-2">
                <Button size="dense" variant="primary" onClick={() => void run('disconnect')} icon={<Unplug className="size-4" aria-hidden="true" />}>
                  Disconnect anyway
                </Button>
                <Button size="dense" onClick={() => setConfirm(false)}>
                  Stay connected
                </Button>
              </div>
            </div>
          ) : (
            <p className="m-0 text-[12px] text-ink-muted">Disconnect ends agents and commands running on {hostName} and stops automatic reconnects until you press Connect. Terminals keep their own ssh.</p>
          )}
          {check ? (
            <p data-testid="remote-connection-check" className="m-0 rounded-[var(--radius-small)] border border-line bg-surface/60 px-3 py-2 text-[12px] text-ink">
              <span className="font-semibold">{check.ok ? 'Check passed. ' : 'Check failed. '}</span>
              {check.words}
            </p>
          ) : null}
          <div className="flex items-center justify-between gap-2 border-t border-line pt-2 text-[12px] text-ink-muted">
            <span>
              {reconnect
                ? reconnect.autoReconnect
                  ? `Automatic reconnect is on; waits double up to ${remoteWaitWords(reconnect.maxBackoffSeconds * 1000)}.`
                  : 'Automatic reconnect is off.'
                : null}
            </span>
            <Button
              size="dense"
              variant="ghost"
              onClick={() => {
                setOpen(false);
                set({ settingsOpen: true });
              }}
              icon={<Settings className="size-4" aria-hidden="true" />}
            >
              Reconnect settings
            </Button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
