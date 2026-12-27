import type { Tab } from '../../lib/store.ts';
import { inOut, pick, range, wave, type Pen, type Point, type Scene } from './pen.ts';

/** Every emblem is drawn for this size and stays inside it. */
export const EMBLEM = { w: 64, h: 40 };

const TAU = Math.PI * 2;
const { w: W, h: H } = EMBLEM;
const MID = { x: W / 2, y: H / 2 };

/** How far a loop of so many seconds is, 0 to 1. */
const loop = (t: number, seconds: number, shift = 0) => (t / seconds + shift) % 1;
const clamp = (n: number) => Math.min(1, Math.max(0, n));
/** Slow at both ends, for anything that travels from one place to another. */
const ease = (k: number) => clamp(k) ** 2 * (3 - 2 * clamp(k));
const between = (a: Point, b: Point, k: number): Point => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k });
const sampled = (path: (k: number) => Point) => range(21).map((i) => path(i / 20));

/** A light with a short tail, `k` (0 to 1) along a path. It fades at both ends, so a loop has no jump. */
function light(pen: Pen, path: (k: number) => Point, k: number, tail = 0.28) {
  const show = inOut(k);
  for (const i of range(6)) {
    const from = k - tail * (1 - i / 6);
    if (from >= 0) pen.line([path(from), path(Math.min(k, from + tail / 6))], show * ((i + 1) / 6) * 0.9, 1.5);
  }
  const p = path(k);
  pen.glow(p.x, p.y, 7, show * 0.9);
  pen.dot(p.x, p.y, 1.5, show);
}

/** Review: a scan line reads down a page of changed lines and lights what it passes. */
const review: Scene = (pen) => {
  const scan = 4 + wave(pen.t, 6) * 32;
  for (const i of range(6)) {
    const y = 7 + i * 5;
    const near = Math.max(0, 1 - Math.abs(scan - y) / 8);
    pen.box(14, y, 3, 2, 0.3 + near * 0.7, true);
    pen.box(20, y, 12 + pick(i + 2) * 18, 2, 0.25 + near * 0.75, true);
  }
  pen.line([{ x: 9, y: scan }, { x: 55, y: scan }], 0.9);
  pen.glow(9, scan, 6, 0.8);
  pen.glow(55, scan, 6, 0.8);
};

/** Workflows: one step starts two, and both lead to the last. Each step lights up when the signal arrives. */
const workflows: Scene = (pen) => {
  const steps = [{ x: 11, y: 20 }, { x: 32, y: 10 }, { x: 32, y: 30 }, { x: 53, y: 20 }] as const;
  const k = loop(pen.t, 4.5);
  const reached = [0, 0.4, 0.4, 0.8];
  for (const [a, b, start] of [[0, 1, 0], [0, 2, 0], [1, 3, 0.4], [2, 3, 0.4]] as const) {
    pen.line([steps[a], steps[b]], 0.35);
    const part = (k - start) / 0.4;
    if (part > 0 && part < 1) light(pen, (d) => between(steps[a], steps[b], d), part, 0.4);
  }
  steps.forEach((s, i) => {
    const since = k - (reached[i] ?? 0);
    const lit = since >= 0 ? Math.max(0, 1 - since / 0.35) : 0;
    pen.glow(s.x, s.y, 10, lit * 0.8);
    pen.box(s.x - 4, s.y - 4, 8, 8, 0.35 + lit * 0.5, true);
    pen.box(s.x - 4.5, s.y - 4.5, 8, 8, 0.8);
  });
};

/** Skills: a constellation whose stars join one after another, with the brightest in the middle. */
const skills: Scene = (pen) => {
  const stars = [{ x: 10, y: 26 }, { x: 19, y: 9 }, { x: 32, y: 20 }, { x: 46, y: 8 }, { x: 54, y: 27 }, { x: 33, y: 33 }];
  stars.forEach((s, i) => {
    if (i !== 2) pen.line([s, MID], 0.2 + wave(pen.t, 5, -i / 5) * 0.6);
    const shine = wave(pen.t, i === 2 ? 2.5 : 5, -i / 5);
    pen.glow(s.x, s.y, (i === 2 ? 9 : 5) + shine * 4, 0.35 + shine * 0.6);
    pen.dot(s.x, s.y, i === 2 ? 2 : 1.4, 0.6 + shine * 0.4);
  });
};

