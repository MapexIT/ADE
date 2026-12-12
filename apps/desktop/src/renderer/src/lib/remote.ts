import type { RemoteStatus, Workspace } from '@ade/contracts';
import { create } from 'zustand';
import { host } from './bridge.ts';
import { useStore } from './store.ts';
import { useTerminals } from './terminals.ts';

/**
 * HI-17: remote workspaces over SSH. The dialog's open state and each host's connection, as the host reports it
 * (`remote.status`), so the top bar marker and the banner can say it in words.
 */
interface RemoteState {
  dialogOpen: boolean;
  statuses: Record<string, RemoteStatus>;
  setDialogOpen(open: boolean): void;
}

export const useRemote = create<RemoteState>((set) => ({
  dialogOpen: false,
  statuses: {},
  setDialogOpen(open) {
    set({ dialogOpen: open });
  },
}));

/** Starts following connection changes; returns the unsubscribe. */
export function followRemote(): () => void {
  void host.call('remote.status', {}).then(
    (list) => useRemote.setState({ statuses: Object.fromEntries(list.map((s) => [s.host, s])) }),
    () => undefined,
  );
  return host.on('remote.status', (s) => useRemote.setState((st) => ({ statuses: { ...st.statuses, [s.host]: s } })));
}

/** Where a workspace lives, in words: `host:/path` for a remote one, the folder for a local one. */
export function workspaceLocation(w: Pick<Workspace, 'rootPath' | 'remote'>): string {
  return w.remote ? `${w.remote.host}:${w.remote.path}` : w.rootPath;
}

/**
 * Opens a terminal that runs `ssh <host>` interactively, so trusting a host key, typing a password or signing in to
 * an agent happens in ssh's (or the agent's) own flow. ADE never sees what is typed there.
 */
export async function openRemoteTerminal(hostName: string, command?: string[]): Promise<void> {
  const { cwd } = await host.call('remote.terminalFolder', { host: hostName });
  await useTerminals.getState().create({ kind: 'plain', cwd, sessionId: null, ...(command ? { command } : {}), title: `ssh · ${hostName}` });
  useStore.getState().setTab('terminals');
}
