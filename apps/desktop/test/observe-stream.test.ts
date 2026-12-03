import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostApi, STREAM_LIMITS, type NewSessionEvent, type Session, type SessionState } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { recentStream } from '../src/host/observe-stream.ts';
import { removeTemp } from './cleanup.ts';

/** WA-16: `observe.recent`, the stream's backfill from stored events, with the fake agent and with stored rows. */

let root: string;
let repo: string;
let host: Host;

const ID = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-stream-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ID });
  host = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
});

afterEach(async () => {
  await host.dispose();
  removeTemp(root);
});

function waitFor<T>(check: () => T | undefined | null | false, timeoutMs = 30_000): Promise<T> {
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

const state = (id: string): SessionState => host.repos.sessions.require(id).state;
const text = (t: string) => [{ type: 'text' as const, text: t }];
const recent = async (workspaceId: string) => hostApi['observe.recent'].output.parse(await host.handlers['observe.recent']({ workspaceId }));

/** A stored session with no agent behind it, for the limits. */
function storedSession(workspaceId: string, id: string, state: SessionState = 'landed'): Session {
  const s: Session = {
    id,
    workspaceId,
    agentId: 'fake',
    title: id,
    state,
    baseCommit: null,
    branch: null,
    worktreePath: null,
    permissionProfile: 'ask',
    sandboxState: 'not-sandboxed',
    containment: 'none',
    inPlace: false,
    compareGroup: null,
    benchRunId: null,
    agentSessionId: null,
    workItemRef: null,
    createdAt: new Date().toISOString(),
    endedAt: null,
  };
  host.repos.sessions.insert(s);
  return s;
}

const commandPair = (sessionId: string, n: number): NewSessionEvent[] => [
  { sessionId, type: 'command.started', terminalId: `t${n}`, command: `step ${n}`, cwd: '.' },
  { sessionId, type: 'command.exited', terminalId: `t${n}`, exitCode: 0, signal: null, output: '', truncated: false, killed: false },
];

describe('observe.recent (WA-16)', () => {
  it('returns the lines of two fake-agent sessions in time order, with who answered, a failed command and a failed turn', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const a = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text('read README.md\nedit a.txt x\nask npm test\nsay Done. More text.'), permissionProfile: 'ask', bringChanges: false });
    await waitFor(() => state(a.id) === 'waiting-on-user');
    const req = host.repos.events.list(a.id).find((e) => e.type === 'permission.requested');
    if (req?.type !== 'permission.requested') throw new Error('no request');
    await host.handlers['sessions.answerPermission']({ sessionId: a.id, requestId: req.requestId, optionId: req.options.find((o) => o.kind === 'allow_once')!.optionId });
    await waitFor(() => state(a.id) === 'ready');

    const b = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text('cmd pnpm test auth\nfail boom'), permissionProfile: 'auto-edit', bringChanges: false });
    await waitFor(() => host.repos.events.list(b.id).some((e) => e.type === 'turn.ended') && state(b.id) !== 'working');

    const { entries } = await recent(ws.id);
    const of = (id: string) => entries.filter((e) => e.sessionId === id).map((e) => e.text);
    expect(of(a.id)).toEqual(
      expect.arrayContaining(['Turn 1 started', 'Edited a.txt', 'Asks: Run npm test · Needs you', 'Done.', 'Turn 1 finished']),
    );
    expect(of(a.id).some((t) => t.startsWith('Allowed by you'))).toBe(true);
    // Reads are lines too; the renderer leaves them out until "Reads and searches" is on.
    expect(of(a.id)).toContain('Read README.md');
    expect(of(b.id)).toEqual(expect.arrayContaining(['Started pnpm test auth', 'pnpm test auth failed', 'Turn 1 stopped with an error']));
    expect(entries.find((e) => e.text === 'pnpm test auth failed')?.failed).toBe(true);
    // Time order across both sessions, and every line names an item of its session or none.
    const times = entries.map((e) => e.at);
    expect(times).toEqual([...times].sort());
    expect(entries.findIndex((e) => e.sessionId === b.id)).toBeGreaterThan(entries.findIndex((e) => e.text === 'Turn 1 finished'));
    expect(entries.find((e) => e.text === 'Edited a.txt')?.itemKey).toMatch(/^tool:/);
  }, 60_000);

  it('holds the limits with 30 sessions and leaves out other workspaces and deleted history', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    // 30 sessions, 25 commands each; the newest has 150, more than the per-session cap. Each append is its own
    // SQLite write, so fewer events keep this inside the time limit on Windows CI disks.
    for (let s = 0; s < 30; s++) {
      storedSession(ws.id, `s${String(s).padStart(2, '0')}`);
      const commands = s === 29 ? 150 : 25;
      for (let n = 0; n < commands; n++) for (const e of commandPair(`s${String(s).padStart(2, '0')}`, n)) host.repos.events.append(e);
    }
    const other = mkdtempSync(join(root, 'other-'));
    await git(['init', '-q', '-b', 'main'], { cwd: other });
    await git(['commit', '-q', '--allow-empty', '-m', 'init'], { cwd: other, env: ID });
    const ws2 = await host.handlers['workspace.open']({ path: other });
    storedSession(ws2.id, 'elsewhere');
    for (const e of commandPair('elsewhere', 0)) host.repos.events.append(e);

    const { entries } = await recent(ws.id);
    expect(entries).toHaveLength(STREAM_LIMITS.backfill);
    const sessions = new Set(entries.map((e) => e.sessionId));
    expect(sessions.has('elsewhere')).toBe(false);
    // The newest sessions by activity: the last ones written.
    expect(sessions.has('s29')).toBe(true);
    expect(sessions.has('s00')).toBe(false);
    for (const id of sessions) expect(entries.filter((e) => e.sessionId === id).length).toBeLessThanOrEqual(STREAM_LIMITS.perSession);

    // HI-13: deleting history removes those sessions' lines.
    await host.handlers['sessions.deleteEnded']({ workspaceId: ws.id, sessionIds: ['s29'] });
    const after = await recent(ws.id);
    expect(after.entries.some((e) => e.sessionId === 's29')).toBe(false);
  }, 120_000);

  it('reads at most the newest events of each of at most 24 sessions', () => {
    const asked: { sessions: number; tails: [string, number][] } = { sessions: 0, tails: [] };
    const store = {
      latestSessions: (_ws: string, limit: number) => {
        asked.sessions = limit;
        return [{ sessionId: 'x', lastTs: '2026-12-01T10:00:00.000Z' }];
      },
      tail: (sessionId: string, limit: number) => {
        asked.tails.push([sessionId, limit]);
        return [];
      },
    };
    expect(recentStream(store, 'w')).toEqual({ entries: [] });
    expect(asked).toEqual({ sessions: 24, tails: [['x', 1500]] });
  });

  it.skipIf(!process.env.ADE_BENCH)('bench: 24 sessions of 5,000 events under 150 ms', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    for (let s = 0; s < 24; s++) {
      const id = `b${s}`;
      storedSession(ws.id, id);
      for (let n = 0; n < 2500; n++) for (const e of commandPair(id, n)) host.repos.events.append(e);
    }
    // The host is a long-running process: one call first, as the stream is opened again and again.
    recentStream(host.repos.events, ws.id);
    const started = performance.now();
    const { entries } = recentStream(host.repos.events, ws.id);
    const ms = performance.now() - started;
    const t0 = performance.now();
    for (let s = 0; s < 24; s++) host.repos.events.tail(`b${s}`, 1500);
    console.log(`reading alone: ${(performance.now() - t0).toFixed(1)} ms`);
    console.log(`observe.recent: 24 x 5,000 events in ${ms.toFixed(1)} ms`);
    expect(entries).toHaveLength(400);
    expect(ms).toBeLessThan(150);
  }, 600_000);
});
