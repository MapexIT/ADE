import type { SessionEvent } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import { breath, ease, emptyOrb, grownScale, energyOf, isLively, ORB, ORB_LABEL, orbMode, pulseShape, spring, stepOrb, targetLevel, type OrbInput, type OrbMode, type OrbState } from '../src/renderer/src/lib/orb.ts';
import { feedOrb, listenOrb, WHOLE_MESSAGE_CAP } from '../src/renderer/src/lib/orb-feed.ts';

const NONE: OrbInput = { chars: 0, tools: 0, errors: 0 };
const FRAME = 1 / 60;

/** Runs the orb for `seconds` at 60 frames a second, with `input(i)` arriving on frame i. */
function run(s: OrbState, mode: OrbMode, seconds: number, input: (i: number) => OrbInput = () => NONE): OrbState[] {
  const out: OrbState[] = [];
  for (let i = 0; i < Math.round(seconds * 60); i++) out.push((s = stepOrb(s, input(i), mode, FRAME)));
  return out;
}
const last = <T,>(xs: T[]) => xs[xs.length - 1]!;

describe('WA-08 orb mode and words', () => {
  it('maps every session state', () => {
    expect(orbMode('ready', 'idle', false)).toBe('idle');
    expect(orbMode('ready', null, false)).toBe('idle');
    expect(orbMode('starting', null, false)).toBe('starting');
    expect(orbMode('working', 'starting', false)).toBe('starting');
    expect(orbMode('working', 'idle', false)).toBe('starting');
    for (const p of ['working', 'thinking', 'writing', 'tool', 'command'] as const) expect(orbMode('working', p, false)).toBe('generating');
    expect(orbMode('working', 'waiting', false)).toBe('waiting');
    expect(orbMode('waiting-on-user', 'tool', false)).toBe('waiting');
    expect(orbMode('ready', 'idle', true)).toBe('generating');
    for (const st of ['landed', 'discarded', 'interrupted'] as const) expect(orbMode(st, 'writing', true)).toBe('stopped');
  });
  it('says each mode in words', () => {
    expect(ORB_LABEL).toEqual({ idle: 'Agent idle', starting: 'Agent starting', generating: 'Agent generating', waiting: 'Agent waiting for you', stopped: 'Agent stopped' });
  });
});

