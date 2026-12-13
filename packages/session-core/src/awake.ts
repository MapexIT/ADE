import type { AwakeReason, AwakeStatus, SessionEvent, SessionState, StayAwakeSettings } from '@ade/contracts';

/**
 * PL-16: Stay awake. Pure decisions for the power hold and the arithmetic that keeps slept time out of elapsed time,
 * quiet agents (WA-09) and the turn duration limit (HI-04). Main applies the decision with Electron's blocker.
 */

/** Sessions that keep the computer awake under "While working". */
export const WORKING_STATES: ReadonlySet<SessionState> = new Set<SessionState>(['starting', 'working', 'queued']);
/** Sessions that keep it awake under "While working or waiting for you". */
export const WORKING_OR_WAITING_STATES: ReadonlySet<SessionState> = new Set<SessionState>([...WORKING_STATES, 'waiting-on-user']);
/** Sessions that get a `system.suspended` / `system.resumed` event: every session that is not at rest. */
export const SLEEP_RECORD_STATES: readonly SessionState[] = ['queued', 'starting', 'working', 'waiting-on-user'];

export interface PowerState {
  onBattery: boolean;
}

export interface HoldDecision {
  hold: boolean;
  /** Sessions that count under the setting, whether or not the hold is taken. */
  sessions: number;
  reason: Exclude<AwakeReason, 'refused'>;
}

/** Whether ADE should ask the OS to stay awake, and why (not). */
export function holdDecision(states: readonly SessionState[], setting: StayAwakeSettings, power: PowerState): HoldDecision {
  const counted = setting.mode === 'working-or-waiting' ? WORKING_OR_WAITING_STATES : WORKING_STATES;
  const sessions = states.filter((s) => counted.has(s)).length;
  if (setting.mode === 'off') return { hold: false, sessions, reason: 'off' };
  if (!sessions) return { hold: false, sessions, reason: 'idle' };
  if (setting.notOnBattery && power.onBattery) return { hold: false, sessions, reason: 'battery' };
  return { hold: true, sessions, reason: 'holding' };
}

export const shouldHold = (states: readonly SessionState[], setting: StayAwakeSettings, power: PowerState): boolean => holdDecision(states, setting, power).hold;

/** The top bar chip and tray line, or null when there is nothing to say. */
export function awakeChipText(status: Pick<AwakeStatus, 'holding' | 'reason' | 'sessions'>): string | null {
  if (status.reason === 'refused') return 'Could not keep this computer awake';
  if (!status.holding) return null;
  return `Keeping this computer awake · ${status.sessions === 1 ? '1 session' : `${status.sessions} sessions`}`;
}

/** The one notification when the hold is released because the computer went on battery. */
export const BATTERY_RELEASE_TEXT = 'This computer is on battery, so ADE no longer keeps it awake. Agents carry on until it sleeps.';

// ---------------------------------------------------------------- slept time

/** A stretch the computer slept, in milliseconds since the epoch. */
export interface SleepSpan {
  from: number;
  to: number;
}

/** The span a `system.resumed` event stands for (it carries the wake time and how long the computer slept). */
export function sleepSpanOf(e: { at: string; sleptMs: number }): SleepSpan | null {
  const to = Date.parse(e.at);
  if (!Number.isFinite(to) || e.sleptMs <= 0) return null;
  return { from: to - e.sleptMs, to };
}

/** Every slept span recorded in `events`, oldest first. */
export function sleepSpans(events: readonly SessionEvent[]): SleepSpan[] {
  const out: SleepSpan[] = [];
  for (const e of events) {
    if (e.type !== 'system.resumed') continue;
    const span = sleepSpanOf(e);
    if (span) out.push(span);
  }
  return out.sort((a, b) => a.from - b.from);
}

/** How much of [from, to] the computer slept. Overlapping spans are counted once. */
export function sleptWithin(spans: readonly SleepSpan[], from: number, to: number): number {
  if (!(to > from)) return 0;
  const parts = spans
    .map((s) => ({ from: Math.max(s.from, from), to: Math.min(s.to, to) }))
    .filter((s) => s.to > s.from)
    .sort((a, b) => a.from - b.from);
  let total = 0;
  let end = -Infinity;
  for (const p of parts) {
    const start = Math.max(p.from, end);
    if (p.to > start) total += p.to - start;
    end = Math.max(end, p.to);
  }
  return total;
}

/** Time from `from` to `to` that the computer was awake. */
export const awakeBetween = (spans: readonly SleepSpan[], from: number, to: number): number => Math.max(0, to - from - sleptWithin(spans, from, to));

/**
 * HI-04: how long a turn that started at `startedAt` may still run under a limit of `limitMs`, counting only time
 * the computer was awake. Zero or less means the limit is reached.
 */
export const limitRemainingMs = (limitMs: number, startedAt: number, now: number, spans: readonly SleepSpan[]): number => limitMs - awakeBetween(spans, startedAt, now);

/** "2 h 10 min", "45 min", "3 h", or "less than a minute". */
export function sleptWords(ms: number): string {
  const m = Math.floor(Math.max(0, ms) / 60_000);
  if (m < 1) return 'less than a minute';
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

/** The plain timeline line: "The computer slept for 2 h 10 min". */
export const sleptText = (ms: number): string => `The computer slept for ${sleptWords(ms)}`;
