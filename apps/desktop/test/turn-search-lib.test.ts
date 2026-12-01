import type { TurnProbe, TurnSearchView } from '@ade/contracts';
import { turnPoints } from '@ade/session-core';
import { describe, expect, it } from 'vitest';
import { culpritLabel, notFollowedLine, panelMode, stoppedLine, stripModel } from '../src/renderer/src/lib/turn-search-model.ts';

const points = turnPoints(
  [
    { index: 0, startCheckpoint: 's0', endCheckpoint: 'e0' },
    { index: 1, startCheckpoint: 's1', endCheckpoint: 'e1' },
    { index: 2, startCheckpoint: 's2', endCheckpoint: 'e2' },
  ],
  'base',
  (c) => ({ base: 'T0', s0: 'T0', e0: 'T1', s1: 'T1', e1: 'T2', s2: 'T3', e2: 'T4' })[c] ?? null,
);

const probe = (pointIndex: number, exitCode: number | null, status: TurnProbe['status'] = 'ran'): TurnProbe => ({
  pointIndex,
  commit: `c${pointIndex}`,
  status,
  reason: status === 'ran' ? null : 'setup failed (exit 1)',
  exitCode,
  problems: [],
  cut: false,
  durationMs: 10,
  runs: 1,
  steady: true,
  flaky: [],
});

const view = (over: Partial<TurnSearchView> = {}): TurnSearchView => ({
  sessionId: 's',
  configId: 'c',
  state: 'idle',
  points,
  probes: [],
  placements: [],
  expectedRuns: 3,
  expectedMs: null,
  lastMs: null,
  runningPoint: null,
  runsDone: 0,
  notFollowed: 0,
  command: 'node check.js',
  turnCount: 3,
  note: null,
  readOnly: false,
  ...over,
});

describe('RV-21 find the turn panel', () => {
  it('builds the strip: one square per point, in words, with the culprit ringed', () => {
    expect(points.map((p) => p.label)).toEqual(['Before the session', 'After turn 1', 'After turn 2', 'Your edit before turn 3', 'After turn 3']);
    const squares = stripModel(
      view({
        probes: [probe(0, 0), probe(2, 1), probe(3, null, 'could-not-run'), probe(4, 1)],
        placements: [{ target: null, kind: 'turn', pointIndex: 2, turnIndex: 1, changes: [2] }],
      }),
    );
    expect(squares.map((s) => [s.state, s.label, s.culprit])).toEqual([
      ['passes', 'Before the session: passes', null],
      ['not-run', 'After turn 1: not run', null],
      ['fails', 'After turn 2: fails', 'Turn 2'],
      ['could-not-run', 'Your edit before turn 3: could not run', null],
      ['fails', 'After turn 3: fails', null],
    ]);
    expect(culpritLabel({ kind: 'user-edit', turnIndex: 4 })).toBe('Edit before turn 5');
  });

  it('picks what the panel shows from the state', () => {
    expect(panelMode(null, false)).toBe('hidden');
    expect(panelMode(view(), false)).toBe('offer');
    expect(panelMode(view(), true)).toBe('estimate');
    expect(panelMode(view({ points: points.slice(0, 1) }), false)).toBe('hidden');
    expect(panelMode(view({ state: 'unsupported', note: 'Not supported: this session has no turn checkpoints.' }), false)).toBe('unsupported');
    expect(panelMode(view({ state: 'queued' }), false)).toBe('queued');
    expect(panelMode(view({ state: 'running' }), true)).toBe('running');
    expect(panelMode(view({ state: 'cancelled' }), false)).toBe('stopped');
    expect(panelMode(view({ state: 'finished' }), false)).toBe('result');
    expect(panelMode(view({ state: 'stale' }), false)).toBe('stale');
    expect(panelMode(view({ state: 'stale' }), true)).toBe('estimate');
  });

  it('says what was kept and what was not followed', () => {
    expect(stoppedLine(view({ probes: [probe(4, 1), probe(2, 0)] }))).toBe('Stopped with 2 points known. Continue reuses them.');
    expect(notFollowedLine(14)).toBe('and 14 more, not followed');
    expect(notFollowedLine(0)).toBe('');
  });
});
