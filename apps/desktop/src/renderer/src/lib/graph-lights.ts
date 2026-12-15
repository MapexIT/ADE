import type { GraphRow } from './git-graph.ts';

/**
 * HI-12: the small lights that climb the branch graph. A strand is one unbroken stretch of line, from a branch tip or
 * a merge down to where it left another strand, so every drawn line belongs to exactly one strand and a light leaves
 * the trunk, runs along the branch and comes back in at its merge. Pure: the canvas only draws what this works out.
 */
export interface Strand {
  /** The row whose dot the strand starts at (its top end). */
  row: number;
  /** The lane at every half row going down: a dot's middle, the row's bottom edge, the next middle, and so on. */
  lanes: number[];
  /** A branch tip, not a merge: nothing is above it. */
  tip: boolean;
}

export function strandsOf(rows: GraphRow[]): Strand[] {
  const strands: Strand[] = [];
  /** Row dots and bottom edges that already belong to a strand. */
  const dots = new Set<number>();
  const edges = new Set<string>();
  const walk = (start: number, first: number, tip: boolean) => {
    const lanes = [rows[start]!.lane];
    let lane = first;
    for (let i = start; ; i++) {
      lanes.push(lane);
      const edge = `${i}:${lane}`;
      if (edges.has(edge)) break;
      edges.add(edge);
      const next = rows[i + 1];
      if (!next) break;
      if (next.through.includes(lane)) {
        lanes.push(lane);
        continue;
      }
      lanes.push(next.lane);
      const down = next.out[0];
      if (dots.has(i + 1) || down === undefined) break;
      dots.add(i + 1);
      lane = down;
    }
    strands.push({ row: start, lanes, tip });
  };
  rows.forEach((row, i) => {
    const [first, ...others] = row.out;
    if (!dots.has(i) && first !== undefined) {
      dots.add(i);
      walk(i, first, row.tip);
    }
    for (const lane of others) walk(i, lane, false);
  });
  return strands;
}

/** Where a strand is, `at` half rows below its top end: the same curve the graph's lines are drawn with. */
export function pointOn(strand: Strand, at: number, rowHeight: number, laneWidth: number): { x: number; y: number } {
  const last = strand.lanes.length - 1;
  const clamped = Math.min(last, Math.max(0, at));
  const i = Math.min(last - 1, Math.floor(clamped));
  const t = clamped - i;
  const half = rowHeight / 2;
  const from = strand.lanes[i]!;
  const to = strand.lanes[i + 1]!;
  return {
    x: (from + (to - from) * t * t * (3 - 2 * t)) * laneWidth + laneWidth / 2,
    y: strand.row * rowHeight + half * (1 + i + 1.5 * t * (1 - t) + t ** 3),
  };
}

/**
 * How far the lights of a strand have climbed from its lower end, in the strand's own unit. They keep `gap` between
 * them; a strand shorter than that has a light only now and then. `phase` (0 to 1) keeps strands out of step, and
 * `after` keeps a light listed a little past the end, while it fades.
 */
export function climbed(length: number, moved: number, gap: number, phase: number, after = 0): number[] {
  const lights: number[] = [];
  for (let s = (moved + phase * gap) % gap; s <= length + after; s += gap) lights.push(s);
  return lights;
}