/** Terminals: a prompt where a command types itself, gets its answer, and starts again. */
const terminals: Scene = (pen) => {
  const k = loop(pen.t, 5);
  const show = Math.min(1, (1 - k) * 12);
  const prompt = (y: number, alpha: number) => pen.line([{ x: 9, y: y - 3 }, { x: 12, y }, { x: 9, y: y + 3 }], alpha, 1.5);
  const typed = Math.floor(clamp(k / 0.4) * 8);
  prompt(10, show);
  for (const i of range(typed)) pen.box(17 + i * 4, 9, 3, 2, show * 0.8, true);
  [26, 18].forEach((long, i) => {
    if (k > 0.5 + i * 0.1) pen.box(9, 17 + i * 6, long, 2, show * 0.4, true);
  });
  const answered = k > 0.72;
  if (answered) prompt(32, show);
  if (k < 0.4 || pen.t % 1 < 0.5) pen.box(answered ? 17 : 17 + typed * 4, answered ? 28 : 6, 3, 8, show * 0.95, true);
};

/** Observe: a radar. The arm goes round, and what it finds glows for a while. */
const observe: Scene = (pen) => {
  const arm = loop(pen.t, 5) * TAU;
  for (const r of [6, 11.5, 17]) pen.ring(MID.x, MID.y, r, r === 17 ? 0.6 : 0.3);
  for (const i of range(14)) {
    const a = arm - i * 0.06;
    pen.line([MID, { x: MID.x + Math.cos(a) * 17, y: MID.y + Math.sin(a) * 17 }], 0.8 * (1 - i / 14) ** 2, 1.2);
  }
  for (const [a, r] of [[0.6, 12], [2.3, 8], [3.7, 14], [5.2, 10]] as const) {
    const found = Math.max(0, 1 - ((arm - a + TAU) % TAU) / 4);
    const p = { x: MID.x + Math.cos(a) * r, y: MID.y + Math.sin(a) * r };
    pen.glow(p.x, p.y, 6, found);
    pen.dot(p.x, p.y, 1.4, found);
  }
};

/** Work items: a board with three columns, and a card that moves from the first to the last. */
const workItems: Scene = (pen) => {
  for (const c of range(3)) pen.box(6 + c * 18, 4, 15, 31, 0.3);
  for (const [c, y] of [[0, 15], [0, 23], [1, 15], [2, 15]] as const) pen.box(8 + c * 18, y, 12, 5, 0.3, true);
  const k = loop(pen.t, 6);
  const show = inOut(k);
  const x = 8 + 18 * (ease((k - 0.2) / 0.2) + ease((k - 0.6) / 0.2));
  pen.glow(x + 6, 9.5, 10 + wave(pen.t, 2) * 3, show * 0.6);
  pen.box(x, 7, 12, 5, show * 0.95, true);
};

/** Run: a play button with the progress of a run going round it. */
const run: Scene = (pen) => {
  const turn = loop(pen.t, 3) * TAU;
  const beat = wave(pen.t, 3);
  pen.ring(MID.x, MID.y, 15, 0.3);
  for (const i of range(10)) pen.ring(MID.x, MID.y, 15, ((i + 1) / 10) * 0.9, turn - 1.8 + i * 0.18, turn - 1.62 + i * 0.18);
  const head = { x: MID.x + Math.cos(turn) * 15, y: MID.y + Math.sin(turn) * 15 };
  pen.glow(head.x, head.y, 7, 0.9);
  pen.dot(head.x, head.y, 1.5, 1);
  pen.glow(MID.x, MID.y, 13, 0.2 + beat * 0.3);
  pen.line([{ x: 29, y: 14 }, { x: 38, y: 20 }, { x: 29, y: 26 }, { x: 29, y: 14 }, { x: 38, y: 20 }], 0.95, 1.5);
};