describe('WA-08 orb signal', () => {
  it('springs to a target without overshoot, whatever the frame length', () => {
    for (const dt of [1 / 144, 1 / 60, 1 / 15, 0.5]) {
      let x = 0;
      let v = 0;
      let peak = 0;
      for (let t = 0; t < 3; t += dt) {
        [x, v] = spring(x, v, 1, 0.2, dt);
        peak = Math.max(peak, x);
      }
      expect(peak).toBeLessThanOrEqual(1 + 1e-9);
      expect(x).toBeGreaterThan(0.999);
    }
    expect(ease(1, 0, 0.5, 0.5)).toBeCloseTo(0.5);
  });

  it('energy grows with the rate and saturates below 1', () => {
    expect(energyOf(0)).toBe(0);
    expect(energyOf(-5)).toBe(0);
    expect(energyOf(ORB.RATE_REF)).toBeCloseTo(1 - Math.exp(-1));
    expect(energyOf(100_000)).toBeLessThanOrEqual(1);
    expect(energyOf(50)).toBeLessThan(energyOf(200));
  });

  it('target level: a floor while generating, a calm rest otherwise', () => {
    expect(targetLevel('generating', 0)).toBe(ORB.BUSY_FLOOR);
    expect(targetLevel('generating', 0.8)).toBe(0.8);
    expect(targetLevel('idle', 0)).toBe(0);
    expect(targetLevel('waiting', 0.4)).toBe(0.2);
  });

  it('bursty chunks give a smooth level: no frame-to-frame jitter', () => {
    // 400 characters a second, arriving as one 40-character chunk every sixth frame.
    const frames = run(emptyOrb(), 'generating', 4, (i) => (i % 6 === 0 ? { chars: 40, tools: 0, errors: 0 } : NONE));
    const settled = frames.slice(120);
    const levels = settled.map((f) => f.level);
    expect(Math.min(...levels)).toBeGreaterThan(0.6);
    const steps = levels.slice(1).map((l, i) => Math.abs(l - levels[i]!));
    expect(Math.max(...steps)).toBeLessThan(0.02);
  });

  it('rises with generation and falls back to rest when it stops', () => {
    const busy = run(emptyOrb(), 'generating', 2, () => ({ chars: 8, tools: 0, errors: 0 }));
    expect(last(busy).level).toBeGreaterThan(0.85);
    const after = run(last(busy), 'generating', 3);
    expect(last(after).level).toBeCloseTo(ORB.BUSY_FLOOR, 2);
    const rest = run(last(after), 'idle', 3);
    expect(last(rest).level).toBeLessThan(0.01);
  });

  it('is never frozen at rest: it breathes, turns and now and then sends a faint pulse', () => {
    const frames = run(emptyOrb(), 'idle', 10);
    const spins = frames.map((f) => f.spin);
    expect(new Set(spins.map((x) => x.toFixed(4))).size).toBeGreaterThan(500);
    expect(frames.some((f) => f.pulses.length > 0)).toBe(true);
    const b = frames.map((f) => breath(f.clock, 'idle'));
    expect(Math.max(...b) - Math.min(...b)).toBeGreaterThan(0.9);
    // Busy turns faster and pulses more often than rest.
    const busy = run(emptyOrb(), 'generating', 10, () => ({ chars: 10, tools: 0, errors: 0 }));
    const born = (fs: OrbState[]) => fs.filter((f, i) => i && f.pulses.length && f.pulses[f.pulses.length - 1]!.age === 0).length;
    expect(born(busy)).toBeGreaterThan(born(frames) * 4);
  });

  it('grows smoothly while generating, more with more stream, and shrinks back after', () => {
    const quiet = run(emptyOrb(), 'generating', 3);
    expect(last(quiet).grow).toBeCloseTo(ORB.GROW_MIN + (1 - ORB.GROW_MIN) * ORB.BUSY_FLOOR, 2);
    const busy = run(emptyOrb(), 'generating', 3, () => ({ chars: 10, tools: 0, errors: 0 }));
    expect(last(busy).grow).toBeGreaterThan(last(quiet).grow);
    expect(last(busy).grow).toBeLessThanOrEqual(1);
    // No jump: at most a small step per frame, and no overshoot past full size.
    const steps = busy.slice(1).map((f, i) => Math.abs(f.grow - busy[i]!.grow));
    expect(Math.max(...steps)).toBeLessThan(0.05);
    expect(Math.max(...busy.map((f) => f.grow))).toBeLessThanOrEqual(1);
    const after = run(last(busy), 'idle', 3);
    expect(last(after).grow).toBeLessThan(0.01);
    expect(Math.min(...after.map((f) => f.grow))).toBeGreaterThanOrEqual(0);
    for (const mode of ['idle', 'waiting', 'starting', 'stopped'] as const) expect(last(run(emptyOrb(), mode, 2)).grow).toBe(0);
  });

  it('grown, it turns faster and pulses more often than at the same energy small', () => {
    const grown = { ...emptyOrb(), grow: 1 };
    expect(stepOrb(grown, NONE, 'idle', 0.05).spin).toBeGreaterThan(stepOrb(emptyOrb(), NONE, 'idle', 0.05).spin);
    const due = (from: OrbState) => stepOrb({ ...from, due: 0 }, NONE, 'idle', 0.05).due;
    expect(due(grown)).toBeCloseTo(due(emptyOrb()) * (1 + ORB.GROWN_PULSE_BOOST));
  });

  it('grown scale goes from 1 to the maximum', () => {
    expect(grownScale(0, 1.7)).toBe(1);
    expect(grownScale(1, 1.7)).toBeCloseTo(1.7);
    expect(grownScale(0.5, 1.7)).toBeCloseTo(1.35);
    expect(grownScale(2, 1.7)).toBeCloseTo(1.7);
    expect(grownScale(1, 0.5)).toBe(1);
  });

  it('a tool call sends one sharp pulse at once', () => {
    const s = stepOrb(emptyOrb(), { chars: 0, tools: 1, errors: 0 }, 'generating', FRAME);
    expect(s.pulses.filter((p) => p.sharp)).toHaveLength(1);
    expect(s.pulses.find((p) => p.sharp)!.life).toBe(ORB.SHARP_LIFE);
    const later = run(s, 'generating', ORB.SHARP_LIFE + 0.1);
    expect(last(later).pulses.some((p) => p.sharp)).toBe(false);
    expect(stepOrb(emptyOrb(), { chars: 0, tools: 1, errors: 0 }, 'stopped', FRAME).pulses).toHaveLength(0);
  });

  it('waiting holds a glow and stills the rings; no soft pulses', () => {
    const frames = run(emptyOrb(), 'waiting', 3);
    expect(last(frames).hold).toBeGreaterThan(0.99);
    expect(frames.slice(60).every((f) => f.pulses.length === 0)).toBe(true);
    const idle = run(emptyOrb(), 'idle', 3);
    expect(last(frames).spin).toBeLessThan(last(idle).spin);
  });

  it('a failure dims it briefly', () => {
    const hit = stepOrb(emptyOrb(), { chars: 0, tools: 0, errors: 1 }, 'generating', FRAME);
    expect(hit.dim).toBe(1);
    expect(last(run(hit, 'generating', 2)).dim).toBeLessThan(0.1);
  });

  it('a long frame is capped, so a woken orb does not leap', () => {
    const s = stepOrb(emptyOrb(), NONE, 'idle', 5);
    expect(s.clock).toBeCloseTo(ORB.MAX_DT);
    expect(stepOrb(emptyOrb(), NONE, 'idle', -1).clock).toBe(0);
  });

  it('keeps at most ten pulses', () => {
    let s = emptyOrb();
    for (let i = 0; i < 30; i++) s = stepOrb(s, { chars: 0, tools: 1, errors: 0 }, 'generating', FRAME);
    expect(s.pulses.length).toBe(ORB.MAX_PULSES);
  });

  it('pulse shape: out from the core, fading in then out', () => {
    const at = (age: number, sharp = false) => pulseShape({ age, life: 1, strength: 1, sharp });
    expect(at(0)).toEqual({ at: 0, alpha: 0 });
    expect(at(0.5).at).toBeGreaterThan(0.5);
    expect(at(0.2).alpha).toBeGreaterThan(at(0.8).alpha);
    expect(at(1).alpha).toBe(0);
    expect(at(0.5, true).at).toBeGreaterThan(at(0.5).at);
    expect(pulseShape({ age: 0.5, life: 1, strength: 0.5, sharp: false }).alpha).toBeCloseTo(at(0.5).alpha / 2);
  });

  it('lively while anything moves, calm when settled', () => {
    expect(isLively(emptyOrb())).toBe(false);
    expect(isLively({ ...emptyOrb(), level: 0.5 })).toBe(true);
    expect(isLively({ ...emptyOrb(), dim: 0.5 })).toBe(true);
    expect(isLively({ ...emptyOrb(), hold: 1 })).toBe(false);
    expect(isLively({ ...emptyOrb(), grow: 0.5 })).toBe(true);
  });
});

