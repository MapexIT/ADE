import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentQuota, NeedsYouItem, QuotaSessionView, SessionEvent, SessionEventOf } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import type { QuotaClock } from '../src/host/quota-watch.ts';
import { removeTemp } from './cleanup.ts';

/** A clock the test moves by hand: armed resumes fire only when `advance` passes their time. */
class ManualClock implements QuotaClock {
  t = Date.now();
  private timers: { at: number; fn: () => void; id: number }[] = [];
  private next = 1;
  now = () => this.t;
  setTimeout = (fn: () => void, ms: number) => {
    const id = this.next++;
    this.timers.push({ at: this.t + ms, fn, id });
    return id;
  };
  clearTimeout = (h: unknown) => {
    this.timers = this.timers.filter((x) => x.id !== h);
  };
  advance(ms: number) {
    this.t += ms;
    for (;;) {
      const due = this.timers.filter((x) => x.at <= this.t).sort((a, b) => a.at - b.at)[0];
      if (!due) return;
      this.timers = this.timers.filter((x) => x !== due);
      due.fn();
    }
  }
}

let root: string;
let repo: string;
let host: Host;
let clock: ManualClock;

const ID = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };

const makeHost = () =>
  createHost({
    userData: join(root, 'userData'),
    node: { command: process.execPath, args: [] },
    nodeEnv: {},
    fakeAgentEntry: FAKE_AGENT_ENTRY,
    fakeStandIns: ['codex'],
    quotaClock: clock,
  });

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-quota-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ID });
  clock = new ManualClock();
  host = makeHost();
});

afterEach(async () => {
  await host.dispose();
  removeTemp(root);
});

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

const text = (t: string) => [{ type: 'text' as const, text: t }];

async function start(prompt: string) {
  const ws = await host.handlers['workspace.open']({ path: repo });
  return host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text(prompt), permissionProfile: 'ask', bringChanges: false });
}

const events = (id: string) => host.repos.events.list(id);
const ofType = <T extends SessionEvent['type']>(id: string, type: T) => events(id).filter((e): e is SessionEventOf<T> => e.type === type);
const turnsEnded = (id: string) => ofType(id, 'turn.ended').length;
const ready = (id: string, turns = 1) => waitFor(() => turnsEnded(id) >= turns && host.repos.sessions.get(id)?.state === 'ready');
const reachedCount = (id: string, n = 1) => waitFor(() => ofType(id, 'quota.reached').length >= n);
// The host answers these synchronously.
const view = (sessionId: string) => host.handlers['quota.get']({ sessionId }) as QuotaSessionView;
const agentsNow = () => host.handlers['quota.agents']({}) as AgentQuota[];
const userOrigins = (id: string) => ofType(id, 'user.message').map((e) => e.origin ?? 'composer');

