import type { RemoteSignInPrompt, RemoteStatus, Workspace } from '@ade/contracts';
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
  /** Sign-in prompts from ssh waiting for the user, oldest first: what was asked only, never an answer. */
  prompts: RemoteSignInPrompt[];
  setDialogOpen(open: boolean): void;
}

export const useRemote = create<RemoteState>((set) => ({
  dialogOpen: false,
  statuses: {},
  prompts: [],
  setDialogOpen(open) {
    set({ dialogOpen: open });
  },
}));

/** Starts following connection changes and sign-in prompts; returns the unsubscribe. */
export function followRemote(): () => void {
  void host.call('remote.status', {}).then(
    (list) => useRemote.setState({ statuses: Object.fromEntries(list.map((s) => [s.host, s])) }),
    () => undefined,
  );
  void host.call('remote.prompts', {}).then(
    (list) => useRemote.setState((st) => ({ prompts: [...list, ...st.prompts.filter((p) => !list.some((q) => q.id === p.id))] })),
    () => undefined,
  );
  const offs = [
    host.on('remote.status', (s) => useRemote.setState((st) => ({ statuses: { ...st.statuses, [s.host]: s } }))),
    host.on('remote.prompt', (p) => useRemote.setState((st) => ({ prompts: [...st.prompts.filter((q) => q.id !== p.id), p] }))),
    host.on('remote.promptClosed', ({ id }) => useRemote.setState((st) => ({ prompts: st.prompts.filter((q) => q.id !== id) }))),
  ];
  return () => offs.forEach((off) => off());
}

/** Cancels every sign-in prompt shown (the dialog failed to draw): ssh gets no answer and the attempts end in words. */
export function cancelSignIns(): void {
  for (const p of useRemote.getState().prompts) void host.call('remote.answer', { id: p.id, answer: null }).catch(() => undefined);
  useRemote.setState({ prompts: [] });
}

/** Sign in (or trust the host): a connection the user starts, so ssh may ask in ADE's sign-in dialog. */
export function signInRemote(hostName: string): Promise<RemoteStatus> {
  return host.call('remote.retry', { host: hostName });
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
