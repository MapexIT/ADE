import { describe, expect, it } from 'vitest';
import type { Pen, Point, Scene } from '../src/renderer/src/components/ambient/pen.ts';
import { SCENES, working } from '../src/renderer/src/components/ambient/scenes.ts';
import { PAGES } from '../src/renderer/src/lib/pages.ts';

/** Plays one frame on a pen that only writes down what it is asked to draw. */
function frame(scene: Scene, w: number, h: number, t: number) {
  const numbers: number[] = [];
  const alphas: number[] = [];
  let strokes = 0;
  const note = (alpha: number, ...n: number[]) => {
    strokes++;
    alphas.push(alpha);
    numbers.push(...n);
  };
  const points = (p: readonly Point[]) => p.flatMap((q) => [q.x, q.y]);
  const pen: Pen = {
    w,
    h,
    t,
    line: (p, alpha) => note(alpha, ...points(p)),
    dot: (x, y, r, alpha) => note(alpha, x, y, r),
    ring: (x, y, r, alpha) => note(alpha, x, y, r),
    glow: (x, y, r, alpha) => note(alpha, x, y, r),
    box: (x, y, bw, bh, alpha) => note(alpha, x, y, bw, bh),
    comet: (path, at, tail, alpha) => note(alpha, ...points([path(at), path(at - tail)])),
  };
  scene(pen);
  return { numbers, alphas, strokes };
}

describe('moving backgrounds (PL-17, WA-20)', () => {
  const all: [string, Scene][] = [...PAGES.map((p): [string, Scene] => [p.title, SCENES[p.tab]]), ['An agent works', working]];

  it('gives every page a scene of its own', () => {
    expect(new Set(all.map(([, s]) => s)).size).toBe(PAGES.length + 1);
  });

  it.each(all)('%s: draws at every size and time, within limits', (_name, scene) => {
    for (const [w, h] of [[960, 520], [2560, 1300], [40, 30]] as const) {
      for (const t of [0.01, 7.3, 61, 100_000]) {
        const f = frame(scene, w, h, t);
        expect(f.numbers.every(Number.isFinite)).toBe(true);
        expect(f.alphas.every((a) => a >= -1e-9 && a <= 1)).toBe(true);
        // A ceiling on the work per frame, so a large screen never makes it expensive.
        expect(f.strokes).toBeLessThan(2500);
      }
    }
    expect(frame(scene, 1400, 800, 20).strokes).toBeGreaterThan(5);
  });

  it.each(all)('%s: moves', (_name, scene) => {
    expect(frame(scene, 1400, 800, 20).numbers).not.toEqual(frame(scene, 1400, 800, 23).numbers);
  });
});
