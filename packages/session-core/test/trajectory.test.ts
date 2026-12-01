import { describe, expect, it } from 'vitest';
import { buildTrajectory, stepsAsOf, trajectoryMoments, type ReasoningStepView } from '../src/index.ts';

const step = (stepId: string, phase: string, label: string, parents: string[], status: ReasoningStepView['status'], extra: Partial<ReasoningStepView> = {}): ReasoningStepView => ({
  stepId,
  phase,
  label,
  parents,
  status,
  score: null,
  detail: null,
  startedAt: null,
  endedAt: null,
  ...extra,
});

/** A Graph of Thought run with three thoughts, as the strategy reports it. */
const got = (): ReasoningStepView[] => [
  step('s1', 'generate', 'Thought 1', [], 'done', { startedAt: 0, endedAt: 10, detail: 'a' }),
  step('s2', 'generate', 'Thought 2', [], 'done', { startedAt: 0, endedAt: 12, detail: 'b' }),
  step('s3', 'generate', 'Thought 3', [], 'done', { startedAt: 0, endedAt: 14, detail: 'c' }),
  step('s4', 'score', 'Score thought 1', ['s1'], 'done', { score: 8, startedAt: 14, endedAt: 20 }),
  step('s5', 'score', 'Score thought 2', ['s2'], 'done', { score: 3, startedAt: 14, endedAt: 21 }),
  step('s6', 'score', 'Score thought 3', ['s3'], 'done', { score: 7, startedAt: 14, endedAt: 22 }),
  step('s7', 'aggregate', 'Merge the best thoughts', ['s1', 's3'], 'done', { startedAt: 22, endedAt: 30, detail: 'ac' }),
  step('s8', 'refine', 'Refine', ['s7'], 'done', { startedAt: 30, endedAt: 40, detail: 'ac+' }),
  step('s9', 'score', 'Score the refined thought', ['s8'], 'done', { score: 9, startedAt: 40, endedAt: 45 }),
  step('s10', 'select', 'Best node', ['s8'], 'done', { score: 9, startedAt: 45, endedAt: 45, detail: 'ac+' }),
];

