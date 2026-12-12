import type { RemoteTarget } from './remote-target.ts';

/**
 * HI-17: the remote machines the host knows, by their stand-in folder. `remoteFor(path)` is how Git, the agent
 * layer and file services decide whether a path is on this machine (null) or on a remote one.
 */
const targets = new Set<RemoteTarget>();

export function registerRemote(target: RemoteTarget): void {
  targets.add(target);
}

export function unregisterRemote(target: RemoteTarget): void {
  targets.delete(target);
}

export function remoteFor(path: string | null | undefined): RemoteTarget | null {
  if (!path || !targets.size) return null;
  for (const t of targets) if (t.owns(path)) return t;
  return null;
}

export function registeredRemotes(): RemoteTarget[] {
  return [...targets];
}
