import type { Session } from '@ade/contracts';
import type { ActivityPhase } from '@ade/session-core';

/**
 * WA-08: the agent orb in a session's header. Pure: what the orb shows (its mode and the words for it) and the signal
 * envelope that turns bursty streamed text into smooth motion. The canvas loop in `components/session/AgentOrb.tsx`
 * calls `stepOrb` once a frame and draws from the result; nothing here touches the DOM or the store.
 */

/** What the orb shows. `generating` covers every busy phase; a tool call or command shows as a sharper pulse. */
export type OrbMode = 'idle' | 'starting' | 'generating' | 'waiting' | 'stopped';

/** The orb's state in words, for screen readers and tests. The state badge beside it says the same. */
export const ORB_LABEL: Record<OrbMode, string> = {
  idle: 'Agent idle',
  starting: 'Agent starting',
  generating: 'Agent generating',
  waiting: 'Agent waiting for you',
  stopped: 'Agent stopped',
};

/**
 * The mode for a session, from its state, its live phase, whether reasoning agents work for it (GN-01) and whether ADE is
 * connecting to its agent (WA-14).
 */
export function orbMode(state: Session['state'], phase: ActivityPhase | null, reasoning: boolean, connecting = false): OrbMode {
  if (state === 'landed' || state === 'discarded') return 'stopped';
  if (connecting && state !== 'working' && state !== 'waiting-on-user') return 'starting';
  if (state === 'interrupted') return 'stopped';
  if (state === 'waiting-on-user' || phase === 'waiting') return 'waiting';
  if (reasoning) return 'generating';
  if (state === 'starting') return 'starting';
  if (state === 'working') return phase === 'idle' || phase === 'stopped' || phase === 'starting' ? 'starting' : 'generating';
  return 'idle';
}

/** What arrived since the last frame: streamed characters, tool calls or commands that started, and failures. */
export interface OrbInput {
  chars: number;
  tools: number;
  errors: number;
}

/** One ring travelling out from the core. `age` and `life` in seconds; `sharp` for a tool call. */
export interface Pulse {
  age: number;
  life: number;
  strength: number;
  sharp: boolean;
}

export interface OrbState {
  /** Characters a second, estimated with an exponential kernel, so a burst of chunks in one frame does not spike. */
  rate: number;
  /** 0..1, the smoothed energy everything is drawn from, and its velocity (critically damped spring). */
  level: number;
  velocity: number;
  /** 0..1, eased towards 1 while the agent waits for the user. */
  hold: number;
  /** 0..1, set by a failure and fading out. */
  dim: number;
  /** 0..1, how far the orb has grown towards its generating size, and its velocity (a spring, so it never jumps). */
  grow: number;
  growVelocity: number;
  /** Ring rotation in radians; integrated, so a change of speed never makes it jump. */
  spin: number;
  /** Seconds since the start, for breathing. */
  clock: number;
  /** 0..1 towards the next soft pulse. */
  due: number;
  pulses: Pulse[];
}

export const ORB = {
  /** The time constant of the rate estimate (s). */
  RATE_TAU: 0.6,
  /** Characters a second that read as about two thirds of full energy. */
  RATE_REF: 160,
  /** Half-life of the spring that smooths the level (s). */
  LEVEL_HALF_LIFE: 0.22,
  /** While generating, the level never falls below this between bursts. */
  BUSY_FLOOR: 0.16,
  /** Half-life of the waiting glow coming and going, and of a failure's dimming (s). */
  HOLD_HALF_LIFE: 0.35,
  DIM_HALF_LIFE: 0.45,
  /** Ring speed in radians a second at rest and at full energy. */
  SPIN_REST: 0.12,
  SPIN_FULL: 1.5,
  /** While grown, the rings turn up to this much faster and pulses come this much more often. */
  GROWN_SPIN_BOOST: 0.6,
  GROWN_PULSE_BOOST: 0.5,
  /** Half-life of growing and shrinking back (s). */
  GROW_HALF_LIFE: 0.32,
  /** How far it grows while generating at rest energy, and at full energy. */
  GROW_MIN: 0.8,
  /** Soft pulses a second at rest (a faint one now and then) and at full energy. */
  PULSES_REST: 0.22,
  PULSES_FULL: 2.6,
  SOFT_LIFE: 1.9,
  SHARP_LIFE: 0.95,
  MAX_PULSES: 10,
  /** A frame longer than this (a paused or busy window) is taken as this long, so nothing leaps. */
  MAX_DT: 1 / 15,
} as const;

export function emptyOrb(): OrbState {
  return { rate: 0, level: 0, velocity: 0, hold: 0, dim: 0, grow: 0, growVelocity: 0, spin: 0, clock: 0, due: 0.6, pulses: [] };
}

/** Energy 0..1 for a rate of characters a second. Saturates softly, never reaches 1. */
export function energyOf(rate: number): number {
  return 1 - Math.exp(-Math.max(0, rate) / ORB.RATE_REF);
}

/**
 * One step of a critically damped spring towards `target`, frame-rate independent (the closed form, so a long frame
 * neither overshoots nor explodes). Returns the new value and velocity.
 */
export function spring(x: number, v: number, target: number, halfLife: number, dt: number): [number, number] {
  const y = (4 * Math.LN2) / Math.max(1e-4, halfLife) / 2;
  const j0 = x - target;
  const j1 = v + j0 * y;
  const e = Math.exp(-y * dt);
  return [e * (j0 + j1 * dt) + target, e * (v - j1 * y * dt)];
}

