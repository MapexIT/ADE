import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { SessionState } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RUN_IN_PLACE_SETTING } from '../src/host/session-service.ts';
import { createHost, type Host } from '../src/host/app.ts';
import { askStream } from '../src/host/one-shot.ts';
import { removeTemp } from './cleanup.ts';

/** The session lifecycle against hostile agents and hostile timing (bug hunt). */

let root: string;
let repo: string;
let host: Host;

const ID = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };

const makeHost = () => createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-life-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ID });
  host = makeHost();
});

afterEach(async () => {
  await host.dispose();
  removeTemp(root);
});

function waitFor<T>(check: () => T | undefined | null | false, timeoutMs = 15_000): Promise<T> {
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
const notices = (id: string) => host.repos.events.list(id).flatMap((e) => (e.type === 'notice' ? [e.text] : []));
const messages = (id: string) => host.repos.events.list(id).flatMap((e) => (e.type === 'agent.message' ? [e.text] : []));

async function start(prompt: string, extra: Record<string, unknown> = {}) {
  const ws = await host.handlers['workspace.open']({ path: repo });
  const session = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text(prompt), permissionProfile: 'ask', bringChanges: false, ...extra });
  return { ws, session };
}

describe('session lifecycle against hostile agents', { timeout: 60_000 }, () => {
  it('an agent that crashes mid-turn leaves the session interrupted, and it can be reopened', async () => {
    const { session } = await start('say before\ncrash 3');
    await waitFor(() => state(session.id) === 'interrupted');
    expect(notices(session.id).some((n) => n.startsWith('The agent stopped unexpectedly'))).toBe(true);
    await host.handlers['sessions.prompt']({ sessionId: session.id, content: text('say back again') });
    await waitFor(() => state(session.id) === 'ready');
    expect(messages(session.id).at(-1)).toBe('back again');
  });

  it('a crash mid-turn ends the turn, after the text the agent had sent', async () => {
    const { session } = await start('say before\ncrash 3');
    await waitFor(() => state(session.id) === 'interrupted');
    const events = host.repos.events.list(session.id);
    const ended = events.filter((e) => e.type === 'turn.ended');
    expect(ended).toHaveLength(1);
    expect(['crashed', 'error']).toContain(ended[0]!.type === 'turn.ended' && ended[0]!.stopReason);
    const said = events.findIndex((e) => e.type === 'agent.message' && e.text === 'before');
    expect(said).toBeGreaterThan(-1);
    expect(said).toBeLessThan(events.findIndex((e) => e.type === 'turn.ended'));
    expect(host.repos.turns.list(session.id).every((t) => t.endedAt)).toBe(true);
  });

  it('opening a session mid-reply shows what the agent has written so far (WA-01)', async () => {
    const { session } = await start('say before the pause\nhang');
    await waitFor(() => state(session.id) === 'working' && host.sessions.streaming(session.id).some((e) => e.type === 'agent.message.chunk' && e.text === 'before the pause'));
    const opened = (await host.handlers['sessions.open']({ sessionId: session.id })).opened as { view: { items: { kind: string; text?: string; streaming?: boolean }[] } };
    expect(opened.view.items.filter((i) => i.kind === 'agent-message')).toMatchObject([{ text: 'before the pause', streaming: true }]);
    // Nothing of it is stored yet.
    expect(messages(session.id)).toEqual([]);
    await host.handlers['sessions.cancel']({ sessionId: session.id });
    await waitFor(() => state(session.id) === 'ready');
  });

  it('a permission request that arrives after cancel is answered cancelled, not shown to the user', async () => {
    const { session } = await start('askaftercancel rm -rf /');
    await waitFor(() => state(session.id) === 'working' && host.sessions.hasActiveTurn(session.id));
    await host.handlers['sessions.cancel']({ sessionId: session.id });
    await waitFor(() => state(session.id) === 'ready');
    expect(messages(session.id).at(-1)).toBe('Permission outcome: cancelled');
    const states = host.repos.events.list(session.id).flatMap((e) => (e.type === 'session.state_changed' ? [e.to] : []));
    expect(states).not.toContain('waiting-on-user');
  });

  it('cancel while a permission prompt waits ends the turn and the session is ready', async () => {
    const { session } = await start('ask npm test\nsay never');
    await waitFor(() => state(session.id) === 'waiting-on-user');
    await host.handlers['sessions.cancel']({ sessionId: session.id });
    await waitFor(() => state(session.id) === 'ready');
    expect(host.sessions.inbox().filter((i) => i.sessionId === session.id)).toEqual([]);
  });

  it('garbage on stdout and an update for an unknown session do not break the turn', async () => {
    const { session } = await start('garbage\nstray ghost text\nsay still here');
    await waitFor(() => state(session.id) === 'ready');
    expect(messages(session.id)).toEqual(['still here']);
  });

  it('a huge streamed message is stored', async () => {
    const { session } = await start('flood 2000000');
    await waitFor(() => state(session.id) === 'ready', 60_000);
    expect(messages(session.id).join('').length).toBe(2_000_000);
  }, 90_000);
});

