import type { ReasoningStepView } from './projection.ts';

/**
 * GN-03: the live shape of a reasoning run ("where is it now"). Pure: derived from the `reasoning.step` events the
 * timeline already holds, so the animation, the progress line and the replay need no extra events.
 *
 * Score steps are folded into the thought they rate (the thought shows "Evaluating" while the rating runs, then its
 * score), so the graph shows thoughts, merges, refinements and the final choice. Once the run has chosen, every
 * finished thought that did not lead to the choice reads "Pruned".
 */

export type TrajectoryState = 'running' | 'done' | 'failed' | 'pruned' | 'chosen' | 'stopped';
export type TrajectoryOutcome = 'sent' | 'cancelled' | 'failed' | null;

export interface TrajectoryNode {
  id: string;
  phase: string;
  label: string;
  /** Parent nodes, with score steps resolved to the thought they rate. */
  parents: string[];
  column: number;
  row: number;
  state: TrajectoryState;
  /** A rating of this thought is running now. */
  evaluating: boolean;
  /** Its own score, or the score its rating step gave it. */
  score: number | null;
  /** When the work now showing on it started: the rating while it is evaluated, else the step itself. */
  activeSince: number | null;
  startedAt: number | null;
  endedAt: number | null;
  /** On the path to the chosen approach (after the run chose). */
  onPath: boolean;
  /** The final choice step (Select, "Best node"). */
  final: boolean;
  detail: string | null;
}

export interface TrajectoryEdge {
  from: string;
  to: string;
  /** The target is working now: the edge flows. */
  live: boolean;
  onPath: boolean;
}

export interface Trajectory {
  nodes: TrajectoryNode[];
  edges: TrajectoryEdge[];
  columns: number;
  rows: number;
  /** Agent calls started so far (select and resample are not calls). */
  started: number;
  planned: number;
  active: TrajectoryNode[];
  /** "Call 3 of 9 · Evaluating: Thought 1, Thought 2"; the one line a screen reader hears. */
  line: string;
}

/** Steps that do not call an agent. */
const NOT_CALLS = new Set(['select', 'resample']);

const NOW_WORD: Record<string, string> = {
  sample: 'Sampling',
  generate: 'Generating',
  score: 'Evaluating',
  aggregate: 'Merging',
  refine: 'Refining',
  mutate: 'Improving',
  resample: 'Resampling',
  select: 'Choosing',
};

const isScore = (s: ReasoningStepView, byId: Map<string, ReasoningStepView>) =>
  s.phase === 'score' && s.parents.length === 1 && byId.has(s.parents[0]!) && byId.get(s.parents[0]!)!.phase !== 'score';

/** Builds the graph and the progress line from the steps reported so far. */
export function buildTrajectory(steps: readonly ReasoningStepView[], plannedCalls: number, outcome: TrajectoryOutcome): Trajectory {
  const byId = new Map(steps.map((s) => [s.stepId, s]));
  // Score steps fold into the thought they rate; the latest rating wins.
  const ratings = new Map<string, ReasoningStepView>();
  for (const s of steps) if (isScore(s, byId)) ratings.set(s.parents[0]!, s);
  const shown = steps.filter((s) => !isScore(s, byId));
  const resolve = (id: string) => {
    const p = byId.get(id);
    return p && isScore(p, byId) ? p.parents[0]! : id;
  };
  const shownIds = new Set(shown.map((s) => s.stepId));
  const parentsOf = new Map(shown.map((s) => [s.stepId, [...new Set(s.parents.map(resolve).filter((p) => shownIds.has(p) && p !== s.stepId))]]));

  // Columns: one after the furthest parent; rows in the order steps appeared.
  const column = new Map<string, number>();
  const depth = (id: string, seen: Set<string>): number => {
    const known = column.get(id);
    if (known !== undefined) return known;
    if (seen.has(id)) return 0;
    seen.add(id);
    const ps = parentsOf.get(id) ?? [];
    const d = ps.length ? 1 + Math.max(...ps.map((p) => depth(p, seen))) : 0;
    column.set(id, d);
    return d;
  };
  for (const s of shown) depth(s.stepId, new Set());
  const rowsIn = new Map<number, number>();
  const row = new Map<string, number>();
  for (const s of shown) {
    const c = column.get(s.stepId)!;
    row.set(s.stepId, rowsIn.get(c) ?? 0);
    rowsIn.set(c, (rowsIn.get(c) ?? 0) + 1);
  }

  const children = new Map<string, string[]>();
  for (const [id, ps] of parentsOf) for (const p of ps) children.set(p, [...(children.get(p) ?? []), id]);

  // The final choice and the path that led to it.
  const finalStep = [...shown].reverse().find((s) => s.phase === 'select' && s.status === 'done') ?? null;
  const path = new Set<string>();
  if (finalStep) {
    const stack = [finalStep.stepId];
    while (stack.length) {
      const id = stack.pop()!;
      if (path.has(id)) continue;
      path.add(id);
      stack.push(...(parentsOf.get(id) ?? []));
    }
  }
  const finalParents = finalStep ? (parentsOf.get(finalStep.stepId) ?? []) : [];
  // The winner: the one parent of the choice, or the parent whose approach the choice repeats (CoT-SC picks one of all).
  const winner = finalStep ? (finalParents.length === 1 ? finalParents[0]! : (finalParents.find((p) => byId.get(p)?.detail && byId.get(p)!.detail === finalStep.detail) ?? null)) : null;
  const chosenPath = new Set<string>();
  if (winner) {
    const stack = [winner];
    while (stack.length) {
      const id = stack.pop()!;
      if (chosenPath.has(id)) continue;
      chosenPath.add(id);
      stack.push(...(parentsOf.get(id) ?? []));
    }
    chosenPath.add(finalStep!.stepId);
  }
  // Live pruning: thoughts in the same column as a merge's inputs that the merge left out, and that nothing builds on.
  const prunedLive = new Set<string>();
  for (const s of shown) {
    if (s.phase !== 'aggregate') continue;
    const ins = parentsOf.get(s.stepId) ?? [];
    const cols = new Set(ins.map((p) => column.get(p)));
    if (cols.size !== 1) continue;
    const col = [...cols][0];
    for (const o of shown) {
      if (o.status === 'done' && column.get(o.stepId) === col && !ins.includes(o.stepId) && !(children.get(o.stepId)?.length) && o.phase !== 'select') prunedLive.add(o.stepId);
    }
  }
  const onPath = (id: string) => (winner ? chosenPath.has(id) : path.has(id));
  const finished = outcome !== null;

  const nodes: TrajectoryNode[] = shown.map((s) => {
    const rating = ratings.get(s.stepId);
    const evaluating = !finished && rating?.status === 'running';
    let state: TrajectoryState;
    if (s.status === 'failed') state = 'failed';
    else if (s.status === 'running' || evaluating) state = finished ? 'stopped' : 'running';
    else if (winner === s.stepId) state = 'chosen';
    else if (finalStep && s.phase !== 'select' && !onPath(s.stepId)) state = 'pruned';
    else if (!finalStep && prunedLive.has(s.stepId)) state = 'pruned';
    else state = 'done';
    return {
      id: s.stepId,
      phase: s.phase,
      label: s.label,
      parents: parentsOf.get(s.stepId) ?? [],
      column: column.get(s.stepId)!,
      row: row.get(s.stepId)!,
      state,
      evaluating,
      score: s.score ?? (rating?.status === 'done' ? rating.score : null),
      activeSince: evaluating ? (rating?.startedAt ?? null) : s.startedAt,
      startedAt: s.startedAt,
      endedAt: rating?.endedAt ?? s.endedAt,
      onPath: finalStep ? onPath(s.stepId) : false,
      final: s === finalStep,
      detail: s.detail,
    };
  });
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const edges: TrajectoryEdge[] = nodes.flatMap((n) =>
    n.parents.map((p) => ({ from: p, to: n.id, live: n.state === 'running', onPath: n.onPath && !!nodeById.get(p)?.onPath })),
  );
  const started = steps.filter((s) => !NOT_CALLS.has(s.phase)).length;
  const active = nodes.filter((n) => n.state === 'running');
  return {
    nodes,
    edges,
    columns: nodes.length ? Math.max(...nodes.map((n) => n.column)) + 1 : 0,
    rows: nodes.length ? Math.max(...rowsIn.values()) : 0,
    started,
    planned: plannedCalls,
    active,
    line: progressLine({ nodes, active, started, planned: plannedCalls, outcome, winner: winner ? nodeById.get(winner)! : null }),
  };
}

