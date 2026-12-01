import type { TurnPoint, TurnSearchView } from '@ade/contracts';
import { pointLabel, type ProbeMap } from '@ade/session-core';

/** RV-21 Find the turn: the panel's pure model (the strip, the panel mode, small words), so it is unit tested. */

export type SquareState = 'not-run' | 'passes' | 'fails' | 'could-not-run';

export interface Square {
  index: number;
  state: SquareState;
  /** "After turn 6: passes". */
  label: string;
  /** The violet ring and the text under the square, for a point where a failure began. */
  culprit: string | null;
}

const STATE_WORDS: Record<SquareState, string> = { 'not-run': 'not run', passes: 'passes', fails: 'fails', 'could-not-run': 'could not run' };

/** The text under a culprit square: "Turn 7", or "Edit before turn 5" for the user's own edit. */
export function culpritLabel(p: Pick<TurnPoint, 'kind' | 'turnIndex'>): string {
  if (p.turnIndex === null) return 'Base';
  return p.kind === 'user-edit' ? `Edit before turn ${p.turnIndex + 1}` : `Turn ${p.turnIndex + 1}`;
}

/** One square per point, in order. Decoration over the text lines, which carry everything. */
export function stripModel(view: Pick<TurnSearchView, 'points' | 'probes' | 'placements'>): Square[] {
  const probes = probeMap(view);
  const culprits = new Set(view.placements.filter((p) => (p.kind === 'turn' || p.kind === 'user-edit') && p.pointIndex !== null).map((p) => p.pointIndex!));
  return view.points.map((p) => {
    const probe = probes.get(p.index);
    const state: SquareState = !probe ? 'not-run' : probe.status !== 'ran' ? 'could-not-run' : probe.exitCode === 0 ? 'passes' : 'fails';
    return { index: p.index, state, label: `${p.label || pointLabel(p.kind, p.turnIndex)}: ${STATE_WORDS[state]}`, culprit: culprits.has(p.index) ? culpritLabel(p) : null };
  });
}

export const probeMap = (view: Pick<TurnSearchView, 'probes'>): ProbeMap => new Map(view.probes.map((p) => [p.pointIndex, p]));

/** What the panel shows: nothing, the button, the estimate, progress, or the result. */
export type PanelMode = 'hidden' | 'unsupported' | 'offer' | 'estimate' | 'queued' | 'running' | 'stopped' | 'result' | 'stale';

export function panelMode(view: TurnSearchView | null, estimating: boolean): PanelMode {
  if (!view) return 'hidden';
  switch (view.state) {
    case 'unsupported':
      return view.note ? 'unsupported' : 'hidden';
    case 'queued':
      return 'queued';
    case 'running':
      return 'running';
    case 'finished':
      return estimating ? 'estimate' : 'result';
    case 'cancelled':
      return estimating ? 'estimate' : 'stopped';
    case 'stale':
      return estimating ? 'estimate' : 'stale';
    case 'idle':
    case 'estimating':
      if (view.points.length < 2) return 'hidden';
      return estimating ? 'estimate' : 'offer';
  }
}

/** "Stopped after 3 runs. Continue reuses them." */
export function stoppedLine(view: Pick<TurnSearchView, 'probes'>): string {
  const n = view.probes.length;
  return `Stopped with ${n === 1 ? '1 point' : `${n} points`} known. Continue reuses ${n === 1 ? 'it' : 'them'}.`;
}

/** "and 14 more, not followed". */
export const notFollowedLine = (n: number) => (n > 0 ? `and ${n} more, not followed` : '');