describe('session lifecycle across restarts', { timeout: 60_000 }, () => {
  it('a queued session keeps its options (bring my changes) across a restart', async () => {
    host.repos.settings.set('concurrencyCap', 1);
    const first = await start('hang');
    await waitFor(() => state(first.session.id) === 'working');
    writeFileSync(join(repo, 'README.md'), '# Changed in the checkout\n');
    const queued = await host.handlers['sessions.create']({ workspaceId: first.ws.id, agentId: 'fake', prompt: text('say queued'), permissionProfile: 'ask', bringChanges: true });
    expect(state(queued.id)).toBe('queued');
    await host.dispose();
    host = makeHost();
    await waitFor(() => state(queued.id) === 'ready', 30_000);
    expect(notices(queued.id).some((n) => n.startsWith('Brought 1 changed file'))).toBe(true);
  }, 60_000);

  it('a turn running when ADE closed ends as interrupted on the next start', async () => {
    const { session } = await start('hang');
    await waitFor(() => state(session.id) === 'working' && host.sessions.hasActiveTurn(session.id));
    await host.dispose();
    host = makeHost();
    await waitFor(() => state(session.id) === 'interrupted');
    const ended = host.repos.events.list(session.id).filter((e) => e.type === 'turn.ended');
    expect(ended).toHaveLength(1);
    expect(ended[0]).toMatchObject({ stopReason: 'interrupted' });
  }, 60_000);

  it('a message sent to a session whose worktree vanished stays queued, with a notice in words', async () => {
    const { session } = await start('say hello');
    await waitFor(() => state(session.id) === 'ready');
    await host.dispose();
    rmSync(session.worktreePath!, { recursive: true, force: true });
    host = makeHost();
    await Promise.resolve(host.handlers['sessions.prompt']({ sessionId: session.id, content: text('say again') })).catch(() => undefined);
    await waitFor(() => notices(session.id).length > 0 && notices(session.id).at(-1));
    expect(notices(session.id).at(-1)).toMatch(/worktree/i);
    expect(host.repos.queue.list(session.id)).toHaveLength(1);
  }, 60_000);

  it('two sessions for the same work item started together get their own branches', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const input = { workspaceId: ws.id, agentId: 'fake' as const, prompt: text('say hi'), permissionProfile: 'ask' as const, bringChanges: false, workItemRef: 'GH-1', title: 'Same title' };
    const [a, b] = await Promise.all([host.handlers['sessions.create'](input), host.handlers['sessions.create'](input)]);
    expect(a.branch).not.toBe(b.branch);
    await waitFor(() => state(a.id) === 'ready' && state(b.id) === 'ready');
  }, 60_000);
});

