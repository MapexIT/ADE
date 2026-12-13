import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AwakeAuditMessage, AwakeInput, AwakeStatus, PowerEventMessage, SessionState } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { StayAwake, TestPowerSource, type Blocker } from '../src/main/awake.ts';
import { projectSession } from '@ade/session-core';
import { removeTemp } from './cleanup.ts';

/** A blocker that records what ADE asked for; `refuse` makes the OS say no. */
function fakeBlocker() {
  const started = new Set<number>();
  let next = 1;
  const calls: string[] = [];
  const b = {
    refuse: false,
    calls,
    active: () => started.size,
    start: () => {
      const id = next++;
      calls.push(`start ${id}`);
      if (!b.refuse) started.add(id);
      return id;
    },
    stop: (id: number) => {
      calls.push(`stop ${id}`);
      started.delete(id);
    },
    isStarted: (id: number) => started.has(id),
  };
  return b satisfies Blocker & { refuse: boolean };
}

function controller(clock = { t: Date.parse('2026-12-01T10:00:00.000Z') }) {
  const blocker = fakeBlocker();
  const power = new TestPowerSource();
  const statuses: AwakeStatus[] = [];
  const audit: AwakeAuditMessage[] = [];
  const posted: PowerEventMessage[] = [];
  const notes: string[] = [];
  const c = new StayAwake({ blocker, power, now: () => clock.t, onStatus: (s) => statuses.push(s), onAudit: (m) => audit.push(m), onPower: (m) => posted.push(m), notify: (b) => notes.push(b) });
  const report = (states: SessionState[], settings: Partial<AwakeInput['settings']> = {}) => c.update({ states, settings: { mode: 'working', notOnBattery: false, ...settings } });
  return { c, blocker, power, statuses, audit, posted, notes, report, clock };
}

describe('PL-16 stay-awake controller in main', () => {
  it('holds only while a session works, and writes start and end to the audit log', () => {
    const { c, blocker, statuses, audit, report } = controller();
    report(['ready']);
    expect(blocker.active()).toBe(0);
    report(['working', 'queued']);
    expect(blocker.active()).toBe(1);
    expect(c.status).toMatchObject({ holding: true, reason: 'holding', sessions: 2 });
    report(['working']);
    expect(blocker.calls).toEqual(['start 1']);
    expect(c.status.sessions).toBe(1);
    report(['waiting-on-user', 'ready']);
    expect(blocker.active()).toBe(0);
    expect(c.status).toMatchObject({ holding: false, reason: 'idle' });
    expect(audit.map((a) => a.action)).toEqual(['awake.hold_started', 'awake.hold_ended']);
    expect(statuses.map((s) => s.sessions)).toEqual([2, 1, 0]);
    // "While working or waiting for you" keeps the waiting session's hold.
    report(['waiting-on-user'], { mode: 'working-or-waiting' });
    expect(blocker.active()).toBe(1);
    report(['working'], { mode: 'off' });
    expect(blocker.active()).toBe(0);
    expect(c.status.reason).toBe('off');
  });

  it('never claims a hold the OS refused', () => {
    const { c, blocker, report } = controller();
    blocker.refuse = true;
    report(['working']);
    expect(c.status).toMatchObject({ holding: false, reason: 'refused', sessions: 1 });
    // The refused blocker is not left behind; the next report asks again.
    expect(blocker.calls).toEqual(['start 1', 'stop 1']);
    blocker.refuse = false;
    report(['working']);
    expect(c.status).toMatchObject({ holding: true, reason: 'holding' });
  });

  it('lets go on battery when asked, and says so once', () => {
    const { c, blocker, power, notes, report } = controller();
    report(['working'], { notOnBattery: true });
    expect(blocker.active()).toBe(1);
    power.setBattery(true);
    expect(blocker.active()).toBe(0);
    expect(c.status).toMatchObject({ holding: false, reason: 'battery', onBattery: true });
    report(['working', 'working'], { notOnBattery: true });
    power.setBattery(true);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/on battery/);
    power.setBattery(false);
    expect(blocker.active()).toBe(1);
    // Without the box, battery changes nothing.
    report(['working'], { notOnBattery: false });
    power.setBattery(true);
    expect(blocker.active()).toBe(1);
  });

  it('measures the sleep between suspend and resume and tells the host', () => {
    const { power, posted, clock } = controller();
    power.suspend();
    clock.t += 2 * 3_600_000 + 10 * 60_000;
    power.resume();
    expect(posted).toEqual([
      { type: 'power', event: 'suspend', at: '2026-12-01T10:00:00.000Z', sleptMs: 0 },
      { type: 'power', event: 'resume', at: '2026-12-01T12:10:00.000Z', sleptMs: 7_800_000 },
    ]);
    // The test stand-in may say how long it slept.
    power.resume(5000);
    expect(posted.at(-1)).toMatchObject({ event: 'resume', sleptMs: 5000 });
  });
});

