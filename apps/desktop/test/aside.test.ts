import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import type { AgentRuntime } from '@ade/acp-client';
import { ASIDE_LIMITS, type SessionEvent } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { asideFold, isAsideEvent } from '@ade/session-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { AsideService } from '../src/host/aside-service.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;
const userData = () => join(root, 'userData');
const make = () => createHost({ userData: userData(), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-aside-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo });
  host = make();
});

afterEach(async () => {
  delete process.env.ADE_FAKE_FORK;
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

const text = (t: string) => [{ type: 'text' as const, text: t }];
const events = (id: string) => host.repos.events.list(id);
const conversation = (id: string) => events(id).filter((e) => !isAsideEvent(e));
const settled = (id: string, asideId: string) =>
  waitFor(() => events(id).find((e): e is Extract<SessionEvent, { type: 'aside.answered' | 'aside.failed' }> => (e.type === 'aside.answered' || e.type === 'aside.failed') && e.asideId === asideId));

async function start(prompt: string, until: (id: string) => boolean) {
  const ws = await host.handlers['workspace.open']({ path: repo });
  const session = await host.sessions.create({ workspaceId: ws.id, agentId: 'fake', prompt: text(prompt), permissionProfile: 'ask' });
  await waitFor(() => until(session.id));
  return host.repos.sessions.require(session.id);
}
const ready = (turns: number) => (id: string) => host.repos.sessions.require(id).state === 'ready' && host.repos.turns.list(id).filter((t) => t.endedAt).length >= turns;

describe('SR-12 Ask aside', () => {
  it('answers while the session hangs mid-turn and sends nothing to the running conversation', async () => {
    // The reply streams but is stored only when the turn ends, so wait for its words in the protocol log.
    const s = await start('scenario hang', (id) => host.repos.sessions.require(id).state === 'working' && host.sessions.protocol(id).some((m) => m.body.includes('hang')) && host.sessions.protocol(id).filter((m) => m.body.includes('agent_message_chunk')).length >= 3);
    const before = conversation(s.id);
    const protocolBefore = host.sessions.protocol(s.id).length;

    const { asideId } = await host.handlers['aside.ask']({ sessionId: s.id, question: 'say The tests are still running.', followUpOf: null });
    const done = await settled(s.id, asideId);
    expect(done).toMatchObject({ type: 'aside.answered', text: 'The tests are still running.', refused: 0 });

    // Nothing reached the running session: no prompt, no cancel, no message; it is still working.
    expect(host.repos.sessions.require(s.id).state).toBe('working');
    expect(host.sessions.protocol(s.id).length).toBe(protocolBefore);
    expect(conversation(s.id)).toEqual(before);
    expect(events(s.id).filter((e) => e.type === 'user.message')).toHaveLength(1);

    // The brief was sent (no fork while a prompt is in flight), verbatim and within 24 KB.
    const asked = events(s.id).find((e) => e.type === 'aside.asked')!;
    // Sandboxed where the OS enforces it (bubblewrap on the Linux runners), otherwise not: the aside says which.
    const contained = host.repos.sessions.require(s.id).containment !== 'none';
    expect(asked).toMatchObject({ mode: 'brief', asOf: { turn: 1 }, sandbox: contained ? 'sandboxed' : 'not-sandboxed' });
    if (asked.type !== 'aside.asked') throw new Error('unreachable');
    expect(asked.context).toContain("The task, in the user's words:\n> scenario hang");
    expect(asked.contextBytes).toBeLessThanOrEqual(ASIDE_LIMITS.briefBytes);

    // The answer is listed for the pane, and the temporary worktree is gone.
    const [view] = asideFold(await host.handlers['aside.list']({ sessionId: s.id }));
    expect(view).toMatchObject({ status: 'answered', answer: 'The tests are still running.', mode: 'brief' });
    const tmp = join(userData(), 'aside-tmp');
    await waitFor(() => !host.asides.isRunning(asideId));
    expect(existsSync(tmp) ? readdirSync(tmp) : []).toEqual([]);
    expect(relative(repo, tmp).startsWith('..')).toBe(true);
  });

  it('runs in a temporary copy holding the uncommitted state; its writes never reach the session worktree, and permission requests are refused', async () => {
    const s = await start('edit work.txt from session', ready(1));
    const worktree = s.worktreePath!;
    expect(readFileSync(join(worktree, 'work.txt'), 'utf8')).toBe('from session');
    const script = [
      // The aside sees the uncommitted file: "from session" is 12 characters.
      `run "${process.execPath}" -e "process.stdout.write(require('fs').readFileSync('work.txt','utf8'))"`,
      'edit work.txt from aside',
      'edit aside-only.txt written by the aside',
      'ask npm test',
      'say I changed nothing that matters.',
    ].join('\n');
    const { asideId } = await host.handlers['aside.ask']({ sessionId: s.id, question: script, followUpOf: null });
    const done = await settled(s.id, asideId);
    expect(done.type).toBe('aside.answered');
    if (done.type !== 'aside.answered') throw new Error('unreachable');
    expect(done.text).toContain('Command exited with 0; 12 characters of output.');
    expect(done.refused).toBe(1);
    expect(readFileSync(join(worktree, 'work.txt'), 'utf8')).toBe('from session');
    expect(existsSync(join(worktree, 'aside-only.txt'))).toBe(false);
    expect(existsSync(join(repo, 'aside-only.txt'))).toBe(false);
    await waitFor(() => !host.asides.isRunning(asideId));
    expect((await git(['worktree', 'list'], { cwd: repo })).split('\n').filter(Boolean)).toHaveLength(2);
  });

  it("forks the agent's conversation when it advertises session/fork, and the answer survives a restart", async () => {
    process.env.ADE_FAKE_FORK = '1';
    const s = await start('say hi', ready(1));
    const { asideId } = await host.handlers['aside.ask']({ sessionId: s.id, question: 'meta', followUpOf: null });
    const done = await settled(s.id, asideId);
    expect(done.type).toBe('aside.answered');
    const asked = events(s.id).find((e) => e.type === 'aside.asked');
    expect(asked).toMatchObject({ mode: 'fork', context: null, contextBytes: 0 });
    if (done.type === 'aside.answered') expect(done.text).toContain(`"forkedFrom":"${host.repos.sessions.require(s.id).agentSessionId}"`);

    // A follow-up is another single aside that includes the earlier question and answer.
    const follow = await host.handlers['aside.ask']({ sessionId: s.id, question: 'say A follow-up answer.', followUpOf: asideId });
    expect(await settled(s.id, follow.asideId)).toMatchObject({ type: 'aside.answered', text: 'A follow-up answer.' });
    await host.handlers['aside.pin']({ sessionId: s.id, asideId, on: true });

    await host.dispose();
    host = make();
    const asides = asideFold(await host.handlers['aside.list']({ sessionId: s.id }));
    expect(asides.map((a) => [a.id, a.status, a.pinned])).toEqual([
      [asideId, 'answered', true],
      [follow.asideId, 'answered', false],
    ]);
    expect(asides[1]!.followUpOf).toBe(asideId);
    await host.handlers['aside.delete']({ sessionId: s.id, asideId });
    expect(asideFold(await host.handlers['aside.list']({ sessionId: s.id })).map((a) => a.id)).toEqual([follow.asideId]);
  });

  it('runs at most two per session, cancels without sending anything, and closes asides left running at restart', async () => {
    const s = await start('say hi', ready(1));
    const ask = (_rt: AgentRuntime, opts: { signal?: AbortSignal }) =>
      new Promise<never>((_, reject) => opts.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
    const service = new AsideService({
      repos: host.repos,
      sessions: host.sessions,
      runtimes: new Map([['fake', { sandboxFor: () => 'not-sandboxed' } as unknown as AgentRuntime]]),
      bus: host.bus,
      tmpRoot: join(root, 'lanes'),
      baseEnv: () => ({}),
      // A contained session (bubblewrap on Linux) needs a wrapper; the stand-in ask never uses it.
      sandbox: () => ({ wrapperFor: async () => ({ kind: 'bubblewrap', foreign: false, toAgentPath: (p: string) => p, toHostPath: (p: string) => p }) }) as never,
      ask: ask as never,
    });
    // Three asks at once: the limit holds even while the first two are still preparing.
    const [first, second, third] = await Promise.allSettled([service.ask(s.id, 'one'), service.ask(s.id, 'two'), service.ask(s.id, 'three')]);
    expect([first.status, second.status]).toEqual(['fulfilled', 'fulfilled']);
    expect(third).toMatchObject({ status: 'rejected', reason: { code: 'busy' } });
    const a = (first as PromiseFulfilledResult<{ asideId: string }>).value;
    await expect(service.ask(s.id, 'four')).rejects.toMatchObject({ code: 'busy' });
    expect(service.cancel(a.asideId)).toBe(true);
    expect(await settled(s.id, a.asideId)).toMatchObject({ type: 'aside.failed', failure: 'cancelled' });
    await service.dispose();
    // An aside recorded as asked with no end (ADE quit) is closed on the next start.
    host.sessions.record(s.id, { type: 'aside.asked', asideId: 'left', question: 'q', followUpOf: null, mode: 'brief', context: '', contextBytes: 0, asOf: { turn: 1, step: 1 }, sandbox: 'not-sandboxed' });
    await service.recover();
    expect(await settled(s.id, 'left')).toMatchObject({ type: 'aside.failed', failure: 'closed' });
    expect(events(s.id).filter((e) => e.type === 'user.message')).toHaveLength(1);
  });
});