describe('session lifecycle with long histories', { timeout: 60_000 }, () => {
  it('Needs you does not read the whole event log of an interrupted session', async () => {
    const { session } = await start('say before\ncrash 3');
    await waitFor(() => state(session.id) === 'interrupted');
    for (let i = 0; i < 5000; i++) host.repos.events.append({ sessionId: session.id, type: 'notice', level: 'info', text: `filler ${i}` });
    const list = host.repos.events.list.bind(host.repos.events);
    let full = 0;
    host.repos.events.list = (id: string) => {
      full++;
      return list(id);
    };
    const started = performance.now();
    const items = host.sessions.inbox();
    const took = performance.now() - started;
    host.repos.events.list = list;
    expect(items.find((i) => i.sessionId === session.id)?.title).toBe('The agent stopped unexpectedly');
    expect(full).toBe(0);
    expect(took).toBeLessThan(500);
  });
});

describe('an agent that hangs while starting', { timeout: 60_000 }, () => {
  it('Close stops it: the session leaves Starting and the agent process ends', async () => {
    process.env.ADE_FAKE_HANG_INIT = '1';
    try {
      const { session } = await start('say never');
      const pidFile = join(root, 'userData', 'fake-agent', 'hang-init.pid');
      const pid = await waitFor(() => existsSync(pidFile) && Number(readFileSync(pidFile, 'utf8')));
      expect(state(session.id)).toBe('starting');
      await host.handlers['sessions.close']({ sessionId: session.id });
      expect(['interrupted', 'discarded']).toContain(state(session.id));
      await waitFor(() => {
        try {
          process.kill(pid, 0);
          return false;
        } catch {
          return true;
        }
      }, 10_000);
    } finally {
      delete process.env.ADE_FAKE_HANG_INIT;
    }
  });
});

