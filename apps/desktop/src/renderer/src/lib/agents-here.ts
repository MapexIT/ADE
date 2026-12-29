import type { AgentStatus } from '@ade/contracts';
import { create } from 'zustand';
import { host } from './bridge.ts';
import { useRemote } from './remote.ts';
import { useStore } from './store.ts';
import { useEffect } from 'react';

/**
 * HI-17: the agents where the current workspace's sessions run. A local workspace's are this computer's; a remote one's
 * are asked of its machine, once it is connected and each time a picker opens.
 */
interface RemoteAgentsState {
  /** By host: what was found there, and why the last look failed. */
  byHost: Record<string, { agents: AgentStatus[] | null; problem: string | null; checking: boolean }>;
  load(workspaceId: string, hostName: string, refresh?: boolean): Promise<void>;
}

const NOTHING = { agents: null, problem: null, checking: false };
/** The newest look per host: the answer of an older one is dropped. */
const asked = new Map<string, number>();

export const useRemoteAgents = create<RemoteAgentsState>((set, get) => ({
  byHost: {},
  async load(workspaceId, hostName, refresh = false) {
    const mine = (asked.get(hostName) ?? 0) + 1;
    asked.set(hostName, mine);
    const put = (next: Partial<RemoteAgentsState['byHost'][string]>) =>
      asked.get(hostName) === mine && set({ byHost: { ...get().byHost, [hostName]: { ...(get().byHost[hostName] ?? NOTHING), ...next } } });
    put({ checking: true });
    try {
      put({ agents: await host.call('agents.status', { refresh, workspaceId }), problem: null, checking: false });
    } catch (err) {
      put({ agents: null, problem: (err as Error).message, checking: false });
    }
  },
}));

const NONE: AgentStatus[] = [];

export interface AgentsHere {
  agents: AgentStatus[];
  /** The remote machine they are on, or null for this computer. */
  remoteHost: string | null;
  /** Why the remote machine's agents are not known. */
  problem: string | null;
  checking: boolean;
  recheck(): Promise<void>;
}

/** `active`: the picker is open. Nothing is asked of a remote machine otherwise. `of`: another workspace than the open one. */
export function useAgentsHere(active: boolean, of?: string | null): AgentsHere {
  const local = useStore((s) => s.agents);
  const workspaceId = useStore((s) => of ?? s.workspaceId);
  const remoteHost = useStore((s) => s.workspaces.find((w) => w.id === (of ?? s.workspaceId))?.remote?.host ?? null);
  const kind = useRemote((s) => (remoteHost ? (s.statuses[remoteHost]?.kind ?? null) : null));
  const there = useRemoteAgents((s) => (remoteHost ? s.byHost[remoteHost] : undefined)) ?? NOTHING;
  const load = useRemoteAgents((s) => s.load);
  useEffect(() => {
    if (active && workspaceId && remoteHost) void load(workspaceId, remoteHost);
  }, [active, workspaceId, remoteHost, kind, load]);
  if (!remoteHost || !workspaceId) return { agents: local, remoteHost: null, problem: null, checking: false, recheck: () => useStore.getState().refreshAgents(true) };
  return { agents: there.agents ?? NONE, remoteHost, problem: there.problem, checking: there.checking, recheck: () => load(workspaceId, remoteHost, true) };
}
