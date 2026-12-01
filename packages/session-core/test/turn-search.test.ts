import type { BaselineProblem, TurnPoint, TurnProbe } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import {
  changePoints,
  couldNotRunLine,
  durationWords,
  estimateLine,
  estimateTurnSearch,
  foldTurnSearch,
  keptProblems,
  nextTurnProbe,
  presence,
  runningLine,
  turnPoints,
  turnResultLines,
  turnTargets,
  turnTellAgentPrompt,
  type TurnRow,
} from '../src/turn-search.ts';

const prob = (fingerprint: string, path = 'src/a.ts', line = 1): BaselineProblem => ({ fingerprint, text: `${fingerprint} message`, path, line });

/** n points: base plus turn ends 0..n-2, every tree different. */
function linear(n: number): TurnPoint[] {
  const turns: TurnRow[] = Array.from({ length: n - 1 }, (_, i) => ({ index: i, startCheckpoint: null, endCheckpoint: `e${i}` }));
  return turnPoints(turns, 'base', (c) => `tree-${c}`);
}

const ran = (pointIndex: number, problems: BaselineProblem[], exitCode = problems.length ? 1 : 0, extra: Partial<TurnProbe> = {}): TurnProbe => ({
  pointIndex,
  commit: `c${pointIndex}`,
  status: 'ran',
  reason: null,
  exitCode,
  problems,
  cut: false,
  durationMs: 1000,
  runs: 1,
  steady: true,
  flaky: [],
  ...extra,
});

const couldNot = (pointIndex: number): TurnProbe => ({ ...ran(pointIndex, []), status: 'could-not-run', reason: 'setup failed (exit 1)', exitCode: null });

/**
 * Runs the search against an oracle: `failsAt(target, point)` says whether a target shows at a point. Returns the
 * probes made, in order, and the final placements.
 */
function simulate(n: number, all: BaselineProblem[], showsAt: (p: BaselineProblem, i: number) => boolean | 'cannot') {
  const points = linear(n);
  const probes = new Map<number, TurnProbe>();
  const order: number[] = [];
  const probe = (i: number) => {
    order.push(i);
    if (all.some((p) => showsAt(p, i) === 'cannot')) probes.set(i, couldNot(i));
    else probes.set(i, ran(i, all.filter((p) => showsAt(p, i) === true)));
  };
  probe(n - 1);
  const { targets } = turnTargets(probes.get(n - 1)!);
  for (let guard = 0; guard < 100; guard++) {
    const next = nextTurnProbe(n, probes, targets);
    if (next === null) break;
    probe(next);
  }
  return { points, probes, order, placements: foldTurnSearch(points, probes, targets), targets };
}

describe('RV-21 points', () => {
  it('merges identical trees and names the user edit between turns', () => {
    const trees: Record<string, string> = { base: 'T0', s0: 'T0', e0: 'T1', s1: 'T1', e1: 'T1', s2: 'T2', e2: 'T3' };
    const turns: TurnRow[] = [
      { index: 0, startCheckpoint: 's0', endCheckpoint: 'e0' },
      // Turn 2 changed nothing: skipped.
      { index: 1, startCheckpoint: 's1', endCheckpoint: 'e1' },
      // The user edited between turn 2 and turn 3.
      { index: 2, startCheckpoint: 's2', endCheckpoint: 'e2' },
      // Still running: no end checkpoint, not a point.
      { index: 3, startCheckpoint: 's3', endCheckpoint: null },
    ];
    const points = turnPoints(turns, 'base', (c) => trees[c] ?? null);
    expect(points.map((p) => [p.index, p.kind, p.turnIndex, p.commit, p.label])).toEqual([
      [0, 'base', null, 'base', 'Before the session'],
      [1, 'turn-end', 0, 'e0', 'After turn 1'],
      [2, 'user-edit', 2, 's2', 'Your edit before turn 3'],
      [3, 'turn-end', 2, 'e2', 'After turn 3'],
    ]);
  });

  it('skips a checkpoint Git no longer has', () => {
    const points = turnPoints([{ index: 0, startCheckpoint: null, endCheckpoint: 'gone' }], 'base', (c) => (c === 'base' ? 'T0' : null));
    expect(points).toHaveLength(1);
  });
});

