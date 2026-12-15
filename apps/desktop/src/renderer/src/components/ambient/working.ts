import { pick, range, type Point, type Scene } from './pen.ts';

/**
 * An agent works (WA-20): two lights run round the edge of the session, opposite each other, and signals jump between
 * nerve cells down both sides. Only while a turn runs.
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
