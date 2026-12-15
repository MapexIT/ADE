import type { Tab } from '../../lib/store.ts';
import { inOut, pick, range, wave, type Pen, type Point, type Scene } from './pen.ts';

const TAU = Math.PI * 2;
/** Lights travel at about this speed (pixels a second) on every page: something to notice, not something to watch. */
const SPEED = 46;

/** A light that crosses the whole width again and again, offset by `shift` (0 to 1). */
const across = (pen: Pen, length: number, speed: number, shift: number) => ((pen.t * speed + shift * (length + 200)) % (length + 200)) - 20;
const sampled = (path: (d: number) => Point, length: number, step = 24) => range(length / step + 2).map((i) => path(i * step));

/** Sessions: one track per agent, each with its own light, side by side and never touching. */
const sessions: Scene = (pen) => {
  const lanes = 7;
  for (const i of range(lanes)) {
    const y = ((i + 0.5) / lanes) * pen.h;
    const path = (d: number) => ({ x: d, y: y + Math.sin(d / 260 + i * 1.7 + pen.t * 0.15) * 10 });
    pen.line(sampled(path, pen.w), 0.16);
    pen.comet(path, across(pen, pen.w, SPEED * (0.7 + pick(i) * 0.8), pick(i + 9)), 130, 0.8);
  }
};

/** Review: a scan line reads down a page of code and lights the lines it passes. */
const review: Scene = (pen) => {
  const scan = ((pen.t * 34) % (pen.h + 160)) - 80;
  for (const i of range(pen.h / 26)) {
    const y = i * 26 + 13;
    const near = Math.max(0, 1 - Math.abs(scan - y) / 110);
    const from = (1 + Math.floor(pick(i) * 4)) * 24;
    const long = 60 + pick(i + 50) * 260;
    pen.box(from, y, long, 2, 0.07 + near * 0.5, true);
    pen.box(pen.w - from - long, y, long, 2, 0.07 + near * 0.5, true);
  }
  pen.line([{ x: 0, y: scan }, { x: pen.w, y: scan }], 0.45);
  pen.glow(0, scan, 40, 0.5);
  pen.glow(pen.w, scan, 40, 0.5);
};

/** Workflows: a circuit board, with signals that run along the traces through their joints. */
const workflows: Scene = (pen) => {
  for (const i of range(9)) {
    const y = ((i + 0.5) / 9) * pen.h;
    const turn = pen.w * (0.15 + pick(i) * 0.55);
    const drop = (pick(i + 20) - 0.5) * 150;
    const bend = Math.abs(drop);
    const path = (d: number): Point => {
      if (d < turn) return { x: d, y };
      const down = Math.min(bend, (d - turn) * 0.7071);
      return { x: d < turn + bend * 1.4142 ? turn + down : d - bend * 0.4142, y: y + Math.sign(drop) * down };
    };
    pen.line([path(0), path(turn), path(turn + bend * 1.4142), path(pen.w + bend)], 0.15);
    for (const at of [turn, turn + bend * 1.4142]) {
      const p = path(at);
      pen.ring(p.x, p.y, 3.5, 0.4);
    }
    pen.comet(path, across(pen, pen.w, SPEED * (0.8 + pick(i + 3) * 0.7), pick(i + 31)), 90, 0.85);
  }
};

/** Skills: a constellation that drifts; stars near each other are joined. */
const skills: Scene = (pen) => {
  const stars = range(Math.min(60, (pen.w * pen.h) / 22000)).map((i) => ({
    x: pick(i) * pen.w + Math.sin(pen.t / 9 + i) * 22,
    y: pick(i + 100) * pen.h + Math.cos(pen.t / 11 + i * 2) * 22,
  }));
  stars.forEach((a, i) => {
    for (const b of stars.slice(i + 1)) {
      const far = Math.hypot(a.x - b.x, a.y - b.y);
      if (far < 170) pen.line([a, b], (1 - far / 170) * 0.35);
    }
    const light = wave(pen.t, 4 + pick(i + 7) * 5, pick(i + 3));
    pen.glow(a.x, a.y, 7 + light * 6, 0.2 + light * 0.5);
    pen.dot(a.x, a.y, 1.2, 0.4 + light * 0.4);
  });
};

/** Terminals: sparse columns of characters that fall and fade. */
const terminals: Scene = (pen) => {
  const gap = 38;
  for (const c of range(pen.w / gap + 1)) {
    if (pick(c + 4) < 0.35) continue;
    const speed = 34 + pick(c) * 50;
    const long = 9 + Math.floor(pick(c + 60) * 12);
    const span = pen.h + long * 16;
    const head = (pen.t * speed + pick(c + 80) * span) % span;
    for (const i of range(long)) {
      const y = Math.floor((head - i * 16) / 16) * 16;
      if (y < -16) break;
      const alpha = i ? (1 - i / long) * 0.3 : 0.9;
      pen.box(c * gap + 8, y, 3 + pick(c * 31 + y) * 6, 2, alpha, true);
      pen.box(c * gap + 8, y + 5, 3 + pick(c * 17 + y) * 6, 2, alpha, true);
    }
  }
};

