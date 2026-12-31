import type { FolderLook, NewFolderCheck, Workspace } from '@ade/contracts';
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { host, main } from './bridge.ts';
import { attempt, useStore } from './store.ts';

/** ST-13: the New folder dialog, and the question whether a folder may become a Git repository. */
interface FoldersState {
  newOpen: boolean;
  asking: { host: string | null; look: FolderLook; done?: () => void } | null;
  setNewOpen(open: boolean): void;
  ask(asking: FoldersState['asking']): void;
}

export const useFolders = create<FoldersState>((set) => ({
  newOpen: false,
  asking: null,
  setNewOpen: (newOpen) => set({ newOpen }),
  ask: (asking) => set({ asking }),
}));

/** The workspace is on the list now: shows it. */
export async function showWorkspace(ws: Workspace): Promise<void> {
  useStore.setState({ workspaces: await host.call('workspace.list', {}) });
  await useStore.getState().selectWorkspace(ws.id);
}

const openRepository = (where: string | null, path: string) => (where === null ? host.call('workspace.open', { path }) : host.call('remote.open', { host: where, path }));

/** Opens a folder as it is, when it is a repository with a commit; otherwise asks first. `done` runs once it is open. */
export async function openFolder(where: string | null, path: string, done?: () => void): Promise<void> {
  const look = await host.call('folder.look', { host: where, path });
  if (look.state !== 'repo') return useFolders.getState().ask({ host: where, look, ...(done ? { done } : {}) });
  await showWorkspace(await openRepository(where, look.path));
  if (look.repository) useStore.getState().toast(`${look.name} is inside the repository ${look.repository}, so ADE opened that.`);
  done?.();
}

/** A repository without commits, opened as it is: sessions wait for the first commit. */
export async function openWithoutCommit(where: string | null, path: string): Promise<void> {
  await showWorkspace(await openRepository(where, path));
}

export async function pickAndOpenWorkspace(): Promise<void> {
  const res = await attempt(() => main('main.pickDirectory', { title: 'Open a folder' }));
  if (res?.path) await attempt(() => openFolder(null, res.path!));
}

/** The folder a workspace is in, where a new one is likely wanted; the home folder when none is open there. */
export function parentToOffer(workspaces: readonly Workspace[], currentId: string | null, where: string | null): string {
  const there = workspaces.filter((w) => (w.remote?.host ?? null) === where && !w.missing);
  const ws = there.find((w) => w.id === currentId) ?? there[0];
  if (!ws) return '~';
  const parent = (ws.remote?.path ?? ws.rootPath).replace(/[\\/]+[^\\/]*[\\/]*$/, '');
  return /^[A-Za-z]:$/.test(parent) ? `${parent}\\` : parent || '/';
}

/** Checks the name and place while the user types, on that computer; `live` false waits (not connected yet). */
export function useNewFolderCheck(where: string | null, parent: string, name: string, live: boolean): NewFolderCheck | null {
  const key = JSON.stringify([where, parent.trim(), name.trim()]);
  const [found, setFound] = useState<{ key: string; check: NewFolderCheck } | null>(null);
  const wanted = live && !!parent.trim() && !!name.trim();
  useEffect(() => {
    if (!wanted) return;
    let current = true;
    const timer = setTimeout(() => {
      const [h, p, n] = JSON.parse(key) as [string | null, string, string];
      host.call('folder.check', { host: h, parent: p, name: n }).then(
        (check) => current && setFound({ key, check }),
        (err: Error) => current && setFound({ key, check: { path: null, problem: err.message, suggestion: null, notes: [] } }),
      );
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [key, wanted]);
  return wanted && found?.key === key ? found.check : null;
}
