import { Badge, cx } from '@ade/ui';
import type { AgentId } from '@ade/contracts';
import type { ActivityPhase, Lane, LaneMark } from '@ade/session-core';
import { Check, Hand, Repeat2, X, type LucideIcon } from 'lucide-react';
import { memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { agentLabel } from '../../lib/format.ts';
import { sameLane, stopAt, stopText, trackStops, type TrackStop } from '../../lib/fleet.ts';
import { peekTarget } from '../../lib/peek.ts';
import { SessionMarkOf } from '../SessionMark.tsx';
import { Orb, PHASE_STYLE } from './visuals.tsx';
import { Tooltip } from '../Tooltip.tsx';

/**
 * WA-15: one lane of the fleet board. Two rows, 56 px: the label (orb, identity mark, title, agent) and the track,
 * then the status line and the actions. The track is a canvas redrawn when the lane changes (once a second at most
 * between phase changes), with the marks as real buttons on its top edge and one keyboard stop for the whole track:
 * arrow keys walk its parts and marks in time order, and a tooltip says what each is and when.
 */

export const LANE_HEIGHT = 56;
/** The label column, also used by the board's axis row so the time labels line up with the tracks. */
export const LABEL_WIDTH = 280;

export const MARK_ICON: Record<LaneMark['kind'], LucideIcon> = {
  failed: X,
  approval: Hand,
  'turn-end': Check,
  loop: Repeat2,
};

export interface LaneActions {
  onPeek(sessionId: string): void;
  onOpen(sessionId: string): void;
}

/** A compact real button for a lane's second row (24 px, so two rows fit in 56 px). */
export function LaneButton({ children, strong, onClick, label }: { children: ReactNode; strong?: boolean; onClick(): void; label?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className={cx(
        'inline-flex h-6 items-center rounded-[var(--radius-small)] border px-2 text-[12px] transition-colors duration-[var(--motion)] ease-[var(--ease)]',
        strong
          ? 'border-attention-line bg-attention-tint font-semibold text-attention hover:bg-accent-tint'
          : 'border-line bg-surface-raised/40 text-ink-muted hover:border-line-strong hover:text-ink focus-visible:text-ink',
      )}
    >
      {children}
    </button>
  );
}

/** PL-11: the session's identity mark (shape and monogram), so lanes are told apart without colour hue. */
function LaneIdentity({ sessionId }: { sessionId: string }) {
  return <SessionMarkOf sessionId={sessionId} />;
}

function LaneOrb({ phase, quiet }: { phase: ActivityPhase; quiet: boolean }) {
  // WA-09: a quiet agent's light is hollow, as in the team constellations and the agent pulse.
  if (quiet) return <span aria-hidden="true" className="ade-lane-quiet-orb" />;
  return <Orb phase={phase} size={12} />;
}

export const LaneRow = memo(function LaneRow({
  lane,
  from,
  windowMs,
  now,
  actions,
}: {
  lane: Lane;
  from: number;
  windowMs: number;
  now: number;
  actions: LaneActions;
}) {
  const agent = agentLabel(lane.agentId as AgentId) ?? lane.agentId;
  const waiting = lane.group === 'waiting';
  const busy = lane.group === 'working' && lane.phase !== 'idle' && lane.phase !== 'stopped';
  return (
    <section
      aria-label={`${lane.title}, ${agent}, ${lane.status}`}
      className={cx(
        'flex h-[56px] flex-col justify-center gap-0.5 rounded-[var(--radius)] border px-2 transition-colors duration-[var(--motion-slow)] ease-[var(--ease)]',
        waiting ? 'border-attention-line bg-attention-tint' : 'border-line bg-surface',
      )}
    >
      <div className="flex h-6 items-center gap-2">
        <div className="flex shrink-0 items-center gap-2" style={{ width: LABEL_WIDTH - 8 }} {...peekTarget(lane.sessionId)}>
          <LaneOrb phase={lane.phase} quiet={lane.attention === 'quiet'} />
          <LaneIdentity sessionId={lane.sessionId} />
          <Tooltip label={lane.title}><span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-ink">
            {lane.title}
          </span></Tooltip>
          <Badge className="shrink-0">{agent}</Badge>
        </div>
        <LaneTrack lane={lane} from={from} windowMs={windowMs} now={now} busy={busy} onMark={() => actions.onPeek(lane.sessionId)} />
      </div>
      <div className="flex h-6 items-center gap-2 pl-5 text-[12px]">
        <Tooltip label={`${lane.status} · ${lane.meta}`}><span className={cx('min-w-0 flex-1 truncate', waiting ? 'font-semibold text-ink' : 'text-ink-muted')}>
          <span className={cx(waiting ? '' : 'text-ink')}>{lane.status}</span>
          <span> · {lane.meta}</span>
        </span></Tooltip>
        <span className="flex shrink-0 items-center gap-1">
          {waiting ? (
            <LaneButton strong onClick={() => actions.onPeek(lane.sessionId)} label={`Answer ${lane.title}`}>
              Answer
            </LaneButton>
          ) : null}
          <LaneButton onClick={() => actions.onPeek(lane.sessionId)} label={`Peek at ${lane.title}`}>
            Peek
          </LaneButton>
          <LaneButton onClick={() => actions.onOpen(lane.sessionId)} label={`Open ${lane.title}`}>
            Open
          </LaneButton>
        </span>
      </div>
    </section>
  );
}, (a, b) => a.from === b.from && a.windowMs === b.windowMs && a.actions === b.actions && sameLane(a.lane, b.lane));

/** Diagonal stripes for waiting time, the canvas twin of `.ade-stripes`. */
function stripes(ctx: CanvasRenderingContext2D): CanvasPattern | null {
  const tile = document.createElement('canvas');
  tile.width = 8;
  tile.height = 8;
  const t = tile.getContext('2d');
  if (!t) return null;
  t.strokeStyle = 'rgba(0, 0, 0, 0.35)';
  t.lineWidth = 2.8;
  for (const o of [-8, 0, 8]) {
    t.beginPath();
    t.moveTo(o - 1, 9);
    t.lineTo(o + 9, -1);
    t.stroke();
  }
  return ctx.createPattern(tile, 'repeat');
}

const pct = (v: number) => `${Math.min(100, Math.max(0, v * 100))}%`;

function LaneTrack({ lane, from, windowMs, now, busy, onMark }: { lane: Lane; from: number; windowMs: number; now: number; busy: boolean; onMark(): void }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const pattern = useRef<CanvasPattern | null>(null);
  const [width, setWidth] = useState(0);
  const [focused, setFocused] = useState(false);
  const [hover, setHover] = useState<TrackStop | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const tipId = useId();
  const stops = trackStops(lane);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Draw: one rectangle per part (at most 120), waiting time striped. No tween: a track is redrawn as time moves.
  useEffect(() => {
    const c = canvas.current;
    if (!c || !width) return;
    const dpr = window.devicePixelRatio || 1;
    const h = 20;
    if (c.width !== Math.round(width * dpr) || c.height !== Math.round(h * dpr)) {
      c.width = Math.round(width * dpr);
      c.height = Math.round(h * dpr);
    }
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, h);
    pattern.current ??= stripes(ctx);
    for (const p of lane.parts) {
      const x0 = ((p.from - from) / windowMs) * width;
      const x1 = ((p.to - from) / windowMs) * width;
      const w = Math.max(1, x1 - x0);
      const style = PHASE_STYLE[p.phase];
      ctx.fillStyle = style.color;
      ctx.fillRect(x0, 0, w, h);
      if (style.striped && pattern.current) {
        ctx.fillStyle = pattern.current;
        ctx.fillRect(x0, 0, w, h);
      }
    }
  }, [lane.parts, from, windowMs, width]);

  const index = cursor === null ? -1 : Math.min(cursor, stops.length - 1);
  const active: TrackStop | null = hover ?? (focused && index >= 0 ? stops[index]! : null);
  const activeText = active ? stopText(lane, active, now) : null;

  const move = (to: number) => {
    if (!stops.length) return;
    setHover(null);
    setCursor(Math.max(0, Math.min(stops.length - 1, to)));
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = index < 0 ? stops.length - 1 : index;
    if (e.key === 'ArrowLeft') move(at - 1);
    else if (e.key === 'ArrowRight') move(at + 1);
    else if (e.key === 'Home') move(0);
    else if (e.key === 'End') move(stops.length - 1);
    else if ((e.key === 'Enter' || e.key === ' ') && active?.kind === 'mark') onMark();
    else if (e.key === 'Escape') setFocused(false);
    else return;
    e.preventDefault();
  };
  const onPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const el = box.current;
      if (!el || !el.clientWidth) return;
      const r = el.getBoundingClientRect();
      setHover(stopAt(lane, (e.clientX - r.left) / r.width, from, windowMs, 5 / r.width));
    },
    [lane, from, windowMs],
  );

  const last = lane.parts.at(-1);
  const live = busy && last && now - last.to < 1500 ? last : null;
  const activePart = active?.kind === 'part' ? lane.parts[active.index] : null;
  const activeMark = active?.kind === 'mark' ? lane.marks[active.index] : null;
  const activeX = activePart ? ((activePart.from + activePart.to) / 2 - from) / windowMs : activeMark ? (activeMark.at - from) / windowMs : 0;

  return (
    <div
      ref={box}
      tabIndex={0}
      role="group"
      aria-roledescription="time track"
      aria-label={`Phases of ${lane.title}. ${stops.length ? 'Left and right arrows move between parts and marks.' : 'Nothing in this window.'}`}
      aria-describedby={activeText ? tipId : undefined}
      onFocus={() => {
        setFocused(true);
        setCursor((c) => c ?? (stops.length ? stops.length - 1 : null));
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false);
      }}
      onKeyDown={onKeyDown}
      onPointerMove={onPointerMove}
      onPointerLeave={() => setHover(null)}
      className="ade-lane-track relative h-5 min-w-0 flex-1 rounded-[var(--radius-small)] bg-surface-sunken"
    >
      <canvas ref={canvas} aria-hidden="true" className="absolute inset-0 h-5 w-full rounded-[var(--radius-small)]" />
      {live ? <span aria-hidden="true" className="ade-live-edge pointer-events-none absolute inset-y-0 rounded-[var(--radius-small)]" style={{ left: pct((live.from - from) / windowMs), width: pct((live.to - live.from) / windowMs) }} /> : null}
      {activePart ? (
        <span aria-hidden="true" className="ade-lane-active pointer-events-none absolute inset-y-0 rounded-[var(--radius-small)]" style={{ left: pct((activePart.from - from) / windowMs), width: `max(2px, ${pct((activePart.to - activePart.from) / windowMs)})` }} />
      ) : null}
      {lane.earlierMarks ? (
        <span aria-hidden="true" className="pointer-events-none absolute -top-3 left-0 text-[11px] leading-3 text-ink-muted">
          +{lane.earlierMarks} earlier
        </span>
      ) : null}
      {lane.marks.map((m, i) => {
        const Icon = MARK_ICON[m.kind];
        const on = activeMark === m;
        return (
          <button
            key={`${m.at}-${i}`}
            type="button"
            tabIndex={-1}
            aria-label={stopText(lane, { kind: 'mark', index: i, at: m.at }, now)}
            onClick={onMark}
            className={cx('ade-lane-mark absolute -top-1.5 flex size-3 -translate-x-1/2 items-center justify-center rounded-full', on && 'ade-lane-mark-on')}
            style={{ left: pct((m.at - from) / windowMs) }}
          >
            <Icon className="size-2" strokeWidth={3} aria-hidden="true" />
          </button>
        );
      })}
      {activeText ? <TrackTip id={tipId} anchor={box.current} x={activeX} text={activeText} /> : null}
      <span className="sr-only" aria-live="polite">
        {focused && activeText ? activeText : ''}
      </span>
    </div>
  );
}

/** The track's tooltip, in a portal so the scrolling board never clips it. Same look as the app's tooltips. */
function TrackTip({ id, anchor, x, text }: { id: string; anchor: HTMLElement | null; x: number; text: string }) {
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const tip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!anchor) return;
    const r = anchor.getBoundingClientRect();
    const w = tip.current?.offsetWidth ?? 240;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + Math.min(1, Math.max(0, x)) * r.width - w / 2));
    const below = r.bottom + 8;
    const top = below + 40 > window.innerHeight ? r.top - 8 - (tip.current?.offsetHeight ?? 32) : below;
    setPos((p) => (p && p.left === left && p.top === top ? p : { left, top }));
  }, [anchor, x, text]);
  return createPortal(
    <div
      ref={tip}
      id={id}
      role="tooltip"
      className="pointer-events-none fixed z-50 max-w-80 rounded-[var(--radius)] border border-line bg-[var(--surface-glass)] px-3 py-2 text-[12px] text-ink shadow-[var(--shadow-pop)] backdrop-blur-xl"
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}
    >
      {text}
    </div>,
    document.body,
  );
}
