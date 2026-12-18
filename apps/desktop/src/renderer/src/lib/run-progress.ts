import type { WorkflowRunView } from '@ade/contracts';
import { liveDuration } from './format.ts';
import { columns } from './workflow-layout.ts';

/**
 * WF-19: where a workflow run is now. Pure: derived from the run view the host already sends on every change
 * (`workflow.run`), so the canvas, the progress strip and the compact lines elsewhere need no extra events.
 */

type RunNode = WorkflowRunView['nodes'][number];
type NodeStatus = RunNode['status'];

/** Steps the engine resolves inline (they pass straight through), so they are not counted as steps of the run. */
const CONTROL = new Set(['loop', 'branch']);

export const isLiveRun = (s: WorkflowRunView['status']) => s === 'running' || s === 'waiting-gate' || s === 'paused';

/** The word for a step's state. A step a finished run never reached says so; gates say Approved or Rejected. */
export function stepWord(status: NodeStatus, type: string, runStatus: WorkflowRunView['status']): string {
  switch (status) {
    case 'pending':
      return isLiveRun(runStatus) ? 'Not started' : 'Not reached';
    case 'running':
      return 'Running';
    case 'passed':
      return type === 'gate' ? 'Approved' : 'Done';
    case 'failed':
      return type === 'gate' ? 'Rejected' : 'Failed';
    case 'waiting':
      return 'Waiting for you';
    case 'skipped':
      return 'Skipped';
    case 'stopped':
      return 'Stopped';
  }
}

export interface RunStep {
  id: string;
  title: string;
  type: string;
  status: NodeStatus;
  word: string;
  attempts: number;
  startedAt: number | null;
  endedAt: number | null;
  /** Running or waiting at a gate right now. */
  active: boolean;
  /** 1-based place among the counted steps, or null for loop and branch steps. */
  index: number | null;
}

export interface RunProgress {
  /** Every step in reading order (by column, then as written). */
  steps: RunStep[];
  /** Steps that count (loop and branch steps pass straight through). */
  total: number;
  done: number;
  /** The step the run is at: the first running step, else the first waiting one, else where it stopped. */
  current: RunStep | null;
  /** Other steps running or waiting at the same time (parallel branches). */
  alsoActive: RunStep[];
  /** "Step 3 of 7: Review · Attempt 2"; what a screen reader hears. Time is shown beside it, not in it. */
  line: string;
  /** When the current step started, for its live clock. */
  since: number | null;
  /** Edges (by index) flowing into an active step now. */
  liveEdges: Set<number>;
  /** Edges a result has travelled along. */
  travelled: Set<number>;
}

const taken = (when: 'pass' | 'fail' | null, from: RunNode) => (from.status === 'passed' || from.status === 'failed') && (when ? (when === 'pass') === (from.status === 'passed') : from.status === 'passed');

export function runProgress(run: WorkflowRunView): RunProgress {
  const depth = columns(run.nodes, run.edges);
  const order = run.nodes.map((n, i) => ({ n, i })).sort((a, b) => (depth.get(a.n.id) ?? 0) - (depth.get(b.n.id) ?? 0) || a.i - b.i);
  const live = isLiveRun(run.status);
  const activeIds = new Set(live ? (run.active?.length ? run.active : run.current ? [run.current] : []) : []);
  let index = 0;
  const steps: RunStep[] = order.map(({ n }) => ({
    id: n.id,
    title: n.title,
    type: n.type,
    status: n.status,
    word: stepWord(n.status, n.type, run.status),
    attempts: n.attempts,
    startedAt: n.startedAt,
    endedAt: n.endedAt,
    active: activeIds.has(n.id) && (n.status === 'running' || n.status === 'waiting'),
    index: CONTROL.has(n.type) ? null : ++index,
  }));
  const counted = steps.filter((s) => s.index !== null);
  const active = steps.filter((s) => s.active);
  const running = active.filter((s) => s.status === 'running');
  const lastEnded = [...steps].filter((s) => s.endedAt !== null && s.index !== null).sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
  const failedAt = lastEnded.find((s) => s.status === 'failed') ?? null;
  const current = running[0] ?? active[0] ?? (run.status === 'failed' ? failedAt : null) ?? (run.status === 'paused' || run.status === 'cancelled' ? (steps.find((s) => s.id === run.current) ?? lastEnded[0] ?? null) : null);
  const alsoActive = active.filter((s) => s !== current);
  const done = counted.filter((s) => s.status === 'passed').length;
  const total = counted.length;

  const at = (s: RunStep) => `step ${s.index ?? '–'} of ${total}: ${s.title}`;
  let line: string;
  if (run.status === 'succeeded') {
    const skipped = counted.filter((s) => s.status === 'skipped').length;
    line = `Finished · ${done} of ${total} steps done${skipped ? ` · ${skipped} skipped` : ''}`;
  } else if (run.status === 'failed') line = current ? `Failed at ${at(current)}` : 'Failed';
  else if (run.status === 'cancelled') line = current ? `Cancelled at ${at(current)}` : 'Cancelled';
  else if (run.status === 'paused') line = current ? `Paused at ${at(current)}` : 'Paused';
  else if (current) {
    const parts = [`Step ${current.index ?? '–'} of ${total}: ${current.title}`];
    if (current.status === 'waiting') parts.push('Waiting for you');
    if (current.attempts > 1) parts.push(`Attempt ${current.attempts}`);
    if (alsoActive.length) parts.push(`${alsoActive.length} more ${alsoActive.length === 1 ? 'step' : 'steps'} at the same time`);
    line = parts.join(' · ');
  } else line = 'Starting';

  const byId = new Map(run.nodes.map((n) => [n.id, n]));
  const liveEdges = new Set<number>();
  const travelled = new Set<number>();
  run.edges.forEach((e, i) => {
    const from = byId.get(e.from);
    const to = byId.get(e.to);
    if (!from || !to) return;
    if (taken(e.when, from) && to.status !== 'pending' && to.status !== 'skipped') travelled.add(i);
    if (activeIds.has(e.to) && taken(e.when, from)) liveEdges.add(i);
  });
  // Sent round a cycle: the steps before it start over, so the way back is what flowed into the step.
  for (const id of activeIds) {
    if (run.edges.some((e, i) => e.to === id && liveEdges.has(i))) continue;
    if ((byId.get(id)?.attempts ?? 0) > 1) run.edges.forEach((e, i) => e.cycle && e.to === id && liveEdges.add(i));
  }
  return { steps, total, done, current, alsoActive, line, since: current && live ? current.startedAt : null, liveEdges, travelled };
}

/** One line for a run shown elsewhere (the runs list, Observe, the top bar, the peek), with the live clock. */
export function runLine(run: WorkflowRunView, now = Date.now()): string {
  const p = runProgress(run);
  return p.since !== null ? `${p.line} · ${liveDuration(now - p.since)}` : p.line;
}
