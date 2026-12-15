import { describe, expect, it } from 'vitest';
import type { Pen, Point, Scene } from '../src/renderer/src/components/ambient/pen.ts';
import { EMBLEM, EMBLEMS } from '../src/renderer/src/components/ambient/emblems.ts';
import { working } from '../src/renderer/src/components/ambient/working.ts';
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

describe('page animations (PL-17, WA-20)', () => {
  const pages = PAGES.map((p): [string, Scene] => [p.title, EMBLEMS[p.tab]]);
  const all: [string, Scene][] = [...pages, ['An agent works', working]];
  const sizes = (scene: Scene) => (scene === working ? [[960, 520], [2560, 1300], [40, 30]] as const : [[EMBLEM.w, EMBLEM.h]] as const);

  it('gives every page an emblem of its own', () => {
    expect(new Set(all.map(([, s]) => s)).size).toBe(PAGES.length + 1);
  });

  it.each(all)('%s: draws at every time, within limits', (_name, scene) => {
    for (const [w, h] of sizes(scene)) {
      for (const t of [0.01, 1.3, 2.9, 7.3, 61, 100_000]) {
        const f = frame(scene, w, h, t);
        expect(f.numbers.every(Number.isFinite)).toBe(true);
        expect(f.alphas.every((a) => a >= -1e-9 && a <= 1 + 1e-9)).toBe(true);
        // A ceiling on the work per frame.
        expect(f.strokes).toBeLessThan(scene === working ? 2500 : 120);
      }
    }
  });

  it.each(pages)('%s: stays inside its frame', (_name, scene) => {
    for (let t = 0; t < 12; t += 0.1) {
      const { numbers } = frame(scene, EMBLEM.w, EMBLEM.h, t);
      expect(Math.min(...numbers)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...numbers)).toBeLessThanOrEqual(EMBLEM.w);
    }
  });

  it.each(all)('%s: never stands still', (_name, scene) => {
    const [w, h] = sizes(scene)[0];
    const at = (t: number) => {
      const f = frame(scene, w, h, t);
      return [f.numbers, f.alphas];
    };
    for (let t = 0; t < 12; t += 0.5) expect(at(t)).not.toEqual(at(t + 1.5));
  });
});
