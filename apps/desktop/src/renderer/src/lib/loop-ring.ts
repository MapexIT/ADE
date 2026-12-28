import type { Point, Pen, Scene } from '../components/ambient/pen.ts';
import { inOut, pick, range, wave } from '../components/ambient/pen.ts';

/** PL-22: the loop as a ring. Where its steps sit, and the light that goes round it. Pure and unit tested. */

/** The stage in CSS pixels; steps are laid out for this size. */
export const RING = { w: 460, h: 460, x: 230, y: 214, r: 158, core: 66 } as const;
/** The ring grows with the room it has, and shrinks a little before its page has to scroll. */
export const ringScale = (w: number, h: number): number => (w > 0 && h > 0 ? Math.max(0.88, Math.min(1.9, w / RING.w, h / RING.h)) : 1);
const TAU = Math.PI * 2;
const TOP = -Math.PI / 2;

/** Steps go clockwise from the top. */
export const stepAngle = (i: number, n: number) => TOP + (i / Math.max(1, n)) * TAU;
export const onRing = (angle: number, r: number = RING.r): Point => ({ x: RING.x + Math.cos(angle) * r, y: RING.y + Math.sin(angle) * r });
export const stepPoint = (i: number, n: number) => onRing(stepAngle(i, n));

/** The place in the round nearest to a point, for a step dragged round the ring. */
export function placeAt(p: Point, n: number): number {
  const turn = (Math.atan2(p.y - RING.y, p.x - RING.x) - TOP + TAU) % TAU;
  return Math.round((turn / TAU) * n) % Math.max(1, n);
}

/** An SVG arc round a centre, for the segments of the core. */
export function arcPath(cx: number, cy: number, r: number, from: number, to: number): string {
  const a = { x: cx + Math.cos(from) * r, y: cy + Math.sin(from) * r };
  const b = { x: cx + Math.cos(to) * r, y: cy + Math.sin(to) * r };
  return `M${a.x.toFixed(2)} ${a.y.toFixed(2)}A${r} ${r} 0 ${to - from > Math.PI ? 1 : 0} 1 ${b.x.toFixed(2)} ${b.y.toFixed(2)}`;
}

/** `idle`: a loop being made. `waiting`: the agent at work asked the user something. */
export type RingMode = 'idle' | 'running' | 'waiting' | 'resting' | 'paused' | 'done';

const mod = (a: number, b: number) => ((a % b) + b) % b;

/** A light with a tail along the ring; `spread` is the length of the tail in radians. */
function light(pen: Pen, angle: number, spread: number, alpha: number, r: number = RING.r) {
  if (alpha <= 0.01) return;
  const steps = 18;
  for (const i of range(steps)) {
    const near = (i + 1) / steps;
    pen.line([onRing(angle - spread * (1 - i / steps), r), onRing(angle - spread * (1 - near), r)], alpha * near * near, 1 + near * 2.2);
  }
  const p = onRing(angle, r);
  pen.glow(p.x, p.y, 26, alpha);
  pen.dot(p.x, p.y, 2.4, alpha);
}

/** Rings that open round a step. */
function ripples(pen: Pen, p: Point, seconds: number, alpha: number, reach = 30) {
  for (const i of range(2)) {
    const k = mod(pen.t / seconds + i / 2, 1);
    pen.ring(p.x, p.y, 28 + reach * k, alpha * (1 - k) * Math.min(1, k * 8));
  }
}

/**
 * The light of a loop with `n` steps; `active` is the step at work. `since` is when the mode began, on the clock of the
 * canvas, for the burst of a loop that reached its goal.
 */