const clampedOf = (x: number) => Math.min(1, Math.max(0, x));

/** The orb's drawn size as a multiple of its rest size: 1 at rest, `max` fully grown. */
export function grownScale(grow: number, max: number): number {
  return 1 + (Math.max(1, max) - 1) * clampedOf(grow);
}

/** Moves `x` towards `target` with an exponential ease of the given half-life. */
export function ease(x: number, target: number, halfLife: number, dt: number): number {
  return target + (x - target) * Math.pow(0.5, dt / Math.max(1e-4, halfLife));
}

/** The level the orb aims for in a mode, given the energy of the stream. */
export function targetLevel(mode: OrbMode, energy: number): number {
  if (mode === 'generating') return Math.max(ORB.BUSY_FLOOR, energy);
  if (mode === 'starting') return Math.max(0.1, energy);
  // Waiting, idle and stopped: a late chunk may still show, but the orb settles to rest.
  return energy * 0.5;
}

/**
 * Advances the orb by `dt` seconds. Pure: returns a new state. Pulses: soft ones at a rate that follows the level, a
 * sharp one for each tool call or command, none while stopped. The input counts what arrived since the last step.
 */
export function stepOrb(prev: OrbState, input: OrbInput, mode: OrbMode, dtRaw: number): OrbState {
  const dt = Math.min(ORB.MAX_DT, Math.max(0, dtRaw));
  // Exponential kernel: each character adds 1/tau to the rate, which then decays with tau.
  const decay = Math.exp(-dt / ORB.RATE_TAU);
  const rate = prev.rate * decay + Math.max(0, input.chars) / ORB.RATE_TAU;
  const target = targetLevel(mode, energyOf(rate));
  const [level, velocity] = spring(prev.level, prev.velocity, target, ORB.LEVEL_HALF_LIFE, dt);
  const clamped = Math.min(1, Math.max(0, level));
  const hold = ease(prev.hold, mode === 'waiting' ? 1 : 0, ORB.HOLD_HALF_LIFE, dt);
  const dim = input.errors > 0 ? 1 : ease(prev.dim, 0, ORB.DIM_HALF_LIFE, dt);
  // Grows while generating, a little more the more it streams; back to rest when the turn ends.
  const growTarget = mode === 'generating' ? ORB.GROW_MIN + (1 - ORB.GROW_MIN) * clampedOf(target) : 0;
  const [grownRaw, growVelocity] = spring(prev.grow, prev.growVelocity, growTarget, ORB.GROW_HALF_LIFE, dt);
  const grow = Math.min(1, Math.max(0, grownRaw));
  // Waiting holds the rings nearly still; stopped turns them very slowly.
  const still = mode === 'stopped' ? 0.35 : 1 - hold * 0.85;
  const spin = (prev.spin + dt * (ORB.SPIN_REST + (ORB.SPIN_FULL - ORB.SPIN_REST) * clamped) * (1 + ORB.GROWN_SPIN_BOOST * grow) * still) % (Math.PI * 2);

  const pulses: Pulse[] = [];
  for (const p of prev.pulses) {
    const age = p.age + dt;
    if (age < p.life) pulses.push({ ...p, age });
  }
  let due = prev.due;
  if (mode !== 'stopped' && mode !== 'waiting') {
    due += dt * (ORB.PULSES_REST + (ORB.PULSES_FULL - ORB.PULSES_REST) * clamped) * (1 + ORB.GROWN_PULSE_BOOST * grow);
    if (due >= 1) {
      due -= Math.floor(due);
      pulses.push({ age: 0, life: ORB.SOFT_LIFE * (1 - clamped * 0.35), strength: Math.min(1, (0.35 + clamped * 0.65) * (1 + 0.25 * grow)), sharp: false });
    }
  }
  if (input.tools > 0 && mode !== 'stopped') pulses.push({ age: 0, life: ORB.SHARP_LIFE, strength: 1, sharp: true });
  return {
    rate,
    level: clamped,
    velocity,
    hold,
    dim,
    grow,
    growVelocity,
    spin,
    clock: prev.clock + dt,
    due,
    pulses: pulses.slice(-ORB.MAX_PULSES),
  };
}

/** A pulse's radius (0..1 of the way out) and opacity at its age: it leaves fast and slows, and fades as it goes. */
export function pulseShape(p: Pulse): { at: number; alpha: number } {
  const k = Math.min(1, Math.max(0, p.age / p.life));
  const at = 1 - Math.pow(1 - k, p.sharp ? 3 : 2);
  // A short fade-in so no ring pops into being, then a fade out.
  const alpha = Math.min(1, k * 12) * Math.pow(1 - k, p.sharp ? 1.6 : 1.3) * p.strength;
  return { at, alpha };
}

/** Breathing at rest: 0..1, one breath every few seconds, slower while waiting. */
export function breath(clock: number, mode: OrbMode): number {
  const seconds = mode === 'waiting' ? 3.2 : mode === 'stopped' ? 6 : 4.2;
  return (1 - Math.cos((clock / seconds) * Math.PI * 2)) / 2;
}

/** Whether the orb still changes enough to need full-rate frames (the rest can draw at half rate). */
export function isLively(s: OrbState): boolean {
  return s.level > 0.03 || s.pulses.length > 0 || Math.abs(s.velocity) > 0.01 || s.dim > 0.02 || (s.hold > 0.02 && s.hold < 0.98) || s.grow > 0.01 || Math.abs(s.growVelocity) > 0.01;
}