let root: string;
let host: Host | null = null;
afterEach(async () => {
  await host?.dispose();
  host = null;
  removeTemp(root);
});

const ID = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
function waitFor<T>(check: () => T | undefined | null | false, timeoutMs = 20_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const v = check();
      if (v) return resolve(v);
      if (Date.now() - started > timeoutMs) return reject(new Error('timed out waiting'));
      setTimeout(tick, 20);
    };
    tick();
  });
}

async function hangingSession() {
  root = mkdtempSync(join(tmpdir(), 'ade-awake-'));
  const repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ID });
  const h = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
  host = h;
  const ws = await h.handlers['workspace.open']({ path: repo });
  return { h, ws };
}

describe('PL-16 sleep in the host', () => {
  it('records suspend and resume on live sessions, the timeline line and Catch up', async () => {
    const { h, ws } = await hangingSession();
    const s = await h.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: [{ type: 'text', text: 'say Starting a long task.\nhang' }], permissionProfile: 'ask', bringChanges: false });
    await waitFor(() => h.repos.sessions.require(s.id).state === 'working' && h.repos.turns.list(s.id).length === 1);
    expect(h.sessions.systemSuspended('2026-12-01T10:00:00.000Z')).toBe(1);
    expect(h.sessions.systemResumed('2026-12-01T12:10:00.000Z', 7_800_000)).toBe(1);
    const events = h.repos.events.list(s.id);
    expect(events.filter((e) => e.type.startsWith('system.')).map((e) => e.type)).toEqual(['system.suspended', 'system.resumed']);
    const view = projectSession(events);
    expect(view.items.some((i) => i.kind === 'notice' && i.text === 'The computer slept for 2 h 10 min')).toBe(true);
    const items = await h.handlers['catchUp.list']({ workspaceId: ws.id });
    expect(items.find((i) => i.sessionId === s.id)?.lines).toContain('Slept while working: the computer slept for 2 h 10 min.');
    await h.handlers['sessions.cancel']({ sessionId: s.id });
  }, 30_000);

  it('pushes the turn limit back by the time the computer slept (HI-04)', async () => {
    const { h, ws } = await hangingSession();
    await h.handlers['settings.set']({ key: 'limits', value: { maxTurns: 50, maxTurnMinutes: 0.03 } }); // 1.8 s
    const s = await h.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: [{ type: 'text', text: 'hang' }], permissionProfile: 'ask', bringChanges: false });
    await waitFor(() => h.repos.turns.list(s.id).length === 1);
    const started = Date.now();
    await pause(1500);
    h.sessions.systemSuspended(new Date().toISOString());
    h.sessions.systemResumed(new Date().toISOString(), 1500);
    const limitHit = () => h.repos.events.list(s.id).some((e) => e.type === 'notice' && e.text.includes('minute limit'));
    // Without the sleep the limit (1.8 s plus the 2 s check) would have cancelled the turn by now.
    await pause(Math.max(0, 4300 - (Date.now() - started)));
    expect(limitHit()).toBe(false);
    await waitFor(limitHit, 10_000);
    expect(Date.now() - started).toBeGreaterThanOrEqual(5000);
  }, 30_000);

  it('rejects a stay-awake setting that is not valid', async () => {
    const { h } = await hangingSession();
    await expect(Promise.resolve().then(() => h.handlers['settings.set']({ key: 'power.stayAwake', value: { mode: 'always' } }))).rejects.toThrow(/not valid/);
    await h.handlers['settings.set']({ key: 'power.stayAwake', value: { mode: 'off' } });
    expect((await h.handlers['settings.get']({ key: 'power.stayAwake' })).value).toEqual({ mode: 'off', notOnBattery: false });
  });
});