/** Git: a branch leaves the trunk and comes back, and lights follow both. */
const git: Scene = (pen) => {
  const trunk = (k: number): Point => ({ x: 4 + k * 56, y: 28 });
  const branch = (k: number): Point => ({ x: 4 + k * 56, y: 28 - 17 * ease((k - 0.18) / 0.2) + 17 * ease((k - 0.62) / 0.2) });
  pen.line(sampled(trunk), 0.5);
  pen.line(sampled(branch), 0.5);
  light(pen, trunk, loop(pen.t, 5, 0.5));
  light(pen, branch, loop(pen.t, 5));
  for (const [x, y] of [[13, 28], [33, 28], [52, 28], [27, 11], [38, 11]] as const) {
    pen.dot(x, y, 2, 0.9);
    pen.ring(x, y, 3.5, 0.6);
  }
};

/** Integrate: three streams join and go on as one. */
const integrate: Scene = (pen) => {
  for (const i of range(3)) {
    const path = (k: number): Point => ({ x: 5 + k * 54, y: 20 + (i - 1) * 13 * (1 - ease(k / 0.6)) });
    pen.line(sampled(path), 0.4);
    light(pen, path, loop(pen.t, 4, i / 3));
  }
  const beat = wave(pen.t, 4 / 3);
  pen.glow(38, 20, 7 + beat * 4, 0.7);
  pen.ring(38, 20, 4, 0.8);
};

/** Scorecard: bars that rise and settle. */
const scorecard: Scene = (pen) => {
  for (const i of range(6)) {
    const height = 6 + (0.35 + pick(i + 1) * 0.65) * 22 * (0.55 + 0.45 * wave(pen.t, 5, -i / 6));
    const x = 9 + i * 8;
    pen.box(x, 35 - height, 5, height, 0.4, true);
    pen.box(x, 34 - height, 5, 1.5, 1, true);
  }
  pen.line([{ x: 6, y: 36 }, { x: 58, y: 36 }], 0.5);
};

/** Plan: tasks on a schedule that fill up as the present passes. */
const plan: Scene = (pen) => {
  const k = loop(pen.t, 7);
  const show = inOut(k);
  const now = 6 + k * 52;
  for (const [i, x, long] of [[0, 7, 20], [1, 18, 24], [2, 36, 20]] as const) {
    const y = 7 + i * 10;
    pen.box(x, y, long, 5, 0.5);
    pen.box(x, y, long * clamp((now - x) / long), 5, show * 0.75, true);
  }
  pen.line([{ x: now, y: 3 }, { x: now, y: 37 }], show * 0.9);
  pen.glow(now, 3, 6, show * 0.8);
};

/** Pull requests: a change leaves its branch, comes down to the base line, and is taken in there. */
const pullRequests: Scene = (pen) => {
  const k = loop(pen.t, 4.5);
  const change = (d: number): Point => ({ x: 10 + d * 38, y: 10 + 20 * ease((d - 0.45) / 0.55) });
  pen.line([{ x: 6, y: 30 }, { x: 58, y: 30 }], 0.5);
  pen.line(sampled(change), 0.5);
  pen.dot(10, 10, 2, 0.9);
  pen.ring(10, 10, 4, 0.7);
  if (k < 0.7) light(pen, change, k / 0.7);
  const taken = clamp((k - 0.62) / 0.38);
  pen.glow(48, 30, 11, taken && (1 - taken) * 0.9);
  pen.ring(48, 30, 3 + taken * 6, taken ? (1 - taken) * 0.9 : 0);
  pen.ring(48, 30, 3, 0.8);
};