describe('restart while a session is starting', { timeout: 90_000 }, () => {
  it('the session is interrupted, and the next message sends the first prompt then the new one', async () => {
    mkdirSync(join(repo, '.ade'), { recursive: true });
    writeFileSync(join(repo, '.ade', 'workspace.yaml'), `setup:\n  - node -e "setTimeout(() => {}, 4000)"\n`);
    await git(['add', '-A'], { cwd: repo });
    await git(['commit', '-q', '-m', 'setup'], { cwd: repo, env: ID });
    const { session } = await start('say first');
    await waitFor(() => existsSync(session.worktreePath!));
    expect(state(session.id)).toBe('starting');
    await host.dispose();
    host = makeHost();
    expect(state(session.id)).toBe('interrupted');
    // CN-11: the setup that was cut off was recorded as started and never finished well.
    expect(host.sessions.setupProgress(session.id)).toBe('unfinished');
    expect(host.sessions.inbox().find((i) => i.sessionId === session.id)).toMatchObject({ kind: 'interrupted', retry: true, title: expect.stringMatching(/during the workspace setup/) });
    const before = host.repos.events.lastSeq(session.id);
    await host.handlers['sessions.prompt']({ sessionId: session.id, content: text('say second') });
    await waitFor(() => state(session.id) === 'ready' && messages(session.id).length >= 2, 30_000);
    expect(messages(session.id)).toEqual(['first', 'second']);
    // The setup ran again, to the end, before the agent got the first message.
    const after = host.repos.events.list(session.id).filter((e) => e.seq > before);
    const at = (pred: (e: (typeof after)[number]) => boolean) => after.findIndex(pred);
    const rerun = at((e) => e.type === 'setup.started' && e.rerun);
    const setupRan = at((e) => e.type === 'notice' && e.text.startsWith('Setup: node -e'));
    const finished = at((e) => e.type === 'setup.finished' && e.ok);
    const firstSent = at((e) => e.type === 'user.message');
    expect(rerun).toBeGreaterThanOrEqual(0);
    expect(setupRan).toBeGreaterThan(rerun);
    expect(finished).toBeGreaterThan(setupRan);
    expect(firstSent).toBeGreaterThan(finished);
    expect(host.sessions.setupProgress(session.id)).toBe('finished');
  });

  it('a failed setup after the restart keeps the message queued, says why, and Try again runs it once fixed', async () => {
    mkdirSync(join(repo, '.ade'), { recursive: true });
    writeFileSync(join(repo, '.ade', 'workspace.yaml'), `setup:\n  - node -e "setTimeout(() => process.exit(3 * !require('fs').existsSync('../fixed')), 3000)"\n`);
    await git(['add', '-A'], { cwd: repo });
    await git(['commit', '-q', '-m', 'setup'], { cwd: repo, env: ID });
    const { session } = await start('say first');
    await waitFor(() => existsSync(session.worktreePath!));
    await host.dispose();
    host = makeHost();
    await host.handlers['sessions.prompt']({ sessionId: session.id, content: text('say second') });
    await waitFor(() => state(session.id) === 'interrupted' && host.repos.events.list(session.id).some((e) => e.type === 'setup.finished'), 30_000);
    expect(notices(session.id).some((n) => /Setup failed .*the message was not sent\. It stays in the queue/.test(n))).toBe(true);
    expect(host.repos.queue.list(session.id).map((q) => q.content)).toEqual([text('say first'), text('say second')]);
    expect(host.sessions.inbox().find((i) => i.sessionId === session.id)).toMatchObject({ kind: 'setup-failed', retry: true });
    writeFileSync(join(session.worktreePath!, '..', 'fixed'), '');
    await host.handlers['sessions.retryStart']({ sessionId: session.id });
    await waitFor(() => state(session.id) === 'ready' && messages(session.id).length >= 2, 30_000);
    expect(messages(session.id)).toEqual(['first', 'second']);
  });

  it('a session restarted before its worktree existed makes it from the recorded base and sends', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    // Keep the first start from making the worktree: the worktrees folder is a file.
    const worktrees = join(root, 'userData', 'worktrees');
    rmSync(worktrees, { recursive: true, force: true });
    writeFileSync(worktrees, '');
    const session = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text('say first'), permissionProfile: 'ask', bringChanges: false });
    await waitFor(() => state(session.id) === 'interrupted');
    // As if ADE had closed at that point: the session was still Starting.
    host.repos.sessions.update(session.id, { state: 'starting' });
    await host.dispose();
    rmSync(worktrees, { force: true });
    host = makeHost();
    expect(state(session.id)).toBe('interrupted');
    expect(existsSync(session.worktreePath!)).toBe(false);
    await host.handlers['sessions.prompt']({ sessionId: session.id, content: text('say second') });
    await waitFor(() => state(session.id) === 'ready' && messages(session.id).length >= 2, 30_000);
    expect(messages(session.id)).toEqual(['first', 'second']);
    expect(existsSync(join(session.worktreePath!, 'README.md'))).toBe(true);
    expect((await git(['rev-parse', 'HEAD'], { cwd: session.worktreePath! })).trim()).toBe(session.baseCommit);
    expect(notices(session.id).some((n) => n.startsWith('The worktree was not made before the start was cut off'))).toBe(true);
  });
});

