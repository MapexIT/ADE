import { describe, expect, it } from 'vitest';
import type { Pen, Point, Scene } from '../src/renderer/src/components/ambient/pen.ts';
import { EMBLEM, EMBLEMS } from '../src/renderer/src/components/ambient/emblems.ts';
import { doing, minds } from '../src/renderer/src/components/ambient/minds.ts';
import { onRing, placeAt, RING, ringScale, ringScene, stepPoint, type RingMode } from '../src/renderer/src/lib/loop-ring.ts';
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

const MINDS: [string, Scene][] = [
  ['Sessions, nobody at work', minds([])],
  ['Sessions, one thinks', minds(['thinking'])],
  ['Sessions, one writes', minds(['writing'])],
  ['Sessions, one uses a tool', minds(['using'])],
  ['Sessions, three at work', minds(['thinking', 'writing', 'using'])],
];

describe('PL-22: the ring of a loop', () => {
  const modes: RingMode[] = ['idle', 'running', 'waiting', 'resting', 'paused', 'done'];
  it.each(modes)('%s: draws at every time and for any number of steps, within limits', (mode) => {
    for (const n of [0, 1, 2, 8])
      for (const t of [0.01, 1.3, 7.3, 100, 101.5, 100_000]) {
        const f = frame(ringScene({ n, mode, active: n - 1, since: 100 }), RING.w, RING.h, t);
        expect(f.numbers.every(Number.isFinite)).toBe(true);
        expect(f.alphas.every((a) => a >= -1e-9 && a <= 1 + 1e-9)).toBe(true);
        expect(f.strokes).toBeLessThan(220);
      }
  });

  it('bursts once, when the goal is reached', () => {
    const at = (t: number) => frame(ringScene({ n: 3, mode: 'done', active: 0, since: 100 }), RING.w, RING.h, t).strokes;
    expect(at(100.5)).toBeGreaterThan(at(99));
    expect(at(103)).toBe(at(99));
  });

  it('puts a dragged step at the nearest place, and starts at the top', () => {
    expect(stepPoint(0, 5)).toMatchObject({ x: RING.x, y: RING.y - RING.r });
    for (const n of [1, 2, 3, 8]) for (let i = 0; i < n; i++) expect(placeAt(stepPoint(i, n), n)).toBe(i);
    expect(placeAt(onRing(-Math.PI / 2 - 0.1), 4)).toBe(0);
  });
});

describe('page animations (PL-17, WA-20)', () => {
  const pages = PAGES.flatMap((p): [string, Scene][] => (p.tab === 'sessions' || p.tab === 'loops' ? [] : [[p.title, EMBLEMS[p.tab]]])).concat([['A page of the user’s', EMBLEMS['own-page']]]);
  const all: [string, Scene][] = [...pages, ...MINDS, ['An agent works', working]];
  const isMinds = (scene: Scene) => MINDS.some(([, m]) => m === scene);
  const sizes = (scene: Scene): readonly (readonly [number, number])[] =>
    scene === working ? [[960, 520], [2560, 1300], [40, 30]] : isMinds(scene) ? [[300, 84], [520, 84], [200, 60]] : [[EMBLEM.w, EMBLEM.h]];

  it('gives every page an animation of its own', () => {
    expect(new Set(pages.map(([, s]) => s)).size).toBe(PAGES.length - 1); // All but Sessions and Loops, and the user's own pages (PL-19).
  });

  it.each(all)('%s: draws at every time, within limits', (_name, scene) => {
    for (const [w, h] of sizes(scene)) {
      for (const t of [0.01, 1.3, 2.9, 7.3, 61, 100_000]) {
        const f = frame(scene, w, h, t);
        expect(f.numbers.every(Number.isFinite)).toBe(true);
        expect(f.alphas.every((a) => a >= -1e-9 && a <= 1 + 1e-9)).toBe(true);
        // A ceiling on the work per frame.
        expect(f.strokes).toBeLessThan(scene === working ? 2500 : isMinds(scene) ? 500 : 120);
      }
    }
  });

  it.each([...pages, ...MINDS])('%s: stays inside its frame', (_name, scene) => {
    const [w, h] = sizes(scene)[0]!;
    for (let t = 0; t < 12; t += 0.1) {
      const { numbers } = frame(scene, w, h, t);
      expect(Math.min(...numbers)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...numbers)).toBeLessThanOrEqual(w);
    }
  });

  it.each(all)('%s: never stands still', (_name, scene) => {
    const [w, h] = sizes(scene)[0]!;
    const at = (t: number) => {
      const f = frame(scene, w, h, t);
      return [f.numbers, f.alphas];
    };
    for (let t = 0; t < 12; t += 0.5) expect(at(t)).not.toEqual(at(t + 1.5));
  });

  it('shows one mind per agent at work, four at most, and each activity differently', () => {
    const strokes = (n: number) => frame(minds(Array.from({ length: n }, () => 'thinking' as const)), 300, 84, 3).strokes;
    expect(strokes(2)).toBe(strokes(1) * 2);
    expect(strokes(4)).toBe(strokes(1) * 4);
    expect(strokes(9)).toBe(strokes(4));
    expect(new Set(MINDS.slice(0, 4).map(([, m]) => JSON.stringify(frame(m, 300, 84, 3)))).size).toBe(4);
    expect(doing('command')).toBe('using');
    expect(doing('starting')).toBe('thinking');
  });

  it('sizes the ring of a loop to its room, within limits', () => {
    expect(ringScale(0, 0)).toBe(1);
    expect(ringScale(RING.w * 1.5, RING.h * 1.2)).toBeCloseTo(1.2);
    expect(ringScale(RING.w * 1.1, 5000)).toBeCloseTo(1.1);
    expect(ringScale(9000, 9000)).toBe(1.9);
    expect(ringScale(200, 9000)).toBe(0.88);
  });
});
