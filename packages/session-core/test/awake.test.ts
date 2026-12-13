import type { SessionEvent, SessionState, StayAwakeMode } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import {
  awakeBetween,
  awakeChipText,
  holdDecision,
  limitRemainingMs,
  shouldHold,
  sleepSpanOf,
  sleepSpans,
  sleptText,
  sleptWithin,
  sleptWords,
} from '../src/awake.ts';
import { activityFrom, emptyActivity } from '../src/observe.ts';
import { quietFor } from '../src/teams.ts';
import { buildLane } from '../src/fleet.ts';
import { projectSession } from '../src/projection.ts';
import { catchUpDigest, digestLines, isNews } from '../src/catch-up.ts';

const ALL_STATES: SessionState[] = ['queued', 'starting', 'working', 'waiting-on-user', 'ready', 'interrupted', 'landed', 'discarded'];
const MODES: StayAwakeMode[] = ['off', 'working', 'working-or-waiting'];

describe('PL-16 hold policy', () => {
  // Expected hold for one session in each state, per mode, on AC power.
  const holds: Record<StayAwakeMode, SessionState[]> = {
    off: [],
    working: ['queued', 'starting', 'working'],
    'working-or-waiting': ['queued', 'starting', 'working', 'waiting-on-user'],
  };

  for (const mode of MODES) {
    for (const state of ALL_STATES) {
      for (const onBattery of [false, true]) {
        for (const notOnBattery of [false, true]) {
          const counted = holds[mode].includes(state);
          const expected = counted && !(notOnBattery && onBattery);
          it(`${mode} · ${state} · ${onBattery ? 'battery' : 'AC'} · not on battery ${notOnBattery ? 'on' : 'off'} → ${expected ? 'hold' : 'no hold'}`, () => {
            const d = holdDecision([state], { mode, notOnBattery }, { onBattery });
            expect(d.hold).toBe(expected);
            expect(shouldHold([state], { mode, notOnBattery }, { onBattery })).toBe(expected);
            if (mode === 'off') expect(d.reason).toBe('off');
            else if (!counted) expect(d.reason).toBe('idle');
            else if (!expected) expect(d.reason).toBe('battery');
            else expect(d.reason).toBe('holding');
          });
        }
      }
    }
  }

  it('holds with no sessions never, and counts only the sessions the setting counts', () => {
    expect(holdDecision([], { mode: 'working', notOnBattery: false }, { onBattery: false })).toEqual({ hold: false, sessions: 0, reason: 'idle' });
    const states: SessionState[] = ['working', 'waiting-on-user', 'ready', 'queued', 'landed'];
    expect(holdDecision(states, { mode: 'working', notOnBattery: false }, { onBattery: false })).toEqual({ hold: true, sessions: 2, reason: 'holding' });
    expect(holdDecision(states, { mode: 'working-or-waiting', notOnBattery: false }, { onBattery: false }).sessions).toBe(3);
    // Everything waiting on the user releases the hold under the default setting.
    expect(shouldHold(['waiting-on-user', 'ready'], { mode: 'working', notOnBattery: false }, { onBattery: false })).toBe(false);
  });

  it('says what the OS really gives', () => {
    expect(awakeChipText({ holding: true, reason: 'holding', sessions: 2 })).toBe('Keeping this computer awake · 2 sessions');
    expect(awakeChipText({ holding: true, reason: 'holding', sessions: 1 })).toBe('Keeping this computer awake · 1 session');
    expect(awakeChipText({ holding: false, reason: 'refused', sessions: 1 })).toBe('Could not keep this computer awake');
    for (const reason of ['off', 'idle', 'battery'] as const) expect(awakeChipText({ holding: false, reason, sessions: 1 })).toBeNull();
  });
});

const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const min = 60_000;