describe('the agent start timeout', { timeout: 60_000 }, () => {
  it('reads sessions.startTimeoutSeconds: 3 minutes by default, 0 for none', () => {
    expect(host.sessions.startTimeoutMs()).toBe(180_000);
    host.repos.settings.set('sessions.startTimeoutSeconds', 45);
    expect(host.sessions.startTimeoutMs()).toBe(45_000);
    host.repos.settings.set('sessions.startTimeoutSeconds', 0);
    expect(host.sessions.startTimeoutMs()).toBe(0);
  });

  it('stops an agent that never answers initialize, frees its slot, keeps the message and offers Try again', async () => {
    // Long enough for the fake agent to start up and write its pid, short enough for a test.
    host.sessions.startTimeoutMs = () => 8000;
    host.repos.settings.set('concurrencyCap', 1);
    process.env.ADE_FAKE_HANG_INIT = '1';
    let pid = 0;
    let other = '';
    try {
      const { ws, session } = await start('say first');
      const pidFile = join(root, 'userData', 'fake-agent', 'hang-init.pid');
      pid = await waitFor(() => existsSync(pidFile) && Number(readFileSync(pidFile, 'utf8')));
      rmSync(pidFile);
      other = (await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text('say other'), permissionProfile: 'ask', bringChanges: false })).id;
      expect(state(other)).toBe('queued');
      await waitFor(() => state(session.id) === 'interrupted', 20_000);
      expect(notices(session.id)).toContain('The agent did not start within 8 s.');
      expect(host.sessions.inbox().find((i) => i.sessionId === session.id)).toMatchObject({ kind: 'interrupted', title: 'The agent did not start within 8 s.', retry: true });
      expect(host.repos.queue.list(session.id).map((q) => q.content)).toEqual([text('say first')]);
      // The slot is free: the queued session starts.
      await waitFor(() => state(other) !== 'queued');
      // The agent's process ended.
      await waitFor(() => {
        try {
          process.kill(pid, 0);
          return false;
        } catch {
          return true;
        }
      }, 10_000);
    } finally {
      delete process.env.ADE_FAKE_HANG_INIT;
    }
    // The other session may or may not have spawned its agent before the hang was turned off; either way it leaves Starting.
    await waitFor(() => !['queued', 'starting'].includes(state(other)), 20_000);
    const first = host.repos.sessions.list(host.repos.sessions.require(other).workspaceId).find((s) => s.id !== other)!;
    host.sessions.startTimeoutMs = () => 0;
    await host.handlers['sessions.retryStart']({ sessionId: first.id });
    await waitFor(() => state(first.id) === 'ready' && messages(first.id).length === 1, 30_000);
    expect(messages(first.id)).toEqual(['first']);
  });
});

describe('the concurrency cap on every path that starts an agent', { timeout: 90_000 }, () => {
  /** A session whose start failed before its worktree was made (the worktrees folder is a file), so it offers Try again. */
  async function failedStart(prompt: string) {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const worktrees = join(root, 'userData', 'worktrees');
    rmSync(worktrees, { recursive: true, force: true });
    writeFileSync(worktrees, '');
    const session = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text(prompt), permissionProfile: 'ask', bringChanges: false });
    await waitFor(() => state(session.id) === 'interrupted');
    rmSync(worktrees, { force: true });
    return { ws, session };
  }

  it('Try again waits as Queued while the cap is reached, then starts as a retry when a slot frees', async () => {
    host.repos.settings.set('concurrencyCap', 1);
    const { ws, session } = await failedStart('say first');
    const busy = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text('hang'), permissionProfile: 'ask', bringChanges: false });
    await waitFor(() => state(busy.id) === 'working');
    await host.handlers['sessions.retryStart']({ sessionId: session.id });
    expect(state(session.id)).toBe('queued');
    expect(host.repos.sessions.inStates(['starting', 'working', 'waiting-on-user'])).toHaveLength(1);
    await host.handlers['sessions.cancel']({ sessionId: busy.id });
    await waitFor(() => state(session.id) === 'ready' && messages(session.id).length === 1, 30_000);
    expect(messages(session.id)).toEqual(['first']);
  });

  it('the next message to a start that never finished also waits as Queued while the cap is reached', async () => {
    host.repos.settings.set('concurrencyCap', 1);
    const { ws, session } = await failedStart('say first');
    const busy = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text('hang'), permissionProfile: 'ask', bringChanges: false });
    await waitFor(() => state(busy.id) === 'working');
    await host.handlers['sessions.prompt']({ sessionId: session.id, content: text('say second') });
    expect(state(session.id)).toBe('queued');
    await host.handlers['sessions.cancel']({ sessionId: busy.id });
    await waitFor(() => state(session.id) === 'ready' && messages(session.id).length >= 2, 30_000);
    expect(messages(session.id)).toEqual(['first', 'second']);
  });

  it('closing a Try again that waits in the queue removes the worktree its first start made', async () => {
    mkdirSync(join(repo, '.ade'), { recursive: true });
    writeFileSync(join(repo, '.ade', 'workspace.yaml'), `setup:\n  - node -e "process.exit(3 * !require('fs').existsSync('../fixed'))"\n`);
    await git(['add', '-A'], { cwd: repo });
    await git(['commit', '-q', '-m', 'setup'], { cwd: repo, env: ID });
    host.repos.settings.set('concurrencyCap', 1);
    const { ws, session } = await start('say first');
    await waitFor(() => state(session.id) === 'interrupted', 30_000);
    expect(existsSync(session.worktreePath!)).toBe(true);
    writeFileSync(join(session.worktreePath!, '..', 'fixed'), '');
    const busy = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text('hang'), permissionProfile: 'ask', bringChanges: false });
    await waitFor(() => state(busy.id) === 'working');
    await host.handlers['sessions.retryStart']({ sessionId: session.id });
    expect(state(session.id)).toBe('queued');
    await host.handlers['sessions.close']({ sessionId: session.id });
    expect(state(session.id)).toBe('discarded');
    await waitFor(() => !existsSync(session.worktreePath!), 15_000);
  });

  it('raising the cap starts sessions waiting as Queued at once', async () => {
    host.repos.settings.set('concurrencyCap', 1);
    const first = await start('hang');
    await waitFor(() => state(first.session.id) === 'working');
    const queued = await host.handlers['sessions.create']({ workspaceId: first.ws.id, agentId: 'fake', prompt: text('say queued'), permissionProfile: 'ask', bringChanges: false });
    expect(state(queued.id)).toBe('queued');
    await host.handlers['settings.set']({ key: 'concurrencyCap', value: 2 });
    await waitFor(() => state(queued.id) === 'ready', 30_000);
    expect(state(first.session.id)).toBe('working');
  });

  it('a stored cap that is not a whole number from 1 to 20 falls back to 3 instead of turning the cap off', () => {
    host.repos.settings.set('concurrencyCap', 'lots');
    expect(host.sessions.concurrencyCap()).toBe(3);
    host.repos.settings.set('concurrencyCap', 2.5);
    expect(host.sessions.concurrencyCap()).toBe(3);
    host.repos.settings.set('concurrencyCap', 20);
    expect(host.sessions.concurrencyCap()).toBe(20);
  });
});