function list(labels: string[]): string {
  if (labels.length <= 3) return labels.join(', ');
  return `${labels.slice(0, 3).join(', ')} and ${labels.length - 3} more`;
}

function progressLine({ nodes, active, started, planned, outcome, winner }: { nodes: TrajectoryNode[]; active: TrajectoryNode[]; started: number; planned: number; outcome: TrajectoryOutcome; winner: TrajectoryNode | null }): string {
  const of = `${started} of ${Math.max(planned, started)}`;
  if (outcome === 'sent') {
    const score = winner?.score !== null && winner?.score !== undefined ? ` (${winner.score}/10)` : '';
    return winner ? `Finished · ${started} agent call${started === 1 ? '' : 's'} · chose ${winner.label}${score}` : `Finished · ${started} agent call${started === 1 ? '' : 's'}`;
  }
  if (outcome === 'cancelled') return `Cancelled after ${of} agent calls`;
  if (outcome === 'failed') return `Failed after ${of} agent calls`;
  if (!nodes.length) return 'Starting';
  if (!active.length) return started >= planned ? `Call ${of} · choosing the approach` : `Call ${of} · between steps`;
  const phaseOf = (n: TrajectoryNode) => (n.evaluating ? 'score' : n.phase);
  const phases = new Set(active.map(phaseOf));
  if (phases.size === 1) {
    const word = NOW_WORD[[...phases][0]!] ?? 'Working on';
    return `Call ${of} · ${word}: ${list(active.map((n) => n.label))}`;
  }
  return `Call ${of} · ${list(active.map((n) => `${n.label} (${(NOW_WORD[phaseOf(n)] ?? 'working').toLowerCase()})`))}`;
}

/** The moments something changed in a run (a step started or ended), oldest first, for replay and stepping. */
export function trajectoryMoments(steps: readonly ReasoningStepView[]): number[] {
  const times = new Set<number>();
  for (const s of steps) {
    if (s.startedAt !== null) times.add(s.startedAt);
    if (s.endedAt !== null) times.add(s.endedAt);
  }
  return [...times].sort((a, b) => a - b);
}

/**
 * The steps as they stood at time `t`: steps not started yet are left out, and steps that ended later are still
 * running (without their score or result). Steps without timing (older runs) always show as recorded.
 */
export function stepsAsOf(steps: readonly ReasoningStepView[], t: number): ReasoningStepView[] {
  const out: ReasoningStepView[] = [];
  for (const s of steps) {
    if (s.startedAt !== null && s.startedAt > t) continue;
    if (s.endedAt !== null && s.endedAt > t) out.push({ ...s, status: 'running', score: null, detail: null, endedAt: null });
    else out.push(s);
  }
  return out;
}
