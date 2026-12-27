import type { LoopRun } from '@ade/contracts';
import { useEffect } from 'react';
import { create } from 'zustand';
import { host } from './bridge.ts';

/** PL-22: the loops of each workspace, kept fresh from `loops.changed`. */

interface LoopStore {
  runs: Record<string, LoopRun[]>;
  load(workspaceId: string): Promise<void>;
}

export const useLoopRuns = create<LoopStore>((set) => ({
  runs: {},
  async load(workspaceId) {
    const runs = await host.call('loops.list', { workspaceId });
    set((s) => ({ runs: { ...s.runs, [workspaceId]: sortRuns(runs) } }));
  },
}));

const live = (r: LoopRun) => r.status === 'running' || r.status === 'paused';
/** Loops that have not ended first, then the newest. */
export const sortRuns = (runs: readonly LoopRun[]) => [...runs].sort((a, b) => Number(live(b)) - Number(live(a)) || b.createdAt.localeCompare(a.createdAt));

export function applyLoop(list: readonly LoopRun[], runId: string, run: LoopRun | null): LoopRun[] {
  const others = list.filter((r) => r.id !== runId);
  return sortRuns(run ? [...others, run] : others);
}

export function useLoops(workspaceId: string | null): LoopRun[] | undefined {
  useEffect(() => {
    if (!workspaceId) return;
    const off = host.on('loops.changed', (e) => {
      const known = useLoopRuns.getState().runs[e.workspaceId];
      if (known) useLoopRuns.setState((s) => ({ runs: { ...s.runs, [e.workspaceId]: applyLoop(known, e.runId, e.run) } }));
    });
    void useLoopRuns.getState().load(workspaceId).catch(() => undefined);
    return off;
  }, [workspaceId]);
  return useLoopRuns((s) => (workspaceId ? s.runs[workspaceId] : undefined));
}
