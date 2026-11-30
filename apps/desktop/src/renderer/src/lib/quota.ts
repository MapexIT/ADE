import { create } from 'zustand';
import { useEffect, useMemo, useState } from 'react';
import { QuotaSettings, type AgentId, type AgentQuota, type ArmedResume } from '@ade/contracts';
import { suggestedResume } from '@ade/session-core';
import { host } from './bridge.ts';
import { useStore } from './store.ts';

/**
 * SR-11: usage limits in the renderer. A session's own limit comes from its projected events (`view.quota`); the
 * agent-wide state (the newest limit per agent whose reset lies ahead) from `quota.agents`, reloaded when the host
 * says a limit changed. One subscription for the whole window, made once, so a double mount (StrictMode) adds none.
 */
interface QuotaState {
  agents: AgentQuota[];
  armed: ArmedResume[];
  settings: QuotaSettings;
  wired: boolean;
  wire(): void;
  reload(): Promise<void>;
  putSettings(settings: QuotaSettings): void;
}

let reloadTimer: ReturnType<typeof setTimeout> | null = null;

export const useQuota = create<QuotaState>((set, get) => ({
  agents: [],
  armed: [],
  settings: QuotaSettings.parse({}),
  wired: false,
  wire() {
    if (get().wired) return;
    set({ wired: true });
    const later = () => {
      if (reloadTimer) clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => void get().reload(), 100);
    };
    host.on('quota.changed', later);
    host.on('session.changed', later);
    host.onConnection((up) => up && later());
    void get().reload();
    void host
      .call('quota.settings.get', {})
      .then((settings) => set({ settings }))
      .catch(() => undefined);
  },
  async reload() {
    const [agents, armed] = await Promise.all([host.call('quota.agents', {}).catch(() => null), host.call('quota.armed', {}).catch(() => null)]);
    if (agents) set({ agents });
    if (armed) set({ armed });
  },
  putSettings(settings) {
    set({ settings });
  },
}));

/** The agent-wide limit of one agent, or null. */
export function useAgentQuota(agentId: AgentId | null | undefined): AgentQuota | null {
  useEffect(() => useQuota.getState().wire(), []);
  return useQuota((s) => (agentId ? (s.agents.find((a) => a.agentId === agentId) ?? null) : null));
}

export function useAgentQuotas(): AgentQuota[] {
  useEffect(() => useQuota.getState().wire(), []);
  return useQuota((s) => s.agents);
}

/** Sessions with a resume armed, by id. */
export function useArmedResumes(): Map<string, string> {
  useEffect(() => useQuota.getState().wire(), []);
  const armed = useQuota((s) => s.armed);
  return useMemo(() => new Map(armed.map((a) => [a.sessionId, a.at])), [armed]);
}

/** The current time, refreshed every `ms` so "in 2 h 13 min" and expired limits stay true. */
export function useNow(ms = 30_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** The time a resume form suggests: the reset plus the margin from Settings. */
export function suggestedAt(finding: { kind: Parameters<typeof suggestedResume>[0]['kind']; resetAt: string | null }, now = new Date()): Date {
  return suggestedResume(finding, now, useQuota.getState().settings.marginMinutes);
}

/** `<input type="datetime-local">` value for a date, in local time. */
export function toLocalInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** The ISO time a `datetime-local` value stands for, or null. */
export function fromLocalInput(v: string): string | null {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function openSwitchAgent(sessionId: string) {
  useStore.getState().set({ quotaSwitchSessionId: sessionId });
}

export function openMarkQuota(sessionId: string) {
  useStore.getState().set({ quotaMarkSessionId: sessionId });
}
