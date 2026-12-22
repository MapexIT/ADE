import type { Session } from '@ade/contracts';
import { cx, palette } from '@ade/ui';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useAnimations } from '../../lib/animations.ts';
import { breath, emptyOrb, grownScale, isLively, ORB_LABEL, orbMode, pulseShape, stepOrb, type OrbMode, type OrbState } from '../../lib/orb.ts';
import { listenOrb } from '../../lib/orb-feed.ts';
import { useStore } from '../../lib/store.ts';

const TAU = Math.PI * 2;
const STILL = '(prefers-reduced-motion: reduce)';

/** Follows the system setting live (Motion's hook reads it once). */
function useReducedMotionLive(): boolean {
  return useSyncExternalStore(
    (change) => {
      const q = window.matchMedia(STILL);
      q.addEventListener('change', change);
      return () => q.removeEventListener('change', change);
    },
    () => window.matchMedia(STILL).matches,
  );
}
/** Frames while little changes are drawn at half rate; slow breathing looks the same and costs half. */
const CALM_FRAME_MS = 1000 / 30 - 2;
const MEMBRANE_POINTS = 48;

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const ACCENT = rgb(palette.accent);
const SOFT = rgb(palette.accentSoft);
const WHITE = rgb(palette.white);
const LINE = rgb(palette.lineStrong);
const rgba = ([r, g, b]: readonly number[], a: number) => `rgba(${r},${g},${b},${Math.max(0, Math.min(1, a)).toFixed(3)})`;

/** What a still orb (reduced motion, or animations off) shows for each mode. */
function stillState(mode: OrbMode): OrbState {
  const s = emptyOrb();
  s.level = mode === 'generating' ? 0.55 : mode === 'starting' ? 0.2 : 0;
  s.hold = mode === 'waiting' ? 1 : 0;
  s.spin = 0.6;
  s.clock = 1.4;
  return s;
}

/**
 * The glow reaches this far beyond the orb (as a multiple of its radius), so it fades out inside the canvas at full
 * energy instead of ending at the canvas edge.
 */
const GLOW_ROOM = 1.2;

/** Where the orb is drawn in the canvas: its centre and radius, in CSS pixels. */
interface Place {
  x: number;
  y: number;
  r: number;
}

/**
 * Where the orb sits in a canvas of `box` pixels at `scale` times its rest diameter `size`. `top-right` keeps its top
 * right corner where it is and grows to the left and down; `right` keeps its right edge and its middle.
 */
function placeOf(box: number, size: number, scale: number, anchor: OrbAnchor): Place {
  const room = (box - (box / GLOW_ROOM)) / 2;
  const d = size * scale;
  const x = box - room - d / 2;
  return { x, y: anchor === 'top-right' ? room + d / 2 : box / 2, r: d / 2 - 0.5 };
}