/** Observe: a radar over the whole page. The arm passes, and what it finds glows for a while. */
const observe: Scene = (pen) => {
  const x = pen.w / 2;
  const y = pen.h / 2;
  const reach = Math.hypot(x, y);
  const arm = (pen.t / 14) * TAU;
  for (const i of range(reach / 110)) pen.ring(x, y, (i + 1) * 110, 0.13);
  for (const i of range(26)) {
    const a = arm - i * 0.022;
    pen.line([{ x, y }, { x: x + Math.cos(a) * reach, y: y + Math.sin(a) * reach }], 0.3 * (1 - i / 26) ** 2);
  }
  for (const i of range(16)) {
    const a = pick(i) * TAU;
    const r = (0.2 + pick(i + 40) * 0.75) * reach;
    const since = ((((arm - a) % TAU) + TAU) % TAU) / TAU;
    const light = Math.max(0, 1 - since * 2.2);
    pen.glow(x + Math.cos(a) * r, y + Math.sin(a) * r, 14, light * 0.8);
    pen.ring(x + Math.cos(a) * r, y + Math.sin(a) * r, 4 + (1 - light) * 12, light * 0.5);
  }
};

/** Work items: cards that rise through the page, as they do across a board. */
const workItems: Scene = (pen) => {
  for (const i of range(18)) {
    const life = (pen.t / (34 + pick(i) * 22) + pick(i + 5)) % 1;
    const w = 70 + pick(i + 11) * 70;
    const x = (((i * 0.618034) % 1) * (pen.w + 60)) - 60;
    const y = pen.h * (1.05 - life * 1.15);
    const show = inOut(life);
    pen.box(x, y, w, 40, show * 0.28);
    pen.box(x + 10, y + 12, w * 0.5, 2, show * 0.4, true);
    pen.box(x + 10, y + 22, w * 0.32, 2, show * 0.25, true);
    pen.dot(x + w - 12, y + 12, 2, show * 0.5);
  }
};

/** Run: rings of a turbine, each turning at its own speed. */
const run: Scene = (pen) => {
  const x = pen.w / 2;
  const y = pen.h / 2;
  for (const i of range(9)) {
    const r = 60 + i * 62;
    const turn = (pen.t / (16 + i * 5)) * TAU * (i % 2 ? -1 : 1);
    pen.ring(x, y, r, 0.1);
    for (const k of range(3)) {
      const from = turn + (k / 3) * TAU;
      pen.ring(x, y, r, 0.38, from, from + 0.5);
      pen.glow(x + Math.cos(from + (i % 2 ? 0 : 0.5)) * r, y + Math.sin(from + (i % 2 ? 0 : 0.5)) * r, 9, 0.6);
    }
  }
};

/** Git: branches that leave the trunk and grow upwards, with the trunk in the middle. */
const git: Scene = (pen) => {
  const mid = pen.w / 2;
  for (const i of range(9)) {
    const side = i - 4;
    const leave = pen.h * (0.1 + pick(i) * 0.5);
    const path = (d: number): Point => {
      const k = Math.min(1, Math.max(0, (d - leave) / 220));
      return { x: mid + side * (pen.w / 9.5) * k * k * (3 - 2 * k), y: pen.h - d };
    };
    pen.line(sampled(path, pen.h, 12), side ? 0.16 : 0.24);
    pen.comet(path, across(pen, pen.h, SPEED * (0.6 + pick(i + 2) * 0.5), pick(i + 12)), 90, 0.8);
  }
};

/** Integrate: streams from both sides that meet in the middle and go on as one. */
const integrate: Scene = (pen) => {
  const mid = { x: pen.w / 2, y: pen.h / 2 };
  for (const i of range(12)) {
    const left = i % 2 === 0;
    const y = ((Math.floor(i / 2) + 0.5) / 6) * pen.h;
    const path = (d: number): Point => {
      const k = Math.min(1, Math.max(0, d / mid.x));
      const x = k * mid.x;
      return { x: left ? x : pen.w - x, y: y + (mid.y - y) * k * k * (3 - 2 * k) };
    };
    pen.line(sampled(path, mid.x), 0.15);
    pen.comet(path, (pen.t * SPEED + pick(i) * mid.x) % mid.x, 80, 0.75);
  }
  const beat = wave(pen.t, 5);
  pen.glow(mid.x, mid.y, 40 + beat * 24, 0.4 + beat * 0.3);
  for (const i of range(3)) {
    const p = (pen.t / 7 + i / 3) % 1;
    pen.ring(mid.x, mid.y, p * 220, (1 - p) * 0.35);
  }
};

