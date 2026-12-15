import type { GitCommit } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import { layoutGraph, type GraphRow } from '../src/renderer/src/lib/git-graph.ts';
import { climbed, pointOn, strandsOf } from '../src/renderer/src/lib/graph-lights.ts';

const c = (hash: string, parents: string[] = []): GitCommit => ({ hash, parents, author: 'a', time: 0, subject: hash, refs: [] });
/** Every line the graph draws that leaves a row's bottom edge, as "row:lane". */
const drawn = (rows: GraphRow[]) => rows.slice(0, -1).flatMap((r, i) => [...new Set([...r.through, ...r.out])].map((lane) => `${i}:${lane}`));

describe('HI-12 the lights on the graph', () => {
  it('follows a straight history as one strand from the tip to the root', () => {
    const { rows } = layoutGraph([c('c', ['b']), c('b', ['a']), c('a')]);
    expect(strandsOf(rows)).toEqual([{ row: 0, lanes: [0, 0, 0, 0, 0], tip: true }]);
  });

  it('gives a merged branch its own strand, from the merge down to where it left the trunk', () => {
    const { rows } = layoutGraph([c('m', ['a', 'b']), c('b', ['base']), c('a', ['base']), c('base')]);
    expect(strandsOf(rows)).toEqual([
      { row: 0, lanes: [0, 0, 0, 0, 0, 0, 0], tip: true },
      { row: 0, lanes: [0, 1, 1, 1, 1, 1, 0], tip: false },
    ]);
  });

  it('covers every drawn line exactly once, whatever the shape', () => {
    // A repeatable mix of branches, merges, several roots and parents outside the loaded range.
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 60; round++) {
      const n = 4 + random(40);
      const commits = Array.from({ length: n }, (_, i) => {
        const parents = Array.from({ length: random(8) === 0 ? 0 : 1 + (random(3) === 0 ? 1 : 0) + (random(12) === 0 ? 1 : 0) }, () => `k${i + 1 + random(6)}`);
        return c(`k${i}`, [...new Set(parents)]);
      });
      const { rows } = layoutGraph(commits);
      const covered: string[] = [];
      const merges: string[] = [];
      for (const s of strandsOf(rows)) {
        const steps = (s.lanes.length - 1) / 2;
        for (let i = 0; i < steps; i++) {
          const edge = `${s.row + i}:${s.lanes[i * 2 + 1]}`;
          // A merge into a line that is already there only adds its first half row.
          if (i === 0 && s.lanes.length === 2 && covered.includes(edge)) merges.push(edge);
          else if (s.row + i < rows.length - 1) covered.push(edge);
        }
      }
      expect(covered.sort()).toEqual(drawn(rows).sort());
      for (const edge of merges) expect(covered).toContain(edge);
    }
  });

  it('places a point on the dots, the edges and the curve between them', () => {
    const strand = { row: 2, lanes: [0, 1, 1], tip: false };
    expect(pointOn(strand, 0, 20, 10)).toEqual({ x: 5, y: 50 });
    expect(pointOn(strand, 0.5, 20, 10)).toEqual({ x: 10, y: 55 });
    expect(pointOn(strand, 1, 20, 10)).toEqual({ x: 15, y: 60 });
    expect(pointOn(strand, 2, 20, 10)).toEqual({ x: 15, y: 70 });
    // Past either end it stays at the end.
    expect(pointOn(strand, 9, 20, 10)).toEqual({ x: 15, y: 70 });
    expect(pointOn(strand, -1, 20, 10)).toEqual({ x: 5, y: 50 });
  });

  it('keeps the lights apart, and lets a short strand rest between them', () => {
    expect(climbed(1000, 0, 400, 0.5)).toEqual([200, 600, 1000]);
    expect(climbed(1000, 100, 400, 0.5)).toEqual([300, 700]);
    expect(climbed(50, 100, 400, 0)).toEqual([]);
    expect(climbed(50, 20, 400, 0)).toEqual([20]);
    expect(climbed(50, 70, 400, 0, 30)).toEqual([70]);
  });
});