describe('WA-08 orb feed', () => {
  const ev = (e: Record<string, unknown>) => ({ sessionId: 's1', seq: 1, ts: '2026-12-19T10:00:00.000Z', ...e }) as unknown as SessionEvent;

  it('counts streamed characters, tool calls, commands and failures for listeners only', () => {
    feedOrb(ev({ type: 'agent.message.chunk', messageId: 'm0', text: 'before anyone listened' }));
    const l = listenOrb('s1');
    const other = listenOrb('s2');
    feedOrb(ev({ type: 'agent.message.chunk', messageId: 'm1', text: 'Hello' }));
    feedOrb(ev({ type: 'agent.thought.chunk', messageId: 't1', text: 'abc' }));
    feedOrb(ev({ type: 'agent.message', messageId: 'm1', text: 'Hello' }));
    feedOrb(ev({ type: 'tool.call', toolCallId: 'a', status: 'pending' }));
    feedOrb(ev({ type: 'tool.call', toolCallId: 'b', status: 'failed' }));
    feedOrb(ev({ type: 'tool.update', toolCallId: 'a', status: 'failed' }));
    feedOrb(ev({ type: 'command.started', terminalId: 't', command: 'ls' }));
    feedOrb(ev({ type: 'command.exited', terminalId: 't', exitCode: 2, killed: false }));
    feedOrb(ev({ type: 'command.exited', terminalId: 't', exitCode: 0, killed: false }));
    feedOrb(ev({ type: 'turn.ended', stopReason: 'refusal' }));
    feedOrb(ev({ type: 'session.state_changed', from: 'working', to: 'interrupted' }));
    expect(l.drain()).toEqual({ chars: 8, tools: 2, errors: 5 });
    expect(l.drain()).toEqual(NONE);
    expect(other.drain()).toEqual(NONE);
    l.stop();
    other.stop();
  });

  it('caps a whole message that never streamed, and gives two orbs of one session the same', () => {
    const a = listenOrb('s1');
    const b = listenOrb('s1');
    feedOrb(ev({ type: 'agent.message', messageId: 'whole', text: 'x'.repeat(5000) }));
    expect(a.drain().chars).toBe(WHOLE_MESSAGE_CAP);
    expect(b.drain().chars).toBe(WHOLE_MESSAGE_CAP);
    a.stop();
    feedOrb(ev({ type: 'command.started', terminalId: 't', command: 'ls' }));
    expect(a.drain()).toEqual(NONE);
    expect(b.drain().tools).toBe(1);
    b.stop();
  });
});