describe('SR-11 usage limit with the fake agent', () => {
  it('a limit error gives quota.reached with the reset time, an inbox item and one notification', async () => {
    const notes: { title: string; body: string }[] = [];
    host.bus.on('notify', (n) => notes.push(n));
    let inbox: NeedsYouItem[] = [];
    host.bus.on('inbox.changed', (i) => (inbox = i));
    const before = clock.now();
    const session = await start('fail Usage limit reached. Try again in 2 seconds.');
    const [found] = await reachedCount(session.id).then(() => ofType(session.id, 'quota.reached'));
    expect(found).toMatchObject({ kind: 'usage', agentId: 'fake', confidence: 'error', quote: 'Usage limit reached. Try again in 2 seconds.' });
    expect(new Date(found!.resetAt!).getTime() - before).toBeGreaterThanOrEqual(2000);
    expect(new Date(found!.resetAt!).getTime() - before).toBeLessThan(10_000);
    const current = view(session.id);
    expect(current.reached?.seq).toBe(found!.seq);
    await waitFor(() => inbox.some((i) => i.kind === 'quota'));
    expect(inbox.find((i) => i.kind === 'quota')).toMatchObject({ sessionId: session.id, title: 'Fake agent reached its usage limit' });
    expect(notes.filter((n) => n.title === 'Fake agent reached its usage limit')).toHaveLength(1);
    expect(notes.find((n) => n.title === 'Fake agent reached its usage limit')!.body).toContain('1 session stopped.');
  }, 40_000);

  it('a plain failure is not a limit', async () => {
    const session = await start('fail The fake agent failed on purpose.');
    await ready(session.id);
    await new Promise((r) => setTimeout(r, 100));
    expect(ofType(session.id, 'quota.reached')).toHaveLength(0);
  }, 40_000);

  it('arming then advancing the clock sends the message with origin quota-resume', async () => {
    const session = await start('fail Usage limit reached. Try again in 2 seconds.');
    await reachedCount(session.id);
    await ready(session.id);
    const at = new Date(clock.now() + 60_000).toISOString();
    host.handlers['quota.arm']({ sessionId: session.id, at, message: 'say Back at work.', retries: 0 });
    expect(view(session.id).armed).toMatchObject({ at, message: 'say Back at work.', retriesLeft: 0 });
    clock.advance(30_000);
    expect(ofType(session.id, 'quota.resumed')).toHaveLength(0);
    clock.advance(31_000);
    expect(ofType(session.id, 'quota.resumed')).toEqual([expect.objectContaining({ attempt: 1 })]);
    await ready(session.id, 2);
    expect(userOrigins(session.id).at(-1)).toBe('quota-resume');
    // The turn ended without a limit, so the session is no longer stopped.
    expect(view(session.id)).toMatchObject({ reached: null, armed: null });
  }, 40_000);

  it('a second failure with retries 0 arms nothing; with retries 2 it re-arms once more', async () => {
    const session = await start('fail Usage limit reached. Try again in 2 seconds.');
    await reachedCount(session.id);
    await ready(session.id);
    host.handlers['quota.arm']({ sessionId: session.id, at: new Date(clock.now() + 1000).toISOString(), message: 'fail Usage limit reached. Try again in 5 seconds.', retries: 0 });
    clock.advance(1000);
    await reachedCount(session.id, 2);
    await ready(session.id, 2);
    await new Promise((r) => setTimeout(r, 50));
    expect(view(session.id).armed).toBeNull();

    host.handlers['quota.arm']({ sessionId: session.id, at: new Date(clock.now() + 1000).toISOString(), message: 'fail Usage limit reached. Try again in 5 seconds.', retries: 2 });
    clock.advance(1000);
    await reachedCount(session.id, 3);
    const armed = await waitFor(() => view(session.id).armed);
    expect(armed).toMatchObject({ retriesLeft: 1, message: 'fail Usage limit reached. Try again in 5 seconds.' });
    expect(ofType(session.id, 'quota.resumed').at(-1)).toMatchObject({ attempt: 1 });
  }, 60_000);

  it('a manual prompt before the time cancels the resume', async () => {
    const session = await start('fail Usage limit reached. Try again in 2 seconds.');
    await reachedCount(session.id);
    await ready(session.id);
    host.handlers['quota.arm']({ sessionId: session.id, at: new Date(clock.now() + 60_000).toISOString(), message: 'say resumed', retries: 0 });
    await host.handlers['sessions.prompt']({ sessionId: session.id, content: text('say I carry on myself') });
    await waitFor(() => ofType(session.id, 'quota.resume_cancelled').length);
    expect(ofType(session.id, 'quota.resume_cancelled')[0]).toMatchObject({ reason: 'continued' });
    await ready(session.id, 2);
    clock.advance(120_000);
    expect(ofType(session.id, 'quota.resumed')).toHaveLength(0);
  }, 40_000);

  it('restarting the host with an armed resume in the past marks it missed and sends nothing', async () => {
    const session = await start('fail Usage limit reached. Try again in 2 seconds.');
    await reachedCount(session.id);
    await ready(session.id);
    host.handlers['quota.arm']({ sessionId: session.id, at: new Date(clock.now() + 60_000).toISOString(), message: 'say resumed', retries: 0 });
    await host.dispose();
    clock = new ManualClock();
    clock.t += 5 * 60_000;
    host = makeHost();
    expect(ofType(session.id, 'quota.resume_cancelled')).toEqual([expect.objectContaining({ reason: 'missed' })]);
    expect(view(session.id)).toMatchObject({ missed: true, armed: null });
    expect(host.sessions.inbox().find((i) => i.kind === 'quota')?.title).toBe('The resume time passed while ADE was closed');
    clock.advance(10 * 60_000);
    expect(ofType(session.id, 'quota.resumed')).toHaveLength(0);
    expect(userOrigins(session.id)).not.toContain('quota-resume');
  }, 40_000);

  it('a timer that fires more than an hour late (the machine slept) sends nothing', async () => {
    const session = await start('fail Usage limit reached. Try again in 2 seconds.');
    await reachedCount(session.id);
    await ready(session.id);
    host.handlers['quota.arm']({ sessionId: session.id, at: new Date(clock.now() + 60_000).toISOString(), message: 'say resumed', retries: 0 });
    clock.advance(2 * 3_600_000);
    expect(ofType(session.id, 'quota.resume_cancelled')).toEqual([expect.objectContaining({ reason: 'missed' })]);
    expect(ofType(session.id, 'quota.resumed')).toHaveLength(0);
  }, 40_000);

  it('two sessions of the same agent give one AgentQuota with both ids, and armAll arms both', async () => {
    const a = await start('fail Usage limit reached. Try again in 2 hours.');
    const b = await start('fail Usage limit reached. Try again in 2 hours.');
    await reachedCount(a.id);
    await reachedCount(b.id);
    const [q] = agentsNow();
    expect(q).toMatchObject({ agentId: 'fake', kind: 'usage' });
    expect(q!.sessions.sort()).toEqual([a.id, b.id].sort());
    const at = new Date(clock.now() + 3 * 3_600_000).toISOString();
    expect((host.handlers['quota.armAll']({ agentId: 'fake', at }) as { sessionIds: string[] }).sessionIds.sort()).toEqual([a.id, b.id].sort());
    expect(view(a.id).armed?.message).toBe('Continue where you stopped.');
    expect(host.sessions.inbox().filter((i) => i.kind === 'quota')).toHaveLength(0);
  }, 40_000);

  it('out of credits gives kind credit, and arming is refused', async () => {
    const session = await start('fail You are out of credits.');
    const [found] = await reachedCount(session.id).then(() => ofType(session.id, 'quota.reached'));
    expect(found).toMatchObject({ kind: 'credit', resetAt: null });
    expect(() => host.handlers['quota.arm']({ sessionId: session.id, at: new Date(clock.now() + 1000).toISOString(), message: 'go', retries: 0 })).toThrow(
      /out of credit/,
    );
  }, 40_000);

  it('Not a limit dismisses the card and the agent-wide state; Mark as usage limit adds one by hand', async () => {
    const session = await start('fail Usage limit reached. Try again in 2 hours.');
    await reachedCount(session.id);
    host.handlers['quota.dismiss']({ sessionId: session.id });
    expect(ofType(session.id, 'quota.resume_cancelled').at(-1)).toMatchObject({ reason: 'not-a-limit' });
    expect(agentsNow()).toEqual([]);
    host.handlers['quota.mark']({ sessionId: session.id, kind: 'usage', resetAt: new Date(clock.now() + 3_600_000).toISOString() });
    expect(ofType(session.id, 'quota.reached').at(-1)).toMatchObject({ confidence: 'manual', kind: 'usage' });
    expect(agentsNow()).toHaveLength(1);
  }, 40_000);

  it('a short closing reply is read; a long one is not', async () => {
    const short = await start("say You've hit your usage limit. Try again at 3:05 PM.");
    await reachedCount(short.id);
    expect(ofType(short.id, 'quota.reached')[0]).toMatchObject({ kind: 'usage', confidence: 'message' });
    const long = await start(`say ${'Rate limits matter: on 429 we back off and retry the request later. '.repeat(8)}`);
    await ready(long.id);
    await new Promise((r) => setTimeout(r, 100));
    expect(ofType(long.id, 'quota.reached')).toHaveLength(0);
  }, 40_000);

  it('switchPreview has the cut-off section with the changed file; handOff starts the other agent in the same worktree', async () => {
    const session = await start('edit notes.txt half done\nfail Usage limit reached. Try again in 2 hours.');
    await reachedCount(session.id);
    await ready(session.id);
    const preview = await host.handlers['quota.switchPreview']({ sessionId: session.id });
    expect(preview.cutOffFiles).toEqual(['notes.txt']);
    expect(preview.text).toContain('The last turn was cut off by a usage limit. These files changed in it:\n- notes.txt');
    expect(preview.agents.find((a) => a.agentId === 'codex')).toMatchObject({ ready: true, quota: null });
    const after = await host.handlers['sessions.handOff']({ sessionId: session.id, agentId: 'codex', note: preview.text });
    expect(after.agentId).toBe('codex');
    expect(after.worktreePath).toBe(session.worktreePath);
    expect(ofType(session.id, 'quota.resume_cancelled').at(-1)).toMatchObject({ reason: 'handed-off' });
    await ready(session.id, 2);
    const handed = ofType(session.id, 'user.message').at(-1)!.content.map((b) => ('text' in b ? b.text : '')).join('');
    expect(handed).toContain('The user says: Fake agent stopped before finishing.');
    expect(handed).toContain('- notes.txt');
  }, 60_000);
});
