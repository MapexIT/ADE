import type { WorkflowRunView } from '@ade/contracts';
import { strategyFor } from '@ade/reasoning';
import { buildTeams, buildTrajectory, type SessionView, type Team } from '@ade/session-core';
import { useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import { host } from './bridge.ts';
import { runLine } from './run-progress.ts';
import { useStore } from './store.ts';

interface RunsStore {
  runs: Record<string, WorkflowRunView>;
  workspaceId: string | null;
  load(workspaceId: string, again?: boolean): Promise<void>;
}

/** Workflow runs of the open workspace, kept live, so their sessions can be shown as one team. */
export const useRuns = create<RunsStore>((set, get) => ({
  runs: {},
  workspaceId: null,
  async load(workspaceId, again = false) {
    if (!again && get().workspaceId === workspaceId) return;
    if (get().workspaceId !== workspaceId) set({ workspaceId, runs: {} });
    const list = await host.call('workflows.runs', { workspaceId }).catch(() => null);
    if (list && get().workspaceId === workspaceId) set({ runs: Object.fromEntries(list.map((r) => [r.id, r])) });
  },
}));

let following = false;
function followRuns() {
  if (following) return;
  following = true;
  // A host that started again may have ended runs without a word: what is shown is read once more.
  host.onConnection((up) => {
    const { workspaceId, load } = useRuns.getState();
    if (up && workspaceId) void load(workspaceId, true);
  });
  host.on('workflow.run', (r) => {
    if (r.workspaceId === useRuns.getState().workspaceId) useRuns.setState((s) => ({ runs: { ...s.runs, [r.id]: r } }));
  });
}

/** The open workspace's workflow runs, kept live (CO-15 bulk progress reads each run's step from here). */
export function useWorkflowRuns(): Record<string, WorkflowRunView> {
  const workspaceId = useStore((s) => s.workspaceId);
  const runs = useRuns((r) => r.runs);
  useEffect(() => {
    followRuns();
    if (workspaceId) void useRuns.getState().load(workspaceId);
  }, [workspaceId]);
  return runs;
}

/** Re-renders on an interval so intensities fade between events. */
export function useTick(ms: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

const methodLabel = (m: string) => {
  try {
    return strategyFor(m as Parameters<typeof strategyFor>[0]).label;
  } catch {
    return m;
  }
};

/** WA-08: the live teams of the open workspace, refreshed every `ms`. */
export function useTeams(ms = 1000): Team[] {
  const now = useTick(ms);
  const workspaceId = useStore((s) => s.workspaceId);
  const sessions = useStore((s) => s.sessions);
  const activity = useStore((s) => s.activity);
  const views = useStore((s) => s.views);
  const runs = useRuns((r) => r.runs);
  useEffect(() => {
    followRuns();
    if (workspaceId) void useRuns.getState().load(workspaceId);
  }, [workspaceId]);
  return useMemo(
    () => buildTeams({ sessions: Object.values(sessions).filter((s) => s.workspaceId === workspaceId), activity, views, runs: Object.values(runs), now, methodLabel }),
    [sessions, activity, views, runs, now, workspaceId],
  );
}

/** GN-03: where a session's reasoning run is now ("Call 3 of 9 · Evaluating: Thought 1"), or null when none runs. */
export function reasoningLine(view: SessionView | undefined): string | null {
  if (!view?.reasoningRunId) return null;
  const item = view.items.find((i) => i.kind === 'reasoning' && i.runId === view.reasoningRunId);
  return item?.kind === 'reasoning' ? buildTrajectory(item.steps, item.plannedCalls, item.outcome).line : null;
}

/** GN-03 / WF-19: one line saying where a workflow or reasoning team is now; null for other teams. */
export function teamProgress(team: Team, runs: Record<string, WorkflowRunView>, views: Record<string, SessionView | undefined>, now: number): string | null {
  if (team.kind === 'workflow') {
    const run = runs[team.id.slice('workflow:'.length)];
    return run ? runLine(run, now) : null;
  }
  if (team.kind === 'reasoning') {
    const runId = team.id.slice('reasoning:'.length);
    for (const v of Object.values(views)) if (v?.reasoningRunId === runId) return reasoningLine(v);
  }
  return null;
}

/** WF-19: the live workflow run a session is a step of, if any. */
export function runOfSession(runs: Record<string, WorkflowRunView>, sessionId: string): WorkflowRunView | null {
  return Object.values(runs).find((r) => (r.status === 'running' || r.status === 'waiting-gate' || r.status === 'paused') && r.nodes.some((n) => n.sessionId === sessionId)) ?? null;
}