/** Worktrees: a small tree that sways, with lights at the ends of its branches. */
const worktrees: Scene = (pen) => {
  const grow = (from: Point, angle: number, long: number, depth: number, seed: number) => {
    const lean = angle + Math.sin((pen.t / 5) * TAU + depth) * 0.06;
    const to = { x: from.x + Math.cos(lean) * long, y: from.y + Math.sin(lean) * long };
    pen.line([from, to], 0.45 + depth * 0.12, 0.8 + depth * 0.4);
    if (!depth) {
      const shine = wave(pen.t, 4, pick(seed));
      pen.glow(to.x, to.y, 5, 0.3 + shine * 0.6);
      pen.dot(to.x, to.y, 1.1, 0.5 + shine * 0.5);
      return;
    }
    grow(to, angle - 0.55, long * 0.78, depth - 1, seed * 2 + 1);
    grow(to, angle + 0.55, long * 0.78, depth - 1, seed * 2 + 2);
  };
  grow({ x: MID.x, y: 37 }, -Math.PI / 2, 11.5, 3, 1);
};

/** Landings: a light comes down, touches the ground, and the ground answers. */
const landings: Scene = (pen) => {
  const k = loop(pen.t, 3.6);
  pen.line([{ x: 8, y: 31 }, { x: 56, y: 31 }], 0.5);
  if (k < 0.55) {
    const y = 4 + (k / 0.55) ** 1.6 * 27;
    for (const i of range(6)) pen.line([{ x: MID.x, y: Math.max(2, y - 14 + i * 2.3) }, { x: MID.x, y: Math.max(2, y - 11.7 + i * 2.3) }], Math.min(1, k * 8) * ((i + 1) / 6), 1.5);
    pen.glow(MID.x, y, 8, Math.min(1, k * 8));
    pen.dot(MID.x, y, 1.8, Math.min(1, k * 8));
    return;
  }
  const open = (k - 0.55) / 0.45;
  pen.glow(MID.x, 31, 10, (1 - open) * 0.9);
  for (const far of [1, 0.55]) {
    pen.line(range(25).map((i) => ({ x: MID.x + Math.cos((i / 24) * TAU) * open * 24 * far, y: 31 + Math.sin((i / 24) * TAU) * open * 6 * far })), (1 - open) * 0.9);
  }
};

/** Bench: two runners on the same course. Now one is first, now the other. */
const bench: Scene = (pen) => {
  const race = Math.floor(pen.t / 4.5);
  const k = loop(pen.t, 4.5);
  const show = inOut(k);
  for (const i of range(6)) pen.box(54 + (i % 2) * 2, 8 + i * 4, 2, 4, 0.6, true);
  for (const i of range(2)) {
    const y = 14 + i * 12;
    const there = ease(k * (race % 2 === i ? 1.35 : 1.12));
    pen.line([{ x: 8, y }, { x: 53, y }], 0.3);
    pen.line([{ x: 8, y }, { x: 8 + there * 45, y }], show * 0.8, 2);
    pen.glow(8 + there * 45, y, 7, show * 0.9);
    pen.dot(8 + there * 45, y, 1.7, show);
  }
};

/** Loops: a light goes round and round, each round closer to the goal in the middle, which then lights up. */
const loops: Scene = (pen) => {
  const turns = 3;
  const at = (k: number): Point => {
    const a = -Math.PI / 2 + k * turns * TAU;
    const r = 1 - 0.82 * k;
    return { x: MID.x + Math.cos(a) * 27 * r, y: MID.y + Math.sin(a) * 16 * r };
  };
  for (const i of range(turns * 24)) pen.line([at(i / (turns * 24)), at((i + 1) / (turns * 24))], 0.18 + (i / (turns * 24)) * 0.25);
  const k = loop(pen.t, 7);
  const there = Math.min(1, k / 0.82);
  light(pen, at, ease(there), 0.12);
  const lit = k > 0.8 ? inOut((k - 0.8) / 0.2) : 0;
  pen.glow(MID.x, MID.y, 12, lit);
  pen.dot(MID.x, MID.y, 2 + lit, 0.5 + lit * 0.5);
};