describe('RV-21 search', () => {
  it('halves and shares runs: three failures from one turn are placed in at most ceil(log2 n) + 2 runs', () => {
    const n = 16;
    const all = [prob('a'), prob('b'), prob('c')];
    const r = simulate(n, all, (_p, i) => i >= 11);
    expect(r.order.length).toBeLessThanOrEqual(Math.ceil(Math.log2(n)) + 2);
    expect(r.placements.map((p) => [p.kind, p.pointIndex, p.turnIndex])).toEqual([
      ['turn', 11, 10],
      ['turn', 11, 10],
      ['turn', 11, 10],
    ]);
    expect(turnResultLines(r.points, r.probes, r.placements, 15).map((l) => l.text)).toEqual(['Began in turn 11 of 15 (3 failures)']);
  });

  it('places failures from different turns in one search', () => {
    const at = { a: 3, b: 8, c: 13 } as Record<string, number>;
    const r = simulate(16, [prob('a'), prob('b'), prob('c')], (p, i) => i >= at[p.fingerprint]!);
    expect(r.placements.map((p) => p.pointIndex)).toEqual([3, 8, 13]);
    // Every point run once at most.
    expect(new Set(r.order).size).toBe(r.order.length);
  });

  it('places at the first turn and at the last', () => {
    expect(simulate(8, [prob('a')], (_p, i) => i >= 1).placements[0]).toMatchObject({ kind: 'turn', pointIndex: 1, turnIndex: 0 });
    expect(simulate(8, [prob('a')], (_p, i) => i >= 7).placements[0]).toMatchObject({ kind: 'turn', pointIndex: 7, turnIndex: 6 });
  });

  it('says Failed before the session when the base shows it already', () => {
    const r = simulate(8, [prob('a'), prob('b')], (p, i) => p.fingerprint === 'a' || i >= 5);
    expect(r.placements.map((p) => p.kind)).toEqual(['before-session', 'turn']);
    expect(turnResultLines(r.points, r.probes, r.placements, 7).map((l) => l.text)).toEqual(['Began in turn 5 of 7', 'Failed before the session']);
  });

  it('finds Came and went from runs that do not change once, and names no culprit', () => {
    const points = linear(10);
    const probes = new Map<number, TurnProbe>([
      [9, ran(9, [prob('a')])],
      [4, ran(4, [])],
      [2, ran(2, [prob('a')])],
      [6, ran(6, [prob('a')])],
    ]);
    const [p] = foldTurnSearch(points, probes, [prob('a')]);
    expect(p).toMatchObject({ kind: 'came-and-went', pointIndex: null, turnIndex: null });
    expect(changePoints(probes, prob('a'))).toEqual([2, 4, 6]);
    expect(turnResultLines(points, probes, [p!], 9)[0]!.text).toBe('Came and went: fails after turn 2, passes after turn 4, fails after turn 6');
    // Nothing more is run for it.
    expect(nextTurnProbe(10, probes, [prob('a')])).toBeNull();
  });

  it('widens the answer to a range when points could not run', () => {
    const r = simulate(8, [prob('a')], (_p, i) => (i === 3 ? 'cannot' : i >= 4));
    expect(r.placements[0]).toMatchObject({ kind: 'unplaced', changes: [3] });
    const r2 = simulate(8, [prob('a')], (_p, i) => (i === 3 || i === 4 ? 'cannot' : i >= 5));
    expect(r2.placements[0]).toMatchObject({ kind: 'unplaced', changes: [3, 4] });
    expect(turnResultLines(r2.points, r2.probes, r2.placements, 7)[0]!.text).toBe('Could not be placed: turns 3 to 4 could not run');
  });

  it('follows the exit code when the output has no recognised problems', () => {
    const points = linear(4);
    const probes = new Map<number, TurnProbe>([[3, ran(3, [], 1)]]);
    const { targets } = turnTargets(probes.get(3)!);
    expect(targets).toEqual([null]);
    expect(nextTurnProbe(4, probes, targets)).toBe(1);
    probes.set(1, ran(1, [], 0));
    expect(nextTurnProbe(4, probes, targets)).toBe(2);
    probes.set(2, ran(2, [], 2));
    const placements = foldTurnSearch(points, probes, targets);
    expect(placements[0]).toMatchObject({ kind: 'turn', pointIndex: 2, target: null });
  });

  it('follows at most 20 failures and counts the rest', () => {
    const many = Array.from({ length: 34 }, (_, i) => prob(`f${i}`));
    const { targets, notFollowed } = turnTargets({ problems: [...many, prob('f0')], exitCode: 1 });
    expect(targets).toHaveLength(20);
    expect(notFollowed).toBe(14);
  });

  it('keeps followed failures in a cut list and treats a missing one as unknown', () => {
    const many = Array.from({ length: 60 }, (_, i) => prob(`x${i}`));
    const kept = keptProblems([...many, prob('t')], [prob('t')]);
    expect(kept.cut).toBe(true);
    expect(kept.problems[0]!.fingerprint).toBe('t');
    expect(kept.problems).toHaveLength(50);
    expect(presence(ran(1, kept.problems.slice(1), 1, { cut: true }), prob('t'))).toBe('unknown');
    expect(presence(ran(1, [], 0, { cut: true }), prob('t'))).toBe('absent');
  });

  it('marks a failure Not steady when two runs at a point disagree about it', () => {
    const points = linear(4);
    const probes = new Map<number, TurnProbe>([
      [3, ran(3, [prob('a')])],
      [1, ran(1, [], 0, { runs: 2, steady: false, flaky: ['a'] })],
    ]);
    const [p] = foldTurnSearch(points, probes, [prob('a')]);
    expect(p).toMatchObject({ kind: 'not-steady', changes: [1] });
    expect(turnResultLines(points, probes, [p!], 3)[0]!.text).toBe('Not steady: two runs after turn 1 disagree');
  });

  it('names the user edit as the culprit', () => {
    const turns: TurnRow[] = [
      { index: 0, startCheckpoint: 's0', endCheckpoint: 'e0' },
      { index: 1, startCheckpoint: 's1', endCheckpoint: 'e1' },
    ];
    const points = turnPoints(turns, 'base', (c) => ({ base: 'T0', s0: 'T0', e0: 'T1', s1: 'T2', e1: 'T3' })[c] ?? null);
    const probes = new Map<number, TurnProbe>([
      [3, ran(3, [prob('a')])],
      [1, ran(1, [])],
      [2, ran(2, [prob('a')])],
    ]);
    const placements = foldTurnSearch(points, probes, [prob('a')]);
    expect(placements[0]).toMatchObject({ kind: 'user-edit', pointIndex: 2, turnIndex: 1 });
    expect(turnResultLines(points, probes, placements, 2)[0]!.text).toBe('Began in your edit before turn 2');
  });
});