describe('session lifecycle: workspace setup, limits and hand-off', { timeout: 60_000 }, () => {
  const setup = async (yaml: string) => {
    mkdirSync(join(repo, '.ade'), { recursive: true });
    writeFileSync(join(repo, '.ade', 'workspace.yaml'), yaml);
    await git(['add', '-A'], { cwd: repo });
    await git(['commit', '-q', '-m', 'setup'], { cwd: repo, env: ID });
  };

  it('a setup command that is a .cmd file on Windows (pnpm, npm) runs', async () => {
    const bin = join(root, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'adetool.cmd'), '@echo off\r\necho made>made.txt\r\n');
    writeFileSync(join(bin, 'adetool'), '#!/bin/sh\necho made > made.txt\n', { mode: 0o755 });
    const before = process.env.PATH;
    process.env.PATH = `${bin}${delimiter}${before}`;
    try {
      await setup('setup:\n  - ["adetool", "install"]\n');
      const { session } = await start('say hi');
      await waitFor(() => state(session.id) === 'ready' || state(session.id) === 'interrupted', 30_000);
      expect(notices(session.id).filter((n) => n.startsWith('Setup'))).toEqual([expect.stringMatching(/^Setup: adetool install/)]);
      expect(existsSync(join(session.worktreePath!, 'made.txt'))).toBe(true);
    } finally {
      process.env.PATH = before;
    }
  });

  it('says that a setup command is not on the PATH', async () => {
    await setup('setup:\n  - ["no-such-tool-here"]\n');
    const { session } = await start('say hi');
    await waitFor(() => state(session.id) === 'interrupted', 30_000);
    expect(notices(session.id).join('\n')).toContain('no-such-tool-here was not found on the PATH.');
  });

  it('discarding during the setup ends it, removes the worktree and starts no agent', async () => {
    await setup(`setup:\n  - ["node", "-e", "require('fs').writeFileSync('running','');setTimeout(()=>{},60000)"]\n`);
    const { session } = await start('say hi');
    await waitFor(() => existsSync(join(session.worktreePath!, 'running')), 30_000);
    const began = Date.now();
    await host.handlers['sessions.discard']({ sessionId: session.id });
    expect(Date.now() - began).toBeLessThan(15_000);
    expect(state(session.id)).toBe('discarded');
    expect(existsSync(session.worktreePath!)).toBe(false);
    expect(host.sessions.isLive(session.id)).toBe(false);
    expect(notices(session.id).some((n) => n.startsWith('Setup failed') || n.startsWith('Setup command failed'))).toBe(false);
  });

  it('keeps a message that the turn limit stops', async () => {
    const { session } = await start('say one');
    await waitFor(() => state(session.id) === 'ready');
    await host.handlers['settings.set']({ key: 'limits', value: { maxTurns: 1, maxTurnMinutes: null } });
    await host.handlers['sessions.prompt']({ sessionId: session.id, content: text('say two') });
    await waitFor(() => notices(session.id).some((n) => n.includes('reached its limit of 1 turns')));
    expect(host.repos.queue.list(session.id)).toHaveLength(1);
    expect(messages(session.id)).toEqual(['one']);
  });

  it('hands off a session whose first agent never started: one agent, and the hand-off comes first', async () => {
    const { session } = await start('say one');
    await waitFor(() => state(session.id) === 'ready');
    // As after a start that failed: Interrupted, no turns, the first prompt still waiting.
    await host.sessions.stopAgent(session.id);
    for (const t of host.repos.turns.list(session.id)) host.repos.turns['db'].run('DELETE FROM turns WHERE id = ?', t.id);
    host.repos.sessions.update(session.id, { agentId: 'codex', state: 'interrupted' });
    host.repos.queue.push(session.id, text('say the original task'));
    await host.sessions.handOff(session.id, 'fake');
    await waitFor(() => host.repos.turns.list(session.id).filter((t) => t.endedAt).length === 2, 30_000);
    const asked = host.repos.events.list(session.id).flatMap((e) => (e.type === 'user.message' ? [e.content.map((b) => ('text' in b ? b.text : '')).join('')] : []));
    expect(asked.slice(1).map((t) => t.slice(0, 22))).toEqual(['You are continuing wor', 'say the original task']);
    expect(host.repos.audit.forSession(session.id, 'agent.started')).toHaveLength(2);
  });

  it("gives the new agent's own sandbox state and never carries full access over to an agent that does not offer it", async () => {
    const { session } = await start('say one');
    await waitFor(() => state(session.id) === 'ready');
    // What this machine gives the fake agent: contained where bubblewrap is there (CI on Linux), not otherwise.
    const own = host.repos.sessions.require(session.id).sandboxState;
    host.repos.sessions.update(session.id, { agentId: 'codex', sandboxState: own === 'sandboxed' ? 'not-sandboxed' : 'sandboxed', permissionProfile: 'autonomous' });
    const after = await host.sessions.handOff(session.id, 'fake');
    const offers = host.sessions['runtimes'].get('fake')!.fullAccessWithoutSandbox === true;
    expect(after.sandboxState).toBe(own);
    expect(after.permissionProfile).toBe(offers || own === 'sandboxed' ? 'autonomous' : 'ask');
  });

  it('an agent that does not know the chosen model is stopped, not left running', async () => {
    const { session } = await start('say one', { modelId: 'no-such-model' });
    await waitFor(() => state(session.id) === 'interrupted');
    await waitFor(() => !host.sessions.isLive(session.id));
  });

  it('a helper agent that never starts ends at its limit and on Cancel', async () => {
    const runtime = host.sessions['runtimes'].get('fake')!;
    const ask = (timeoutMs: number, signal?: AbortSignal) =>
      askStream(runtime, { cwd: repo, prompt: 'say hi', baseEnv: { ...process.env, ADE_FAKE_HANG_INIT: '1' }, timeoutMs, timeoutMessage: 'Too long.', ...(signal ? { signal } : {}) });
    await expect(ask(1000)).rejects.toMatchObject({ code: 'timeout', message: 'Too long.' });
    await expect(ask(60_000, AbortSignal.timeout(500))).rejects.toMatchObject({ code: 'cancelled' });
  });
});

