import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AttentionStatus } from '@ade/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AttentionWindows, type AttentionClock, type HeldItem } from '../src/host/attention-service.ts';
import { migrate, openDatabase, type Database } from '../src/host/db.ts';
import { removeTemp } from './cleanup.ts';

/** A clock the test moves by hand; timers fire as it passes them. */
class FakeClock implements AttentionClock {
  private timers: { at: number; fn: () => void; id: number }[] = [];
  private seq = 0;
  constructor(public t: number) {}
  now = () => this.t;
  setTimeout = (fn: () => void, ms: number) => {
    const id = ++this.seq;
    this.timers.push({ at: this.t + ms, fn, id });
    return id;
  };
  clearTimeout = (id: unknown) => {
    this.timers = this.timers.filter((x) => x.id !== id);
  };
  advance(ms: number) {
    const end = this.t + ms;
    for (;;) {
      const due = this.timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      this.timers = this.timers.filter((x) => x !== due);
      this.t = Math.max(this.t, due.at);
      due.fn();
    }
    this.t = end;
  }
}

const at = (h: number, m: number) => new Date(2026, 11, 19, h, m, 0).getTime();
const MIN = 60_000;

let root: string;
let path: string;
let db: Database;
let minutes: number;
let clock: FakeClock;
let delivered: { items: HeldItem[]; line: string }[];
let statuses: AttentionStatus[];
let service: AttentionWindows;

function make() {
  const s = new AttentionWindows({
    db,
    minutes: () => minutes,
    deliver: (items, summary) => delivered.push({ items, line: summary.line }),
    onChange: (st) => statuses.push(st),
    clock,
  });
  s.start();
  return s;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ade-attention-'));
  path = join(root, 'ade.db');
  db = openDatabase(path);
  migrate(db);
  minutes = 30;
  clock = new FakeClock(at(14, 7));
  delivered = [];
  statuses = [];
  service = make();
});
afterEach(() => {
  service.dispose();
  db.close();
  removeTemp(root);
});

const finished = (title = 'Session finished a turn') => ({ sessionId: 's1', title, body: 'Fix the parser', kind: 'turn-finished' });

describe('AP-17 attention windows', () => {
  it('holds a non-blocking notification and delivers it at the next clock boundary as one summary', () => {
    expect(service.hold(finished())).toBe(true);
    expect(service.hold({ sessionId: '', title: 'Merged', body: '#7', kind: 'pull-request', target: 'inbox', openUrl: 'https://github.com/o/r/pull/7' })).toBe(true);
    expect(service.status()).toMatchObject({ minutes: 30, held: 2, nextAt: new Date(at(14, 30)).toISOString(), summary: '2 updates: 1 session finished, 1 pull request changed' });
    clock.advance(22 * MIN);
    expect(delivered).toEqual([]);
    clock.advance(1 * MIN);
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.line).toBe('2 updates: 1 session finished, 1 pull request changed');
    expect(delivered[0]!.items.map((i) => i.notice.title)).toEqual(['Session finished a turn', 'Merged']);
    expect(delivered[0]!.items[1]!.notice.openUrl).toBe('https://github.com/o/r/pull/7');
    expect(service.status()).toMatchObject({ held: 0, nextAt: new Date(at(15, 0)).toISOString(), summary: '' });
  });

  it('lets blocking and unknown kinds through at once', () => {
    for (const kind of ['permission', 'question', 'session-failed', 'workflow-gate', undefined, 'new-kind']) expect(service.hold({ sessionId: 's1', title: 't', body: '', ...(kind ? { kind } : {}) })).toBe(false);
    expect(service.status().held).toBe(0);
  });

  it('holds nothing while off, and turning off delivers what is held at once', () => {
    service.hold(finished());
    minutes = 0;
    service.settingChanged();
    expect(delivered).toHaveLength(1);
    expect(service.status()).toMatchObject({ minutes: 0, nextAt: null, held: 0 });
    expect(service.hold(finished())).toBe(false);
  });

  it('an empty boundary delivers nothing', () => {
    clock.advance(4 * 60 * MIN);
    expect(delivered).toEqual([]);
  });

  it('Deliver now delivers everything held and keeps the next boundary', () => {
    service.hold(finished());
    service.hold(finished());
    const s = service.deliverNow();
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.line).toBe('2 updates: 2 sessions finished');
    expect(s).toMatchObject({ held: 0, nextAt: new Date(at(14, 30)).toISOString() });
    service.deliverNow();
    expect(delivered).toHaveLength(1);
  });

  it('a new period times its boundary from now', () => {
    minutes = 120;
    service.settingChanged();
    expect(service.status().nextAt).toBe(new Date(at(16, 0)).toISOString());
  });

  it('keeps held items across a restart and delivers them at the first boundary after start', () => {
    service.hold(finished());
    service.dispose();
    db.close();
    clock.t = at(16, 40);
    db = openDatabase(path);
    migrate(db);
    service = make();
    expect(service.status()).toMatchObject({ held: 1, nextAt: new Date(at(17, 0)).toISOString() });
    expect(delivered).toEqual([]);
    clock.advance(20 * MIN);
    expect(delivered).toHaveLength(1);
  });

  it('notices a late timer (sleep) and delivers when it next looks', () => {
    service.hold(finished());
    // The computer slept through the boundary: the clock jumps, the timer fires late.
    clock.t = at(15, 10);
    clock.advance(MIN);
    expect(delivered).toHaveLength(1);
    expect(service.status().nextAt).toBe(new Date(at(15, 30)).toISOString());
  });

  it('says every change', () => {
    statuses = [];
    service.hold(finished());
    expect(statuses.at(-1)).toMatchObject({ held: 1 });
    service.deliverNow();
    expect(statuses.at(-1)).toMatchObject({ held: 0 });
  });
});
