import { useEffect, useMemo, useRef, type RefObject } from 'react';
import type { GraphRow } from '../../lib/git-graph.ts';
import { climbed, pointOn, strandsOf } from '../../lib/graph-lights.ts';

/** Slow on purpose: something to notice, not something to watch. */
const PIXELS_PER_SECOND = 38;
const GAP = 460;
const TAIL = 84;
const SEGMENTS = 28;
/** The soft glow around a light. */
const GLOW = 13;
/** Room left and right of the lanes, so a glow on the outer ones is not cut off. */
const EDGE = 10;
/** After reaching a branch tip a light opens into a faint ring over this many pixels of travel. */
const BLOOM = 46;
const BREATH_MS = 4800;
/** 30 frames a second is smooth at this speed and half the work. */
const FRAME_MS = 1000 / 30 - 2;

const STILL = '(prefers-reduced-motion: reduce)';

/**
 * HI-12: soft lights that climb the branches towards the newest commits, and a slow glow around HEAD, for as long as
 * the graph is on screen. One canvas over the visible part of the graph; it draws nothing while the window is hidden,
 * under reduced motion, or when paused. It is decoration only: nothing is said by it alone.
 */
export function GraphLights({ rows, head, scroller, rowHeight, laneWidth, width, playing }: {
  rows: GraphRow[];
  /** The row of HEAD, if it is in the graph. */
  head: number | undefined;
  scroller: RefObject<HTMLDivElement | null>;
  rowHeight: number;
  laneWidth: number;
  /** Lanes in the graph. */
  width: number;
  playing: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const strands = useMemo(() => strandsOf(rows), [rows]);

  useEffect(() => {
    const canvas = ref.current;
    const box = scroller.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !box || !ctx) return;
    const style = getComputedStyle(document.documentElement);
    const soft = style.getPropertyValue('--accent-soft').trim();
    const ink = style.getPropertyValue('--ink').trim();
    const still = window.matchMedia(STILL);
    const half = rowHeight / 2;
    const total = rows.length * rowHeight;
    const w = width * laneWidth + EDGE * 2;
    let h = 0;
    // The glow is drawn once and stamped; a gradient per light and frame would cost far more.
    const glow = document.createElement('canvas');
    glow.width = glow.height = GLOW * 4;
    const g = glow.getContext('2d');
    if (g) {
      const fade = g.createRadialGradient(GLOW * 2, GLOW * 2, 0, GLOW * 2, GLOW * 2, GLOW * 2);
      for (const [stop, alpha] of [[0, 'f2'], [0.25, '99'], [0.6, '33'], [1, '00']] as const) fade.addColorStop(stop, `${soft}${alpha}`);
      g.fillStyle = fade;
      g.fillRect(0, 0, glow.width, glow.height);
    }
    const stamp = (x: number, y: number, r: number, alpha: number) => {
      ctx.globalAlpha = alpha;
      ctx.drawImage(glow, x - r, y - r, r * 2, r * 2);
    };

    const size = () => {
      const scale = window.devicePixelRatio || 1;
      h = Math.min(total, box.clientHeight);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      ctx.setTransform(canvas.width / Math.max(1, w), 0, 0, canvas.height / Math.max(1, h), EDGE * scale, 0);
    };
    const disc = (x: number, y: number, r: number, fill: string, alpha: number) => {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    };
    const ring = (x: number, y: number, r: number, alpha: number) => {
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = soft;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.stroke();
    };

    const draw = (now: number) => {
      const top = box.scrollTop;
      ctx.clearRect(-EDGE, 0, w, h);
      if (head !== undefined) {
        const y = head * rowHeight + half - top;
        if (y > -20 && y < h + 20) {
          const breath = (1 - Math.cos((now / BREATH_MS) * Math.PI * 2)) / 2;
          const x = rows[head]!.lane * laneWidth + laneWidth / 2;
          stamp(x, y, 13 + breath * 5, 0.25 + breath * 0.4);
          ring(x, y, 7 + breath * 1.5, 0.35 + breath * 0.4);
        }
      }
      strands.forEach((strand, n) => {
        const startY = strand.row * rowHeight + half;
        const length = (strand.lanes.length - 1) * half;
        if (startY > top + h + TAIL || startY + length < top - TAIL) return;
        // The golden ratio spreads the starting points evenly, however many strands there are.
        for (const s of climbed(length, (now / 1000) * PIXELS_PER_SECOND, GAP, (n * 0.618034) % 1, TAIL)) {
          const y = startY + length - s - top;
          if (y > h + TAIL || y < -TAIL * 2) continue;
          const at = (climbedBy: number) => {
            const p = pointOn(strand, (length - climbedBy) / half, rowHeight, laneWidth);
            return { x: p.x, y: p.y - top };
          };
          // A light comes up out of its start rather than popping in.
          const rise = Math.min(1, s / 40);
          ctx.strokeStyle = soft;
          for (let i = 0; i < SEGMENTS; i++) {
            const back = s - TAIL + (TAIL * i) / SEGMENTS;
            const front = back + TAIL / SEGMENTS;
            if (front <= 0 || back >= length) continue;
            const a = at(Math.max(0, back));
            const b = at(Math.min(length, front));
            const near = (i + 1) / SEGMENTS;
            ctx.globalAlpha = rise * near * near;
            ctx.lineWidth = 1.5 + near * 1.5;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }
          if (s <= length) {
            const p = at(s);
            stamp(p.x, p.y, GLOW, rise * 0.9);
            disc(p.x, p.y, 2.25, ink, rise);
          } else if (strand.tip && s < length + BLOOM) {
            const p = at(length);
            const open = (s - length) / BLOOM;
            ring(p.x, p.y, 5 + open * 8, (1 - open) * 0.6);
          }
        }
      });
      ctx.globalAlpha = 1;
    };

    let frame = 0;
    let last = 0;
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      if (now - last < FRAME_MS) return;
      last = now;
      draw(now);
    };
    const start = () => {
      cancelAnimationFrame(frame);
      const moving = playing && !still.matches;
      canvas.dataset.moving = String(moving);
      if (moving) frame = requestAnimationFrame(tick);
      else ctx.clearRect(-EDGE, 0, w, h);
    };
    size();
    start();
    const observer = new ResizeObserver(size);
    observer.observe(box);
    still.addEventListener('change', start);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      still.removeEventListener('change', start);
    };
  }, [strands, rows, head, scroller, rowHeight, laneWidth, width, playing]);

  return (
    <div aria-hidden="true" className="pointer-events-none sticky top-0 z-10 h-0">
      <canvas ref={ref} data-testid="graph-lights" className="absolute top-0" style={{ left: 14 - EDGE }} />
    </div>
  );
}
