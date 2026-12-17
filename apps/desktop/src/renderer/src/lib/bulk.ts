import type { BulkRun } from '@ade/contracts';
import { useEffect } from 'react';
import { create } from 'zustand';
import { host } from './bridge.ts';
import { useStore } from './store.ts';

interface BulkStore {
  runs: Record<string, BulkRun>;
  workspaceId: string | null;
  load(workspaceId: string): Promise<void>;
  upsert(run: BulkRun): void;
}

/** CO-15: the bulk runs of the open workspace, kept live from `bulk.changed`. */
export const useBulk = create<BulkStore>((set, get) => ({
  runs: {},
  workspaceId: null,
  async load(workspaceId) {
    if (get().workspaceId === workspaceId) return;
    set({ workspaceId, runs: {} });
    const list = await host.call('bulk.list', { workspaceId }).catch(() => [] as BulkRun[]);
    if (get().workspaceId === workspaceId) set((s) => ({ runs: { ...Object.fromEntries(list.map((r) => [r.id, r])), ...s.runs } }));
  },
  upsert(run) {
    if (run.workspaceId === get().workspaceId) set((s) => ({ runs: { ...s.runs, [run.id]: run } }));
  },
}));

let following = false;
function follow() {
  if (following) return;
  following = true;
  host.on('bulk.changed', (e) => {
    if (e.workspaceId !== useBulk.getState().workspaceId) return;
    if (e.run) useBulk.getState().upsert(e.run);
    else
      useBulk.setState((s) => {
        const { [e.runId]: _gone, ...rest } = s.runs;
        return { runs: rest };
      });
    const { bulkFilter, set } = useStore.getState();
    if (!e.run && Object.values(bulkFilter).includes(e.runId)) set({ bulkFilter: Object.fromEntries(Object.entries(bulkFilter).filter(([, id]) => id !== e.runId)) });
  });
}

/** The open workspace's bulk runs, newest first. */
export function useBulkRuns(): BulkRun[] {
  const workspaceId = useStore((s) => s.workspaceId);
  const runs = useBulk((b) => b.runs);
  useEffect(() => {
    follow();
    if (workspaceId) void useBulk.getState().load(workspaceId);
  }, [workspaceId]);
  return Object.values(runs).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