/** Draws one frame of the orb into a square canvas of `box` CSS pixels. `g` is how far it has grown (0..1). */
function draw(ctx: CanvasRenderingContext2D, box: number, at: Place, s: OrbState, mode: OrbMode) {
  const { x: cx, y: cy, r: R } = at;
  const g = s.grow;
  const lv = s.level;
  const br = breath(s.clock, mode);
  const fade = (mode === 'stopped' ? 0.5 : 1) * (1 - 0.55 * s.dim);
  // Lines get a little heavier as it grows, so the bigger orb reads as more, not as thinner.
  const weight = 1 + 0.45 * g;
  ctx.clearRect(0, 0, box, box);
  ctx.globalAlpha = fade;
  ctx.lineCap = 'round';

  // The halo: a soft violet glow that grows with the energy and, while waiting, holds and breathes slowly.
  // It reaches zero at GLOW_ROOM times the radius, which always lies inside the canvas.
  const halo = ctx.createRadialGradient(cx, cy, R * 0.2, cx, cy, R * GLOW_ROOM);
  const haloA = 0.08 + 0.1 * br + 0.32 * lv + 0.22 * g + s.hold * (0.18 + 0.2 * br);
  halo.addColorStop(0, rgba(ACCENT, haloA));
  halo.addColorStop(0.35, rgba(ACCENT, haloA * 0.6));
  halo.addColorStop(0.7, rgba(ACCENT, haloA * 0.18));
  halo.addColorStop(1, rgba(ACCENT, 0));
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, box, box);

  // Impulses: rings that leave the core and fade at the edge; a tool call's is thin, white and quick.
  for (const p of s.pulses) {
    const { at, alpha } = pulseShape(p);
    if (alpha <= 0.004) continue;
    const r = R * (0.3 + 0.66 * at);
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, TAU);
    ctx.lineWidth = (p.sharp ? 0.9 : 0.6 + 1.1 * (1 - at)) * weight;
    ctx.strokeStyle = rgba(p.sharp ? WHITE : SOFT, alpha * (p.sharp ? 0.95 : 0.75) * (1 + 0.3 * g));
    ctx.stroke();
  }

  // The rings. Outer: a faint full circle with two bright arcs. Middle: three short arcs turning the other way.
  // Inner: a fine dotted circle. Their brightness follows the energy, their turning the integrated spin.
  const outer = R * 0.9;
  ctx.lineWidth = 0.75 * weight;
  ctx.strokeStyle = rgba(LINE, 0.55);
  ctx.beginPath();
  ctx.arc(cx, cy, outer, 0, TAU);
  ctx.stroke();
  ctx.lineWidth = 1.1 * weight;
  ctx.strokeStyle = rgba(SOFT, 0.45 + 0.45 * lv + 0.25 * s.hold + 0.2 * g);
  for (const k of [0, Math.PI]) {
    const a = s.spin + k;
    ctx.beginPath();
    ctx.arc(cx, cy, outer, a, a + 0.75 + 0.5 * lv);
    ctx.stroke();
  }
  const middle = R * 0.7;
  ctx.lineWidth = 1 * weight;
  ctx.strokeStyle = rgba(ACCENT, 0.55 + 0.4 * lv + 0.2 * g);
  for (let i = 0; i < 3; i++) {
    const a = -s.spin * 1.6 + (i * TAU) / 3;
    ctx.beginPath();
    ctx.arc(cx, cy, middle, a, a + 0.45 + 0.35 * lv);
    ctx.stroke();
  }
  const inner = R * 0.52;
  ctx.lineWidth = 0.7 * weight;
  ctx.setLineDash([0.6 * weight, 2.4 * weight]);
  ctx.lineDashOffset = -s.spin * inner * 0.8;
  ctx.strokeStyle = rgba(SOFT, 0.3 + 0.35 * lv);
  ctx.beginPath();
  ctx.arc(cx, cy, inner, 0, TAU);
  ctx.stroke();
  ctx.setLineDash([]);

  // The membrane: a soft closed line round the core that ripples like a liquid surface, more the more energy.
  const t = s.clock;
  const base = R * (0.36 + 0.06 * lv + 0.03 * br);
  const amp = 0.02 + 0.065 * lv + 0.02 * s.hold * br;
  ctx.beginPath();
  for (let i = 0; i <= MEMBRANE_POINTS; i++) {
    const a = (i / MEMBRANE_POINTS) * TAU;
    const wobble = Math.sin(3 * a + t * 1.3 + s.spin) * 0.55 + Math.sin(4 * a - t * 1.7) * 0.25 + Math.sin(2 * a + t * 0.7) * 0.2;
    const r = base * (1 + amp * wobble);
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = rgba(ACCENT, 0.1 + 0.18 * lv);
  ctx.fill();
  ctx.lineWidth = 0.8 * weight;
  ctx.strokeStyle = rgba(SOFT, 0.35 + 0.45 * lv + 0.2 * g);
  ctx.stroke();

  // The core: white at the heart, violet at the rim; it swells with the energy and breathes at rest.
  const coreR = R * (0.26 + 0.05 * br + 0.13 * lv + 0.04 * s.hold * br);
  const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreR);
  core.addColorStop(0, rgba(WHITE, 0.55 + 0.45 * lv + 0.3 * g));
  core.addColorStop(0.3, rgba(SOFT, 0.75 + 0.25 * lv + 0.2 * g));
  core.addColorStop(0.7, rgba(ACCENT, 0.45 + 0.3 * lv + 0.25 * g));
  core.addColorStop(1, rgba(ACCENT, 0));
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(cx, cy, coreR, 0, TAU);
  ctx.fill();
  ctx.globalAlpha = 1;
}

/**
 * WA-08: the agent orb in the session header. A round core with thin rings and impulses travelling out, driven by what
 * the agent streams: characters a second set its energy, each tool call or command sends a sharp pulse, waiting for you
 * holds a slow glow, a failure dims it briefly. At rest it breathes and its rings turn slowly. One animation frame loop
 * per orb, outside React, paused while the window or the orb is hidden; still under reduced motion or with page
 * animations off, when only its brightness changes with the state. Says its state in words.
 */