describe('RV-21 words', () => {
  it('estimates from the points and the last run', () => {
    expect(estimateTurnSearch(8, false)).toBe(4);
    expect(estimateTurnSearch(8, true)).toBe(3);
    expect(estimateTurnSearch(1, false)).toBe(0);
    expect(estimateLine({ expectedRuns: 4, expectedMs: 4 * 80_000, lastMs: 80_000, command: 'pnpm test' })).toBe(
      'About 4 runs of pnpm test, about 5 min (the last run took 1 min 20 s). The session is not touched.',
    );
    expect(estimateLine({ expectedRuns: 2, expectedMs: null, lastMs: null, command: 'node check.js' })).toBe('About 2 runs of node check.js. The session is not touched.');
    expect(durationWords(400)).toBe('1 s');
    expect(durationWords(7_500_000, true)).toBe('2 h 5 min');
  });

  it('says where a run could not start', () => {
    expect(couldNotRunLine({ kind: 'turn-end', turnIndex: 2 }, 'setup failed (exit 1)')).toBe('Could not run at turn 3: setup failed (exit 1)');
    expect(couldNotRunLine({ kind: 'base', turnIndex: null }, null)).toBe('Could not run at the base');
    expect(couldNotRunLine({ kind: 'user-edit', turnIndex: 4 }, 'x')).toBe('Could not run at your edit before turn 5: x');
  });

  it('says what is running', () => {
    const points = linear(8);
    expect(runningLine({ runsDone: 1, expectedRuns: 4, runningPoint: 6, points })).toBe('Finding the turn: run 2 of about 4, after turn 6');
    expect(runningLine({ runsDone: 5, expectedRuns: 4, runningPoint: 0, points })).toBe('Finding the turn: run 6 of about 6, before the session');
  });

  it('drafts the message for the agent', () => {
    const text = turnTellAgentPrompt({
      name: 'test',
      command: 'pnpm test',
      targets: [prob('TS2304', 'src/a.ts', 12), null],
      point: { kind: 'turn-end', turnIndex: 6 },
      previous: { kind: 'turn-end', turnIndex: 5 },
      prompt: 'Rename the helper',
    });
    expect(text).toBe(
      [
        'The check "test" (pnpm test) fails:',
        '- src/a.ts:12  TS2304 message',
        '- The check fails (exit code; no problems ADE recognises)',
        '',
        'It passed after turn 6 and fails after turn 7.',
        'That turn was asked: "Rename the helper"',
        '',
        'Fix this without undoing the later turns.',
      ].join('\n'),
    );
    expect(turnTellAgentPrompt({ name: 't', command: 'c', targets: [null], point: { kind: 'turn-end', turnIndex: 0 }, previous: { kind: 'base', turnIndex: null }, prompt: '' })).toContain(
      'It passed before the session and fails after turn 1.',
    );
  });
});
