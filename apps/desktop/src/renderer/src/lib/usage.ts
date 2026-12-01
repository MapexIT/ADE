import { create } from 'zustand';
import { useEffect } from 'react';
import type { AgentId, CliUsage, UsageView } from '@ade/contracts';
import { host } from './bridge.ts';

/**
 * ST-08: usage per CLI in the renderer. The host pushes the whole view as `usage.changed` (at most twice a second)
 * while agents work; the panel and the readout read it from here. One subscription for the window, made once, so a
 * double mount (StrictMode) adds none.
 */
interface UsageState {
  view: UsageView | null;
  open: boolean;
  wired: boolean;
  wire(): void;
  reload(): Promise<void>;
  setOpen(open: boolean): void;
}

export const useUsage = create<UsageState>((set, get) => ({
  view: null,
  open: false,
  wired: false,
  wire() {
    if (get().wired) return;
    set({ wired: true });
    host.on('usage.changed', (view) => set({ view }));
    host.onConnection((up) => {
      if (up) void get().reload();
    });
    void get().reload();
  },
  async reload() {
    const view = await host.call('usage.get', {}).catch(() => null);
    if (view) set({ view });
  },
  setOpen(open) {
    set({ open });
    if (open) void get().reload();
  },
}));

/** Opens the Usage panel (top bar, readout, command palette). */
export const openUsage = () => useUsage.getState().setOpen(true);

export function useUsageView(): UsageView | null {
  useEffect(() => useUsage.getState().wire(), []);
  return useUsage((s) => s.view);
}

export function useCliUsage(agentId: AgentId | null | undefined): CliUsage | null {
  useEffect(() => useUsage.getState().wire(), []);
  return useUsage((s) => (agentId ? (s.view?.agents.find((a) => a.agentId === agentId) ?? null) : null));
}
