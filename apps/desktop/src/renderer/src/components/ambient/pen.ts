/** A point on the canvas, in CSS pixels. */
export interface Point {
  x: number;
  y: number;
}

/** What a scene draws with: the size, the time in seconds, and a few soft strokes in the accent colour. */
export interface Pen {
  w: number;
  h: number;
  t: number;
  line(points: readonly Point[], alpha: number, width?: number): void;
  dot(x: number, y: number, r: number, alpha: number): void;
  ring(x: number, y: number, r: number, alpha: number, from?: number, to?: number): void;
  glow(x: number, y: number, r: number, alpha: number): void;
  box(x: number, y: number, w: number, h: number, alpha: number, fill?: boolean): void;
  /** A light with a fading tail, `at` pixels along a path. */
  comet(path: (d: number) => Point, at: number, tail: number, alpha: number): void;
}

export type Scene = (pen: Pen) => void;

/** The same number between 0 and 1 for the same input, so a scene needs no state: every frame follows from the time. */
export function pick(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

export const wave = (t: number, seconds: number, shift = 0) => (1 - Math.cos((t / seconds + shift) * Math.PI * 2)) / 2;
/** 0 at both ends of a life, 1 in between, so nothing pops in or out. */
export const inOut = (p: number) => Math.min(1, p * 5, (1 - p) * 5);
export const range = (n: number) => Array.from({ length: Math.max(0, Math.floor(n)) }, (_, i) => i);

const GLOW = 24;

export function makePen(ctx: CanvasRenderingContext2D, colours: { soft: string; ink: string }): Pen {
  // The glow is drawn once and stamped; a gradient per light and frame would cost far more.
  const stamp = document.createElement('canvas');
  stamp.width = stamp.height = GLOW * 2;
  const g = stamp.getContext('2d');
  if (g) {
    const fade = g.createRadialGradient(GLOW, GLOW, 0, GLOW, GLOW, GLOW);
    for (const [stop, alpha] of [[0, 'e6'], [0.3, '80'], [0.65, '26'], [1, '00']] as const) fade.addColorStop(stop, `${colours.soft}${alpha}`);
    g.fillStyle = fade;
    g.fillRect(0, 0, stamp.width, stamp.height);
  }
  const pen: Pen = {
    w: 0,
    h: 0,
    t: 0,
    line(points, alpha, width = 1) {
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = colours.soft;
      ctx.lineWidth = width;
      ctx.beginPath();
      points.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.stroke();
    },
    dot(x, y, r, alpha) {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = colours.ink;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    },
    ring(x, y, r, alpha, from = 0, to = Math.PI * 2) {
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = colours.soft;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(x, y, Math.max(0, r), from, to);
      ctx.stroke();
    },
    glow(x, y, r, alpha) {
      ctx.globalAlpha = alpha;
      ctx.drawImage(stamp, x - r, y - r, r * 2, r * 2);
    },
    box(x, y, w, h, alpha, fill = false) {
      ctx.globalAlpha = alpha;
      if (fill) {
        ctx.fillStyle = colours.soft;
        ctx.fillRect(x, y, w, h);
      } else {
        ctx.strokeStyle = colours.soft;
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, y + 0.5, w, h);
      }
    },
    comet(path, at, tail, alpha) {
      const steps = 14;
      for (let i = 0; i < steps; i++) {
        const near = (i + 1) / steps;
        pen.line([path(at - tail + (tail * i) / steps), path(at - tail + (tail * (i + 1)) / steps)], alpha * near * near, 1 + near);
      }
      const p = path(at);
      pen.glow(p.x, p.y, 12, alpha);
      pen.dot(p.x, p.y, 1.6, alpha);
    },
  };
  return pen;
}
