import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionState } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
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
    await host.handlers['sessions.prompt']({ sessionId: session.id, content: text('say second') });
    await waitFor(() => state(session.id) === 'ready' && messages(session.id).length >= 2, 30_000);
    expect(messages(session.id)).toEqual(['first', 'second']);
  });
});
