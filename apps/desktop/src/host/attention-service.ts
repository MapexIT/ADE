import type { AttentionStatus } from '@ade/contracts';
import { holds, nextBoundary, summarise } from './attention-windows.ts';
import type { Database } from './db.ts';

/** A notification as the host bus carries it. */
export interface HeldNotify {
  sessionId: string;
  title: string;
  body: string;
  kind?: string;
  target?: 'inbox' | 'notices';
  reviewUrl?: string;
  openUrl?: string;
}

export interface HeldItem {
  /** When it came (ISO): the drawer shows this time, not the delivery's. */
  at: string;
  notice: HeldNotify;
}

export interface AttentionClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
}

const realClock: AttentionClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return t;
  },
  clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
};

/** The longest a timer waits before looking at the clock again, so a sleep or a clock change is noticed. */
const RECHECK_MS = 60_000;
/** The most held at once; past it a new notification is delivered at once rather than dropped. */
export const HELD_LIMIT = 500;

export interface AttentionDeps {
  db: Database;
  /** The period in minutes; 0 is off. */
  minutes: () => number;
  /** Delivers held items together, with the summary that replaces them on the desktop and in Telegram. */
  deliver: (items: HeldItem[], summary: { title: string; body: string; line: string }) => void;
  onChange: (status: AttentionStatus) => void;
  clock?: AttentionClock;
  log?: (message: string) => void;
}

/**
 * AP-17: holds notifications that do not block an agent and delivers them together at clock-aligned boundaries.
 * Held items are kept in SQLite, so a restart keeps them; they are delivered at the first boundary after start.
 */
export class AttentionWindows {
  private readonly clock: AttentionClock;
  private nextAt: number | null = null;
  private timer: unknown = null;
  private disposed = false;

  constructor(private readonly deps: AttentionDeps) {
    this.clock = deps.clock ?? realClock;
  }

  /** Starts timing the windows (and delivers at once what is held while they are off). */
  start(): void {
    this.settingChanged();
  }

  /** True when the notification is held for the next window; false when it should be delivered now. */
  hold(n: HeldNotify): boolean {
    if (this.disposed || !holds(n.kind, this.deps.minutes())) return false;
    if (this.count() >= HELD_LIMIT) return false;
    this.deps.db.run('INSERT INTO held_notices (at, kind, notice_json) VALUES (?, ?, ?)', new Date(this.clock.now()).toISOString(), n.kind ?? '', JSON.stringify(n));
    if (this.nextAt === null) this.schedule();
    this.changed();
    return true;
  }

  status(): AttentionStatus {
    const minutes = this.deps.minutes();
    const kinds = this.deps.db.all<{ kind: string }>('SELECT kind FROM held_notices ORDER BY id').map((r) => r.kind);
    return {
      minutes,
      nextAt: minutes > 0 && this.nextAt !== null ? new Date(this.nextAt).toISOString() : null,
      held: kinds.length,
      summary: kinds.length ? summarise(kinds).line : '',
    };
  }

  /** Delivers everything held now ("Deliver now"); the next boundary stays where it was. */
  deliverNow(): AttentionStatus {
    this.flush();
    this.changed();
    return this.status();
  }

  /** The period changed: off delivers what is held at once; a new period times its next boundary from now. */
  settingChanged(): void {
    if (this.disposed) return;
    if (this.deps.minutes() > 0) this.schedule();
    else {
      this.flush();
      this.nextAt = null;
      this.disarm();
    }
    this.changed();
  }

  dispose(): void {
    this.disposed = true;
    this.disarm();
  }

  private count(): number {
    return this.deps.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM held_notices')?.n ?? 0;
  }

  private schedule() {
    const minutes = this.deps.minutes();
    this.nextAt = minutes > 0 ? nextBoundary(this.clock.now(), minutes) : null;
    this.arm();
  }

  private arm() {
    this.disarm();
    if (this.disposed || this.nextAt === null) return;
    const wait = Math.max(0, Math.min(this.nextAt - this.clock.now(), RECHECK_MS));
    this.timer = this.clock.setTimeout(() => this.tick(), wait);
  }

  private disarm() {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
  }

  private tick() {
    this.timer = null;
    if (this.disposed || this.nextAt === null) return;
    if (this.clock.now() < this.nextAt) return this.arm();
    this.flush();
    this.schedule();
    this.changed();
  }

  /** Delivers and forgets every held item; nothing when none is held. */
  private flush() {
    const rows = this.deps.db.all<{ id: number; at: string; notice_json: string }>('SELECT id, at, notice_json FROM held_notices ORDER BY id');
    if (!rows.length) return;
    const items: HeldItem[] = rows.flatMap((r) => {
      try {
        return [{ at: r.at, notice: JSON.parse(r.notice_json) as HeldNotify }];
      } catch {
        return [];
      }
    });
    const last = rows[rows.length - 1]!.id;
    try {
      if (items.length) this.deps.deliver(items, summarise(items.map((i) => i.notice.kind)));
    } catch (err) {
      this.deps.log?.(`Delivering held notifications failed: ${(err as Error).message}`);
    }
    this.deps.db.run('DELETE FROM held_notices WHERE id <= ?', last);
  }

  private changed() {
    if (!this.disposed) this.deps.onChange(this.status());
  }
}