describe('one agent per session, whatever happens meanwhile', { timeout: 60_000 }, () => {
  const starts = (id: string) => host.repos.audit.forSession(id, 'agent.started').length;

  it('a message sent during a hand-off or a fresh start waits for the new agent', async () => {
    const { session } = await start('say one');
    await waitFor(() => state(session.id) === 'ready');
    const swap = host.sessions.freshStart(session.id, 'say the brief', { sections: [], usedBefore: null, sizeBefore: null });
    await host.handlers['sessions.prompt']({ sessionId: session.id, content: text('say meanwhile') });
    await swap;
    await waitFor(() => messages(session.id).includes('meanwhile') && messages(session.id).includes('the brief') && state(session.id) === 'ready');
    expect(starts(session.id)).toBe(2);
  });

  it('a session in the checkout that waited for a slot does not take what the user changed meanwhile for its own', async () => {
    host.repos.settings.set(RUN_IN_PLACE_SETTING, true);
    host.repos.settings.set('concurrencyCap', 1);
    const { session: first } = await start('hang');
    await waitFor(() => host.sessions.hasActiveTurn(first.id));
    const { session } = await start('edit agent.txt hi', { inPlace: true });
    expect(state(session.id)).toBe('queued');
    writeFileSync(join(repo, 'mine.txt'), 'mine');
    await host.handlers['sessions.cancel']({ sessionId: first.id });
    await waitFor(() => state(session.id) === 'ready');
    expect((await host.review.changes(session.id, null)).map((c) => c.path)).toEqual(['agent.txt']);
  });

  it('an agent that starts again goes back to the mode the session was in', async () => {
    const { session } = await start('say one');
    await waitFor(() => state(session.id) === 'ready');
    const modes = host.repos.events.listOfTypes(session.id, ['mode.changed']).flatMap((e) => (e.type === 'mode.changed' ? [e] : []));
    const other = modes.at(-1)!.available!.find((m) => m.id !== modes.at(-1)!.modeId)!.id;
    await host.handlers['sessions.setMode']({ sessionId: session.id, modeId: other });
    await host.sessions.stopAgent(session.id);
    await host.handlers['sessions.prompt']({ sessionId: session.id, content: text('say two') });
    await waitFor(() => messages(session.id).includes('two'));
    const last = host.repos.events.listOfTypes(session.id, ['mode.changed']).at(-1);
    expect(last).toMatchObject({ modeId: other });
    expect(starts(session.id)).toBe(2);
  });

  it('a question to an agent that cannot start fails at once, and is not sent later', async () => {
    const { session } = await start('say one');
    await waitFor(() => state(session.id) === 'ready');
    await host.sessions.stopAgent(session.id);
    const there = session.worktreePath!;
    renameSync(there, `${there}-away`);
    await expect(host.sessions.ask(session.id, 'say two')).rejects.toMatchObject({ code: 'agent_failed' });
    expect(host.repos.queue.list(session.id)).toEqual([]);
    renameSync(`${there}-away`, there);
  });

  it('closing a session while its worktree is made removes it and starts nothing', async () => {
    mkdirSync(join(repo, '.ade'));
    writeFileSync(join(repo, '.ade', 'workspace.yaml'), `setup:\n  - [node, -e, "require('fs').writeFileSync('${join(root, 'ran').replace(/\\/g, '/')}', '')"]\n`);
    const { session } = await start('say one');
    await host.handlers['sessions.close']({ sessionId: session.id });
    expect(state(session.id)).toBe('discarded');
    expect(existsSync(session.worktreePath!)).toBe(false);
    expect(existsSync(join(root, 'ran'))).toBe(false);
    expect(starts(session.id)).toBe(0);
  });
});