/** Scorecard: bars that rise and settle along the bottom, mirrored around the middle. */
const scorecard: Scene = (pen) => {
  const n = 64;
  const wide = pen.w / n;
  for (const i of range(n)) {
    const k = Math.abs(i - (n - 1) / 2);
    const height = (0.05 + 0.1 * wave(pen.t, 9, k / 21) + 0.07 * wave(pen.t, 6.2, k / 9)) * pen.h;
    pen.box(i * wide + 2, pen.h - height, wide - 4, height, 0.12, true);
    pen.box(i * wide + 2, pen.h - height - 4, wide - 4, 2, 0.6, true);
  }
};

/** Plan: tasks on a moving schedule, with the present as a still line. */
const plan: Scene = (pen) => {
  const rows = 10;
  const now = pen.w / 2;
  const span = pen.w + 400;
  for (const r of range(rows)) {
    const y = ((r + 0.5) / rows) * pen.h;
    pen.line([{ x: 0, y: y + 9 }, { x: pen.w, y: y + 9 }], 0.06);
    for (const k of range(4)) {
      const n = r * 7 + k;
      const w = 90 + pick(n) * 150;
      const x = span - ((pen.t * 16 + (k / 4) * span + pick(r) * 300) % span) - 260;
      const done = Math.min(1, Math.max(0, (now - x) / w));
      pen.box(x, y - 7, w, 14, 0.22);
      pen.box(x, y - 7, w * done, 14, 0.14, true);
      if (done > 0 && done < 1) pen.glow(now, y, 16, 0.7);
    }
  }
  pen.line([{ x: now, y: 0 }, { x: now, y: pen.h }], 0.3);
};

/** Pull requests: branches that arc away from the base line and come back to it. */
const pullRequests: Scene = (pen) => {
  const y = pen.h / 2;
  pen.line([{ x: 0, y }, { x: pen.w, y }], 0.25);
  for (const i of range(8)) {
    const from = ((i + 0.1) / 8) * pen.w * 0.86;
    const long = pen.w * (0.16 + pick(i) * 0.16);
    const tall = (i % 2 ? 1 : -1) * pen.h * (0.14 + pick(i + 8) * 0.26);
    const path = (d: number): Point => {
      const k = Math.min(1, Math.max(0, d / long));
      return { x: from + k * long, y: y + Math.sin(k * Math.PI) * tall };
    };
    pen.line(sampled(path, long, 12), 0.18);
    const at = (pen.t * SPEED * 0.8 + pick(i + 3) * (long + 160)) % (long + 160);
    if (at < long) pen.comet(path, at, 70, 0.85);
    else pen.ring(from + long, y, ((at - long) / 160) * 34, (1 - (at - long) / 160) * 0.6);
    pen.ring(from, y, 3, 0.5);
    pen.ring(from + long, y, 3, 0.5);
  }
  pen.comet((d) => ({ x: d, y }), across(pen, pen.w, SPEED, 0), 140, 0.8);
};

/** Worktrees: two trees that grow from the lower corners and sway. */
const worktrees: Scene = (pen) => {
  const grow = (x: number, y: number, angle: number, long: number, depth: number, seed: number) => {
    const sway = Math.sin(pen.t / 3.2 + depth * 0.7 + seed) * 0.05;
    const to = { x: x + Math.cos(angle + sway) * long, y: y + Math.sin(angle + sway) * long };
    pen.line([{ x, y }, to], 0.1 + depth * 0.035, depth / 3 + 0.5);
    if (depth === 0) {
      pen.glow(to.x, to.y, 8, 0.2 + 0.6 * wave(pen.t, 6, pick(seed)));
      return;
    }
    grow(to.x, to.y, angle - 0.42, long * 0.77, depth - 1, seed * 2 + 1);
    grow(to.x, to.y, angle + 0.36, long * 0.77, depth - 1, seed * 2 + 2);
  };
  const long = Math.min(pen.h * 0.19, pen.w * 0.12);
  grow(pen.w * 0.08, pen.h, -Math.PI / 2 + 0.18, long, 6, 1);
  grow(pen.w * 0.92, pen.h, -Math.PI / 2 - 0.12, long, 6, 2);
};