export type OrbAnchor = 'top-right' | 'right';

export function AgentOrb({ session, size = 36, grow = 1, anchor = 'right', className }: {
  session: Session;
  /** The orb's diameter at rest; the layout gets exactly this square. */
  size?: number;
  /** While generating it grows to this many times `size`, into a canvas that overhangs its square (never in layout). */
  grow?: number;
  anchor?: OrbAnchor;
  className?: string;
}) {
  const mode = useStore((s) => orbMode(session.state, s.activity[session.id]?.phase ?? null, !!s.views[session.id]?.reasoningRunId, !!s.connecting[session.id]));
  const reduced = useReducedMotionLive();
  const animationsOn = useAnimations((a) => a.on);
  const still = !!reduced || !animationsOn;
  const ref = useRef<HTMLCanvasElement>(null);
  // The canvas holds the fully grown orb and its glow; `size` is what the layout gets. Still, it never grows.
  const most = still ? 1 : Math.max(1, grow);
  const box = Math.ceil(size * most * GLOW_ROOM);
  const room = (box - box / GLOW_ROOM) / 2;
  // Read by the loop every frame, so a new mode needs no new loop.
  const modeRef = useRef(mode);
  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const fit = () => {
      const scale = Math.max(2, window.devicePixelRatio || 1);
      const px = Math.round(box * scale);
      if (canvas.width !== px) {
        canvas.width = canvas.height = px;
      }
      ctx.setTransform(px / box, 0, 0, px / box, 0, 0);
    };
    fit();
    canvas.dataset.moving = String(!still);
    canvas.dataset.grown = 'false';
    if (still) {
      draw(ctx, box, placeOf(box, size, 1, anchor), stillState(modeRef.current), modeRef.current);
      return;
    }
    const listener = listenOrb(session.id);
    let state = emptyOrb();
    let frame = 0;
    let last = 0;
    let drawn = 0;
    let seen = true;
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      const dt = last ? (now - last) / 1000 : 0;
      last = now;
      state = stepOrb(state, listener.drain(), modeRef.current, dt);
      // Said on the element only when it crosses half way, so tests and tools can see it without a write per frame.
      const grown = String(state.grow > 0.5);
      if (canvas.dataset.grown !== grown) canvas.dataset.grown = grown;
      // Steps every frame so the signal stays exact; draws at half rate while calm.
      if (!isLively(state) && now - drawn < CALM_FRAME_MS) return;
      drawn = now;
      fit();
      draw(ctx, box, placeOf(box, size, grownScale(state.grow, most), anchor), state, modeRef.current);
    };
    const run = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      if (!seen || document.visibilityState !== 'visible') return;
      // Wakes calm: what streamed while hidden is not replayed as one burst.
      listener.drain();
      last = 0;
      frame = requestAnimationFrame(tick);
    };
    const observer = new IntersectionObserver((entries) => {
      seen = entries.some((e) => e.isIntersecting);
      run();
    });
    observer.observe(canvas);
    document.addEventListener('visibilitychange', run);
    run();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener('visibilitychange', run);
      listener.stop();
    };
  }, [session.id, still, box, size, most, anchor]);

  // Still: one frame per mode, and the change shown by a short fade of its brightness.
  useEffect(() => {
    if (!still) return;
    const ctx = ref.current?.getContext('2d');
    if (ctx) draw(ctx, box, placeOf(box, size, 1, anchor), stillState(mode), mode);
  }, [still, mode, box, size, anchor]);

  // The slot is the layout's square; the canvas overhangs it, anchored at its right edge (and top, or middle). It takes
  // no clicks, and is lifted just enough (z-[1], below popovers) that the timeline does not paint over a grown orb
  // reaching below a short header.
  return (
    <span data-testid="agent-orb-slot" className={cx('pointer-events-none relative block shrink-0', className)} style={{ width: size, height: size }}>
      <canvas
        ref={ref}
        role="img"
        aria-label={ORB_LABEL[mode]}
        data-testid="agent-orb"
        data-orb-mode={mode}
        className="pointer-events-none absolute z-[1] transition-opacity duration-200 ease-out"
        style={{ width: box, height: box, right: -room, top: anchor === 'top-right' ? -room : (size - box) / 2, opacity: still ? STILL_OPACITY[mode] : 1 }}
      />
    </span>
  );
}

const STILL_OPACITY: Record<OrbMode, number> = { generating: 1, starting: 0.85, waiting: 0.95, idle: 0.7, stopped: 0.5 };