/** Territory: the contour lines of two hills whose shapes slowly change. */
const territory: Scene = (pen) => {
  for (const [x, y, rings, seed] of [[23, 21, 4, 1], [48, 16, 3, 4]] as const) {
    for (const k of range(rings)) {
      const shape = range(33).map((i) => {
        const a = (i / 32) * TAU;
        const rough = 1 + 0.14 * Math.sin(a * 3 + seed + (pen.t / 6) * TAU) + 0.07 * Math.sin(a * 2 - (pen.t / 9) * TAU);
        const r = (3 + k * 3.6) * rough;
        return { x: x + Math.cos(a) * r * 1.15, y: y + Math.sin(a) * r };
      });
      pen.line(shape, 0.3 + 0.65 * wave(pen.t, 4, -k / rings));
    }
    pen.dot(x, y, 1.2, 0.8);
  }
};

/** Sentinel: a radar sweep; what it passes lights up and slowly fades. */
const sentinel: Scene = (pen) => {
  const r = 17;
  const turn = loop(pen.t, 5);
  const on = (k: number, d: number): Point => ({ x: MID.x + Math.cos(k * TAU) * d, y: MID.y + Math.sin(k * TAU) * d });
  for (const ring of [r, r * 0.62]) pen.line(range(41).map((i) => on(i / 40, ring)), 0.3);
  // The trail behind the hand, fainter the older it is.
  for (const i of range(8)) pen.line([MID, on(turn - i * 0.014, r)], 0.95 * (1 - i / 8) ** 2);
  for (const [k, d] of [[0.12, 0.7], [0.45, 0.45], [0.78, 0.82]] as const) {
    const lit = (1 - ((turn - k + 1) % 1)) ** 2;
    const p = on(k, r * d);
    pen.glow(p.x, p.y, 7, lit * 0.9);
    pen.dot(p.x, p.y, 1.5, 0.25 + lit * 0.75);
  }
  pen.dot(MID.x, MID.y, 1.3, 0.9);
};

/** CLIs: three prompts, each with a meter beside it that slowly fills and is reset, at its own pace. */
const clis: Scene = (pen) => {
  for (const [i, seconds] of [[0, 7], [1, 11], [2, 5]] as const) {
    const y = 9 + i * 10;
    // The prompt: a chevron and a blinking cursor.
    pen.line([{ x: 8, y: y - 2 }, { x: 11, y: y + 1 }, { x: 8, y: y + 4 }], 0.75);
    pen.box(14, y, 3, 2, 0.35 + 0.55 * wave(pen.t, 1.2, i / 3), true);
    const k = loop(pen.t, seconds, i * 0.3);
    const filled = ease(k / 0.9) * 32 * (1 - ease((k - 0.9) / 0.1));
    pen.box(22, y - 1, 34, 4, 0.3);
    pen.box(22, y - 1, filled, 4, 0.55, true);
    pen.glow(22 + filled, y + 1, 6, 0.6 * inOut(k));
  }
};

/** A page of the user's: three panels come in one after the other, stay, and go again. */
const ownPage: Scene = (pen) => {
  const k = loop(pen.t, 7);
  pen.box(6, 4, 52, 32, 0.3);
  const panels = [[10, 8, 14, 24, 0.05], [28, 8, 26, 14, 0.2], [28, 26, 26, 6, 0.35]] as const;
  for (const [x, y, w, h, at] of panels) {
    const show = ease((k - at) / 0.12) * (1 - ease((k - 0.85) / 0.12));
    const lit = Math.max(0, 1 - Math.abs(k - at - 0.12) / 0.12);
    pen.box(x, y + (1 - show) * 3, w, h, show * (0.35 + lit * 0.4), true);
    pen.box(x, y + (1 - show) * 3, w, h, 0.15 + show * 0.65);
    pen.glow(x + w / 2, y + h / 2, 8, lit * show * 0.7);
  }
};

/** Sessions has an animation that follows its agents instead (`minds.ts`). */
export type EmblemTab = Exclude<Tab, 'sessions'> | 'own-page';

/** One emblem for every other page. A page without one would not compile. */
export const EMBLEMS: Record<EmblemTab, Scene> = {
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
  sentinel,
  clis, // ST-09
  loops, // PL-22
  'own-page': ownPage, // PL-19
};