/** Landings: lights that come down and touch a still surface. */
const landings: Scene = (pen) => {
  const floor = pen.h * 0.86;
  pen.line([{ x: 0, y: floor }, { x: pen.w, y: floor }], 0.25);
  for (const i of range(16)) {
    const seconds = 9 + pick(i) * 8;
    const turn = pen.t / seconds + pick(i + 30);
    const p = turn % 1;
    const x = pick(i + Math.floor(turn) * 17) * pen.w;
    if (p < 0.7) pen.comet((d) => ({ x, y: d }), (p / 0.7) * floor, 110, Math.min(1, p * 6) * 0.75);
    else {
      const open = (p - 0.7) / 0.3;
      for (const k of [1, 0.55]) pen.line(range(25).map((a) => ({ x: x + Math.cos((a / 24) * TAU) * open * 90 * k, y: floor + Math.sin((a / 24) * TAU) * open * 16 * k })), (1 - open) * 0.6);
    }
  }
};

/** Bench: two traces that run the same course, for comparison. */
const bench: Scene = (pen) => {
  for (const i of range(pen.w / 60)) pen.line([{ x: i * 60, y: pen.h / 2 - 4 }, { x: i * 60, y: pen.h / 2 + 4 }], 0.2);
  for (const k of [0, 1]) {
    const path = (d: number): Point => ({
      x: d,
      y: pen.h / 2 + Math.sin(d / 120 + pen.t * 0.35 + k * 1.1) * pen.h * 0.17 * Math.sin((d / pen.w) * Math.PI) + Math.sin(d / 47 + k * 3 - pen.t * 0.2) * pen.h * 0.05,
    });
    pen.line(sampled(path, pen.w, 10), k ? 0.2 : 0.34);
    pen.comet(path, across(pen, pen.w, SPEED * (k ? 1.25 : 1.1), 0), 130, 0.85);
  }
};

/** Territory: the contour lines of a landscape that slowly changes. */
const territory: Scene = (pen) => {
  const hills = [[0.22, 0.34, 1], [0.78, 0.62, 2], [0.55, 0.1, 3]] as const;
  for (const [hx, hy, seed] of hills) {
    for (const k of range(7)) {
      const r = 34 + k * 44;
      const shape = range(49).map((i) => {
        const a = (i / 48) * TAU;
        const rough = 1 + 0.16 * Math.sin(a * 3 + seed + pen.t / 8) + 0.09 * Math.sin(a * 5 - pen.t / 11 + k * 0.3);
        return { x: hx * pen.w + Math.cos(a) * r * rough * 1.35, y: hy * pen.h + Math.sin(a) * r * rough };
      });
      pen.line(shape, 0.1 + 0.28 * wave(pen.t, 8, -k / 7));
    }
  }
};

/** One scene per page. A page without one would not compile. */
export const SCENES: Record<Tab, Scene> = {
  sessions,
  review,
  workflows,
  skills,
  terminals,
  observe,
  'work-items': workItems,
  run,
  git,
  integrate,
  scorecard,
  plan,
  'pull-requests': pullRequests,
  worktrees,
  landings,
  bench,
  territory,
};

/**
 * An agent works (WA-20): two lights run round the edge of the session, opposite each other, and signals jump between
 * nerve cells down both sides. On top of the page's own scene, and only while a turn runs.
 */
export const working: Scene = (pen) => {
  const { w, h } = pen;
  const around = 2 * (w + h);
  const edge = (d: number): Point => {
    const s = ((d % around) + around) % around;
    if (s < w) return { x: s, y: 1 };
    if (s < w + h) return { x: w - 1, y: s - w };
    if (s < 2 * w + h) return { x: 2 * w + h - s, y: h - 1 };
    return { x: 1, y: around - s };
  };
  for (const k of [0, 0.5]) pen.comet(edge, pen.t * 260 + k * around, 260, 1);
  for (const side of [0, 1]) {
    const cells = range(h / 34 + 1).map((i) => {
      // Inside the 16 px margin of the session, so the strands never run over words.
      const inwards = 3 + pick(i) * 11;
      return { x: side ? w - inwards : inwards, y: i * 34 + pick(i + 9) * 16 };
    });
    cells.forEach((a, i) => {
      const fired = (pen.t * 0.55 + pick(i + 3)) % 1;
      pen.glow(a.x, a.y, 5 + (1 - fired) * 8, 0.25 + (1 - fired) * 0.7);
      pen.dot(a.x, a.y, 1.2, 0.35 + (1 - fired) * 0.5);
      for (const b of [cells[i + 1], cells[i + 2]]) {
        if (!b) continue;
        pen.line([a, b], 0.35);
        if (fired < 0.6) pen.glow(a.x + (b.x - a.x) * (fired / 0.6), a.y + (b.y - a.y) * (fired / 0.6), 5, 0.9);
      }
    });
  }
};