describe('PL-16 slept time', () => {
  it('words the timeline line', () => {
    expect(sleptText(2 * 60 * min + 10 * min)).toBe('The computer slept for 2 h 10 min');
    expect(sleptText(3 * 60 * min)).toBe('The computer slept for 3 h');
    expect(sleptText(45 * min + 59_000)).toBe('The computer slept for 45 min');
    expect(sleptText(20_000)).toBe('The computer slept for less than a minute');
    expect(sleptWords(-5)).toBe('less than a minute');
  });

  it('turns a resume into a span', () => {
    expect(sleepSpanOf({ at: new Date(T0).toISOString(), sleptMs: 5 * min })).toEqual({ from: T0 - 5 * min, to: T0 });
    expect(sleepSpanOf({ at: new Date(T0).toISOString(), sleptMs: 0 })).toBeNull();
    expect(sleepSpanOf({ at: 'not a date', sleptMs: 10 })).toBeNull();
  });

  it('counts only the slept part inside a window, overlaps once', () => {
    const spans = [
      { from: T0 + 10 * min, to: T0 + 20 * min },
      { from: T0 + 15 * min, to: T0 + 25 * min },
      { from: T0 + 40 * min, to: T0 + 50 * min },
    ];
    expect(sleptWithin(spans, T0, T0 + 60 * min)).toBe(25 * min);
    expect(sleptWithin(spans, T0 + 45 * min, T0 + 60 * min)).toBe(5 * min);
    expect(sleptWithin(spans, T0 + 60 * min, T0)).toBe(0);
    expect(awakeBetween(spans, T0, T0 + 60 * min)).toBe(35 * min);
    expect(awakeBetween([], T0, T0 + min)).toBe(min);
  });

  it('keeps slept time out of the turn duration limit (HI-04)', () => {
    const limit = 60 * min;
    // 70 minutes on the clock, 40 of them asleep: 30 minutes are left.
    expect(limitRemainingMs(limit, T0, T0 + 70 * min, [{ from: T0 + 10 * min, to: T0 + 50 * min }])).toBe(30 * min);
    expect(limitRemainingMs(limit, T0, T0 + 70 * min, [])).toBe(-10 * min);
    // A sleep before the turn started does not count.
    expect(limitRemainingMs(limit, T0, T0 + 30 * min, [{ from: T0 - 60 * min, to: T0 - 10 * min }])).toBe(30 * min);
  });
});

let seq = 0;
const ev = (e: Record<string, unknown>, at: number): SessionEvent => ({ sessionId: 's1', seq: seq++, ts: new Date(at).toISOString(), ...e }) as SessionEvent;

describe('PL-16 slept time in quiet agents, timeline and Catch up', () => {
  const working = { state: 'working' as const };
  const events = () => {
    seq = 0;
    return [
      ev({ type: 'turn.started', turnId: 't1', index: 0 }, T0),
      ev({ type: 'agent.message', messageId: 'm1', text: 'Starting.' }, T0 + 1000),
      ev({ type: 'system.suspended', at: new Date(T0 + 2 * min).toISOString() }, T0 + 2 * min),
      ev({ type: 'system.resumed', at: new Date(T0 + 132 * min).toISOString(), sleptMs: 130 * min }, T0 + 132 * min),
    ];
  };

  it('does not count slept time as quiet (WA-09)', () => {
    const a = activityFrom(events());
    // The resume is not the agent speaking.
    expect(a.lastEventAt).toBe(T0 + 1000);
    expect(a.sleeps).toEqual([{ from: T0 + 2 * min, to: T0 + 132 * min }]);
    // Right after waking: about one minute of real silence, not 131.
    expect(quietFor(working, a, T0 + 132 * min)).toBeNull();
    // Without the sleep record the same silence would be called quiet.
    expect(quietFor(working, { ...a, sleeps: [] }, T0 + 132 * min)).not.toBeNull();
    // Silence after waking still counts: 2 min before (less a second) plus 3 min after.
    expect(quietFor(working, a, T0 + 135 * min)).toBe(5 * min - 1000);
  });

  it('keeps slept time out of the fleet clock', () => {
    const a = activityFrom(events());
    const lane = buildLane({
      session: { id: 's1', state: 'working', createdAt: new Date(T0).toISOString(), endedAt: null } as never,
      activity: a,
      view: null,
      inbox: [],
      now: T0 + 132 * min,
      windowMs: 5 * min,
    } as never);
    expect(lane.attention).toBeNull();
    expect(lane.when).not.toMatch(/^2:/);
  });

  it('shows a plain timeline line and nothing for the suspend', () => {
    const view = projectSession(events());
    const notices = view.items.filter((i) => i.kind === 'notice');
    expect(notices).toEqual([{ kind: 'notice', key: 'slept:3', level: 'info', text: 'The computer slept for 2 h 10 min' }]);
  });

  it('lists "Slept while working" in Catch up', () => {
    const list = events();
    expect(isNews(list[3]!)).toBe(true);
    expect(isNews(list[2]!)).toBe(false);
    const d = catchUpDigest(list, 1);
    expect(d.sleptMs).toBe(130 * min);
    expect(d.news).toBe(1);
    expect(digestLines(d)).toContain('Slept while working: the computer slept for 2 h 10 min.');
  });

  it('starts with no sleeps', () => {
    expect(emptyActivity().sleeps).toEqual([]);
    expect(sleepSpans(events())).toHaveLength(1);
  });
});