describe('GN-03 reasoning trajectory', () => {
  it('folds scores into the thoughts they rate and lays the graph out in columns', () => {
    const t = buildTrajectory(got(), 9, 'sent');
    expect(t.nodes.map((n) => [n.id, n.column, n.row, n.score])).toEqual([
      ['s1', 0, 0, 8],
      ['s2', 0, 1, 3],
      ['s3', 0, 2, 7],
      ['s7', 1, 0, null],
      ['s8', 2, 0, 9],
      ['s10', 3, 0, 9],
    ]);
    expect(t.columns).toBe(4);
    expect(t.rows).toBe(3);
    expect(t.edges).toContainEqual({ from: 's8', to: 's10', live: false, onPath: true });
  });

  it('marks the chosen node, the path to it and the pruned branch once the run chose', () => {
    const t = buildTrajectory(got(), 9, 'sent');
    const state = Object.fromEntries(t.nodes.map((n) => [n.id, n.state]));
    expect(state).toEqual({ s1: 'done', s2: 'pruned', s3: 'done', s7: 'done', s8: 'chosen', s10: 'done' });
    expect(t.nodes.find((n) => n.id === 's10')?.final).toBe(true);
    expect(t.line).toBe('Finished · 9 agent calls · chose Refine (9/10)');
    expect(t.edges.find((e) => e.from === 's2')).toBeUndefined();
  });

  it('says where a live run is: the call, what it is doing and on which thoughts', () => {
    const live = [
      step('s1', 'generate', 'Thought 1', [], 'done', { startedAt: 0, endedAt: 10 }),
      step('s2', 'generate', 'Thought 2', [], 'running', { startedAt: 0 }),
      step('s3', 'generate', 'Thought 3', [], 'running', { startedAt: 0 }),
    ];
    const t = buildTrajectory(live, 9, null);
    expect(t.line).toBe('Call 3 of 9 · Generating: Thought 2, Thought 3');
    expect(t.active.map((n) => n.id)).toEqual(['s2', 's3']);

    // A rating in progress shows on its thought as evaluating, timed from the rating's start.
    const rating = buildTrajectory([...live.slice(0, 1), step('s4', 'score', 'Score thought 1', ['s1'], 'running', { startedAt: 11 })], 9, null);
    expect(rating.nodes).toHaveLength(1);
    expect(rating.nodes[0]).toMatchObject({ state: 'running', evaluating: true, activeSince: 11 });
    expect(rating.line).toBe('Call 2 of 9 · Evaluating: Thought 1');

    const mixed = buildTrajectory([step('a', 'generate', 'Thought 1', [], 'running'), step('b', 'refine', 'Refine', [], 'running')], 5, null);
    expect(mixed.line).toBe('Call 2 of 5 · Thought 1 (generating), Refine (refining)');
    expect(buildTrajectory([], 5, null).line).toBe('Starting');
    expect(buildTrajectory(live.slice(0, 1), 5, null).line).toBe('Call 1 of 5 · between steps');
  });

  it('prunes the thoughts a merge left out while the run is still going', () => {
    const t = buildTrajectory(got().slice(0, 7).map((s) => (s.stepId === 's7' ? { ...s, status: 'running' as const, endedAt: null } : s)), 9, null);
    const state = Object.fromEntries(t.nodes.map((n) => [n.id, n.state]));
    expect(state).toMatchObject({ s1: 'done', s2: 'pruned', s3: 'done', s7: 'running' });
    expect(t.edges.filter((e) => e.live).map((e) => e.from)).toEqual(['s1', 's3']);
    expect(t.line).toBe('Call 7 of 9 · Merging: Merge the best thoughts');
  });

  it('picks the winning path of CoT Self-Consistency by its approach', () => {
    const steps = [
      step('s1', 'sample', 'Reasoning path 1', [], 'done', { detail: 'x' }),
      step('s2', 'sample', 'Reasoning path 2', [], 'done', { detail: 'y' }),
      step('s3', 'select', 'Most consistent path', ['s1', 's2'], 'done', { detail: 'y', score: 6 }),
    ];
    const t = buildTrajectory(steps, 2, 'sent');
    expect(t.nodes.map((n) => n.state)).toEqual(['pruned', 'chosen', 'done']);
    expect(t.line).toBe('Finished · 2 agent calls · chose Reasoning path 2');
  });

  it('shows failed steps, and steps a cancel cut off as stopped', () => {
    const steps = [step('s1', 'generate', 'Thought 1', [], 'failed'), step('s2', 'generate', 'Thought 2', [], 'running')];
    const t = buildTrajectory(steps, 5, 'cancelled');
    expect(t.nodes.map((n) => n.state)).toEqual(['failed', 'stopped']);
    expect(t.line).toBe('Cancelled after 2 of 5 agent calls');
    expect(buildTrajectory(steps, 5, 'failed').line).toBe('Failed after 2 of 5 agent calls');
  });

  it('replays: the moments of a run and the steps as they stood at each', () => {
    const steps = got();
    const moments = trajectoryMoments(steps);
    expect(moments).toEqual([0, 10, 12, 14, 20, 21, 22, 30, 40, 45]);
    const early = stepsAsOf(steps, 12);
    expect(early.map((s) => [s.stepId, s.status])).toEqual([
      ['s1', 'done'],
      ['s2', 'done'],
      ['s3', 'running'],
    ]);
    expect(buildTrajectory(early, 9, null).line).toBe('Call 3 of 9 · Generating: Thought 3');
    // A step that ended later shows no result yet.
    expect(stepsAsOf(steps, 41).find((s) => s.stepId === 's9')).toMatchObject({ status: 'running', score: null });
    // At the last moment everything is as recorded.
    expect(stepsAsOf(steps, 45)).toEqual(steps);
  });
});
