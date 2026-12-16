import type { ActivityPhase } from '@ade/session-core';
import { inOut, pick, range, wave, type Pen, type Point, type Scene } from './pen.ts';

/** What a mind shows: it thinks, it writes, or it uses a tool or runs a command. */
export type Doing = 'thinking' | 'writing' | 'using';
export const doing = (phase: ActivityPhase): Doing => (phase === 'writing' ? 'writing' : phase === 'tool' || phase === 'command' ? 'using' : 'thinking');

/** More than this would be too small to read; the words beside it give the real number. */
export const MOST_MINDS = 4;

const TAU = Math.PI * 2;
const CELLS = 14;

/** The nerve cells of one mind: an even cloud round its centre, drifting a little. */
function cells(at: Point, wide: number, tall: number, t: number, seed: number): Point[] {
  return range(CELLS).map((i) => {
    const a = i * 2.39996 + seed;
    const far = 0.5 + 0.5 * Math.sqrt((i + 0.5) / CELLS);
    return {
      x: at.x + Math.cos(a) * wide * far + Math.sin(t / 2.7 + i * 1.9) * 1.5,
      y: at.y + Math.sin(a) * tall * far + Math.cos(t / 3.1 + i * 2.3) * 1.5,
    };
  });
}

const along = (a: Point, b: Point, k: number): Point => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k });

/** One mind. At rest (`now` is null) it breathes slowly and dreams up a thought now and then. */
function mind(pen: Pen, at: Point, wide: number, tall: number, now: Doing | null, seed: number) {
  const t = pen.t + seed * 1.37;
  const awake = now !== null;
  const net = cells(at, wide, tall, t, seed);
  const beat = wave(t, awake ? 1.6 : 6);
  // Each cell is joined to the two nearest in the cloud and to the core.
  net.forEach((c, i) => {
    const thought = (t * (awake ? 0.75 : 0.09) + pick(i + seed * 20)) % 1;
    const next = net[(i + 5) % CELLS]!;
    pen.line([c, next], awake ? 0.28 : 0.14);
    pen.line([c, at], awake ? 0.2 : 0.08);
    // A thought goes from cell to cell and then into the core, or out of it when the agent acts.
    const sparks = awake ? true : i % 5 === 0;
    if (sparks) {
      const show = inOut(thought) * (awake ? 0.95 : 0.5);
      const p = thought < 0.5 ? along(c, next, thought * 2) : along(next, at, (thought - 0.5) * 2);
      const q = now === 'using' ? along(at, c, thought) : p;
      pen.glow(q.x, q.y, awake ? 5 : 4, show);
      pen.dot(q.x, q.y, 0.9, show);
    }
    const lit = awake ? Math.max(0, 1 - thought * 2.5) : 0;
    pen.glow(c.x, c.y, 4 + lit * 4, (awake ? 0.3 : 0.2) + lit * 0.6);
    pen.dot(c.x, c.y, 1.1, (awake ? 0.55 : 0.35) + lit * 0.4);
  });
  // The core.
  pen.glow(at.x, at.y, (awake ? 17 : 12) + beat * (awake ? 6 : 3), awake ? 0.75 + beat * 0.25 : 0.3 + beat * 0.25);
  pen.dot(at.x, at.y, awake ? 3 : 2.2, awake ? 1 : 0.5 + beat * 0.2);
  if (!awake) {
    pen.ring(at.x, at.y, 8, 0.25 + beat * 0.2);
    return;
  }
  const turn = (t / 1.8) * TAU;
  for (const k of [0, 0.5]) pen.ring(at.x, at.y, 8, 0.9, turn + k * TAU, turn + k * TAU + 1.6);
  if (now === 'thinking') {
    // Ideas spread out from the core.
    for (const k of [0, 0.5]) {
      const p = (t / 2.2 + k) % 1;
      pen.ring(at.x, at.y, 8 + p * (tall - 8), (1 - p) * 0.5);
    }
  } else if (now === 'writing') {
    // Words leave the core in a line.
    for (const i of range(6)) {
      const p = (t / 2.4 + i / 6) % 1;
      pen.box(at.x + 11 + p * (wide - 16), at.y - 1, 2 + pick(i) * 4, 2, inOut(p), true);
    }
  } else {
    // Tools circle the core.
    for (const i of range(3)) {
      const a = -turn * 0.55 + (i / 3) * TAU;
      pen.box(at.x + Math.cos(a) * 15 - 2.5, at.y + Math.sin(a) * 15 - 2.5, 5, 5, 0.95, true);
    }
  }
}

/**
 * Sessions: the minds of the agents at work, one each, side by side. With nobody at work there is one, at rest. The
 * scene is a pure function of time, like every other.
 */
export function minds(agents: readonly Doing[]): Scene {
  const shown: (Doing | null)[] = agents.length ? agents.slice(0, MOST_MINDS) : [null];
  return (pen) => {
    const room = pen.w / shown.length;
    const tall = Math.max(4, pen.h / 2 - 8);
    const wide = Math.max(4, Math.min(room / 2 - 8, tall * 2.6));
    shown.forEach((now, i) => mind(pen, { x: room * (i + 0.5), y: pen.h / 2 }, wide, tall, now, i + 1));
  };
}