export function ringScene(o: { n: number; mode: RingMode; active: number; since: number }): Scene {
  const { n, mode } = o;
  const at = o.active >= 0 && o.active < n ? stepAngle(o.active, n) : TOP;
  const lively = mode === 'running' || mode === 'done';
  return (pen) => {
    const { t } = pen;
    const calm = mode === 'paused' || mode === 'resting' ? 0.45 : 1;

    // Two broken circles turn against each other outside the ring.
    for (const i of range(3)) {
      const a = t * (lively ? 0.32 : 0.14) * calm + (i / 3) * TAU;
      pen.ring(RING.x, RING.y, RING.r + 44, 0.2 * calm, a, a + 0.75);
      pen.ring(RING.x, RING.y, RING.r - 40, 0.16 * calm, -a, -a + 0.5);
    }
    // Dust that is carried round, each grain at its own height and speed.
    for (const i of range(26)) {
      const r = RING.core + 12 + pick(i) * (RING.r - RING.core + 26);
      const p = onRing(pick(i + 50) * TAU + (t * (0.05 + pick(i + 90) * 0.12) * (lively ? 2.2 : 1)) * calm, r);
      pen.dot(p.x, p.y, 0.5 + pick(i + 130) * 0.8, (0.1 + wave(t, 3 + pick(i) * 4, pick(i + 7)) * 0.35) * calm);
    }
    // The core breathes.
    pen.glow(RING.x, RING.y, RING.core * (1.25 + wave(t, lively ? 2.4 : 5) * 0.2), (mode === 'done' ? 0.5 : lively ? 0.34 : 0.2) * calm);

    if (mode === 'idle') {
      const lap = 6;
      const angle = TOP + mod(t / lap, 1) * TAU;
      light(pen, angle, 1.1, n ? 0.95 : 0.55);
      // Each step answers as the light passes it.
      for (const i of range(n)) {
        const k = (mod(angle - stepAngle(i, n), TAU) / TAU) * lap;
        if (k < 1.1) {
          const p = stepPoint(i, n);
          pen.ring(p.x, p.y, 28 + 26 * k, 0.7 * (1 - k / 1.1));
          pen.glow(p.x, p.y, 44, 0.45 * (1 - k / 1.1));
        }
      }
    }
    if (mode === 'running') {
      // Lights stream from the step before into the one at work, and one goes on round the whole ring.
      const gap = TAU / Math.max(1, n);
      for (const i of range(3)) {
        const k = mod(t / 1.5 + i / 3, 1);
        light(pen, at - gap * (1 - k * k), Math.min(0.5, gap * 0.45) * k, inOut(k) * 0.9);
      }
      light(pen, TOP + mod(t / 3.4, 1) * TAU, 0.7, 0.35);
      const p = onRing(at);
      ripples(pen, p, 1.8, 0.75);
      pen.glow(p.x, p.y, 50 + wave(t, 1.6) * 10, 0.55);
      for (const i of range(2)) {
        const a = t * 2.6 + i * Math.PI;
        const q = { x: p.x + Math.cos(a) * 34, y: p.y + Math.sin(a) * 34 };
        pen.glow(q.x, q.y, 8, 0.7);
        pen.dot(q.x, q.y, 1.4, 0.95);
      }
    }
    if (mode === 'waiting') {
      const p = onRing(at);
      ripples(pen, p, 3, 0.8, 22);
      pen.glow(p.x, p.y, 58, 0.25 + wave(t, 1.8) * 0.45);
    }
    if (mode === 'resting') light(pen, TOP + mod(t / 14, 1) * TAU, 0.5, 0.4);
    if (mode === 'paused') {
      const p = onRing(at);
      pen.glow(p.x, p.y, 40, 0.1 + wave(t, 4) * 0.2);
    }
    if (mode === 'done') {
      for (const i of range(2)) light(pen, TOP + (mod(t / 5, 1) + i / 2) * TAU, 1, 0.75);
      const age = t - o.since;
      if (age >= 0 && age < 2.2) {
        const k = age / 2.2;
        const out = 1 - (1 - k) ** 3;
        pen.glow(RING.x, RING.y, RING.core + 190 * out, 0.9 * (1 - k));
        pen.ring(RING.x, RING.y, RING.core + (RING.r + 40 - RING.core) * out, 1 - k);
        pen.ring(RING.x, RING.y, RING.core + (RING.r - RING.core) * out, 0.6 * (1 - k));
        for (const i of range(44)) {
          const p = onRing(pick(i) * TAU + out * 0.5, RING.core + (60 + pick(i + 20) * 95) * out);
          pen.dot(p.x, p.y, 1 + pick(i + 40) * 1.6, (1 - k) * (0.5 + pick(i + 60) * 0.5));
        }
      }
    }
  };
}
