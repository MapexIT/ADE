import type { AwakeAuditMessage, AwakeInput, AwakeStatus, PowerEventMessage } from '@ade/contracts';
import { BATTERY_RELEASE_TEXT, holdDecision } from '@ade/session-core';

/**
 * PL-16: Stay awake in main, where Electron's `powerSaveBlocker` and `powerMonitor` live. Kept free of Electron
 * imports so it can be tested; `index.ts` passes the real blocker and power source (or the e2e stand-in).
 */

/** The part of `powerSaveBlocker` ADE uses, always with 'prevent-app-suspension'. */
export interface Blocker {
  start(): number;
  stop(id: number): void;
  isStarted(id: number): boolean;
}

export interface PowerSource {
  onBattery(): boolean;
  /** `resume` may carry how long the computer slept (the e2e stand-in); otherwise main measures it. */
  on(event: 'suspend' | 'battery', listener: () => void): void;
  on(event: 'resume', listener: (sleptMs?: number) => void): void;
}

export interface StayAwakeDeps {
  blocker: Blocker;
  power: PowerSource;
  now?: () => number;
  onStatus: (status: AwakeStatus) => void;
  onAudit: (message: AwakeAuditMessage) => void;
  onPower: (message: PowerEventMessage) => void;
  notify: (body: string) => void;
}

const sameStatus = (a: AwakeStatus, b: AwakeStatus) => a.holding === b.holding && a.reason === b.reason && a.sessions === b.sessions && a.onBattery === b.onBattery;

export class StayAwake {
  private id: number | null = null;
  private input: AwakeInput | null = null;
  private suspendedAt: number | null = null;
  /** The battery notification is shown once per release; holding again re-arms it. */
  private batteryNotified = false;
  private current: AwakeStatus = { holding: false, reason: 'idle', sessions: 0, onBattery: false, since: null };
  private readonly now: () => number;

  constructor(private readonly deps: StayAwakeDeps) {
    this.now = deps.now ?? Date.now;
    this.current.onBattery = deps.power.onBattery();
    deps.power.on('battery', () => this.apply());
    deps.power.on('suspend', () => this.suspend());
    deps.power.on('resume', (sleptMs) => this.resume(sleptMs));
  }

  get status(): AwakeStatus {
    return { ...this.current };
  }

  /** The host's latest report: session states and the saved setting. */
  update(input: AwakeInput): void {
    this.input = input;
    this.apply();
  }

  /** Re-decides the hold. Called on every report, battery change and wake-up. */
  apply(): void {
    const onBattery = this.deps.power.onBattery();
    const input = this.input ?? { states: [], settings: { mode: 'working', notOnBattery: false } };
    const d = holdDecision(input.states, input.settings, { onBattery });
    const was = this.current;
    let next: AwakeStatus;
    if (d.hold) {
      if (this.id === null) {
        const id = this.deps.blocker.start();
        if (this.deps.blocker.isStarted(id)) this.id = id;
        else this.deps.blocker.stop(id);
      } else if (!this.deps.blocker.isStarted(this.id)) {
        this.deps.blocker.stop(this.id);
        this.id = null;
      }
      const holding = this.id !== null;
      next = { holding, reason: holding ? 'holding' : 'refused', sessions: d.sessions, onBattery, since: holding ? (was.holding ? was.since : new Date(this.now()).toISOString()) : null };
      if (holding) this.batteryNotified = false;
    } else {
      if (this.id !== null) this.deps.blocker.stop(this.id);
      this.id = null;
      next = { holding: false, reason: d.reason, sessions: d.sessions, onBattery, since: null };
      if (d.reason === 'battery' && was.holding && !this.batteryNotified) {
        this.batteryNotified = true;
        this.deps.notify(BATTERY_RELEASE_TEXT);
      }
    }
    this.current = next;
    if (next.holding && !was.holding) this.deps.onAudit({ type: 'awake-audit', action: 'awake.hold_started', sessions: next.sessions, reason: next.reason });
    if (!next.holding && was.holding) this.deps.onAudit({ type: 'awake-audit', action: 'awake.hold_ended', sessions: next.sessions, reason: next.reason });
    if (!sameStatus(was, next)) this.deps.onStatus(this.status);
  }

  private suspend(): void {
    this.suspendedAt = this.now();
    this.deps.onPower({ type: 'power', event: 'suspend', at: new Date(this.suspendedAt).toISOString(), sleptMs: 0 });
  }

  private resume(reported?: number): void {
    const now = this.now();
    const measured = this.suspendedAt === null ? 0 : now - this.suspendedAt;
    this.suspendedAt = null;
    const sleptMs = Math.max(0, Math.round(reported ?? measured));
    this.deps.onPower({ type: 'power', event: 'resume', at: new Date(now).toISOString(), sleptMs });
    this.apply();
  }

  /** On quit: the blocker goes with the process anyway, but say so in the audit log. */
  dispose(): void {
    if (this.id !== null) this.deps.blocker.stop(this.id);
    const was = this.current.holding;
    this.id = null;
    this.current = { ...this.current, holding: false, reason: 'idle', since: null };
    if (was) this.deps.onAudit({ type: 'awake-audit', action: 'awake.hold_ended', sessions: this.current.sessions, reason: 'idle' });
  }
}

/**
 * The e2e stand-in for `powerMonitor` (`ADE_POWER_TEST=1` with the fake agent only): tests suspend and resume the
 * "computer" and switch battery power from Playwright's `app.evaluate`. The real blocker is still used, unless a test
 * asks the stand-in to refuse.
 */
export class TestPowerSource implements PowerSource {
  private battery = false;
  refuse = false;
  private readonly listeners: { suspend: (() => void)[]; resume: ((sleptMs?: number) => void)[]; battery: (() => void)[] } = { suspend: [], resume: [], battery: [] };

  onBattery(): boolean {
    return this.battery;
  }

  on(event: 'suspend' | 'battery', listener: () => void): void;
  on(event: 'resume', listener: (sleptMs?: number) => void): void;
  on(event: 'suspend' | 'resume' | 'battery', listener: (sleptMs?: number) => void): void {
    this.listeners[event].push(listener);
  }

  suspend(): void {
    for (const l of this.listeners.suspend) l();
  }

  resume(sleptMs?: number): void {
    for (const l of this.listeners.resume) l(sleptMs);
  }

  setBattery(on: boolean): void {
    this.battery = on;
    for (const l of this.listeners.battery) l();
  }

  /** Wraps the real blocker so a test can see the "Could not keep this computer awake" path. */
  wrap(blocker: Blocker): Blocker {
    return {
      start: () => blocker.start(),
      stop: (id) => blocker.stop(id),
      isStarted: (id) => !this.refuse && blocker.isStarted(id),
    };
  }
}
