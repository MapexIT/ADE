import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, describe, expect, it } from 'vitest';
import { createHost } from '../src/host/app.ts';
import { orbMode } from '../src/renderer/src/lib/orb.ts';
import { removeTemp } from './cleanup.ts';

const waitFor = async (check: () => unknown, what: string, timeoutMs = 30_000) => {
  const until = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > until) throw new Error(`timed out waiting: ${what}`);
    await new Promise((r) => setTimeout(r, 15));
  }
};

describe('WA-14 connecting to a session’s agent', () => {
  const dirs: string[] = [];
  afterEach(() => {
    delete process.env.ADE_FAKE_INIT_DELAY_MS;
    delete process.env.ADE_FAKE_RESUME;
    for (const d of dirs.splice(0)) removeTemp(d);
  });

  /** A session with one finished turn whose agent process is gone, as after ADE was closed. */
  async function rested() {
    const root = mkdtempSync(join(tmpdir(), 'ade-connect-'));
    dirs.push(root);
    const repo = join(root, 'repo');
    mkdirSync(repo);
    await git(['init', '-q', '-b', 'main'], { cwd: repo });
    await git(['config', 'user.name', 'T'], { cwd: repo });
    await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
    writeFileSync(join(repo, 'README.md'), '# Demo\n');
    await git(['add', '-A'], { cwd: repo });
    await git(['commit', '-q', '-m', 'init'], { cwd: repo });
    const host = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
    const ws = await host.handlers['workspace.open']({ path: repo });
    const { id } = await host.sessions.create({ workspaceId: ws.id, agentId: 'fake', prompt: [{ type: 'text', text: 'say One' }], permissionProfile: 'ask', hostSandbox: false });
    const turns = () => host.repos.turns.list(id).filter((t) => t.endedAt).length;
    await waitFor(() => turns() === 1 && host.repos.sessions.require(id).state === 'ready', 'the first turn');
    await host.sessions.stopAgent(id);
    const starts = () => host.repos.events.list(id).filter((e) => e.type === 'agent.features').length;
    const seen: (string | null)[] = [];
    host.bus.on('session.connecting', (e) => seen.push(e.since));
    return { host, id, turns, starts, seen };
  }

  it('says it is connecting and keeps the message in the queue until the agent is there', async () => {
    const { host, id, turns, seen } = await rested();
    try {
      process.env.ADE_FAKE_INIT_DELAY_MS = '700';
      await host.sessions.prompt(id, [{ type: 'text', text: 'say Two' }]);
      await waitFor(() => host.sessions.connectingSince(id), 'connecting');
      expect(host.sessions.queued(id)).toHaveLength(1);
      expect((await host.handlers['sessions.brief']({ sessionId: id })).connecting).toBe(host.sessions.connectingSince(id));
      await waitFor(() => turns() === 2, 'the second turn');
      expect(host.sessions.queued(id)).toHaveLength(0);
      expect(host.sessions.connectingSince(id)).toBeNull();
      expect(seen).toEqual([expect.any(String), null]);
    } finally {
      await host.dispose();
    }
  }, 60_000);

  it('sends nothing when the message is removed while it connects', async () => {
    const { host, id, turns } = await rested();
    try {
      process.env.ADE_FAKE_INIT_DELAY_MS = '700';
      const { id: queued } = await host.sessions.prompt(id, [{ type: 'text', text: 'say Two' }]);
      await waitFor(() => host.sessions.connectingSince(id), 'connecting');
      host.sessions.unqueue(id, queued);
      await waitFor(() => host.sessions.isLive(id) && !host.sessions.connectingSince(id), 'connected');
      await new Promise((r) => setTimeout(r, 100));
      expect(turns()).toBe(1);
      expect(host.repos.sessions.require(id).state).toBe('ready');
    } finally {
      await host.dispose();
    }
  }, 60_000);

  it('connects early once, and the message uses that start', async () => {
    const { host, id, turns, starts } = await rested();
    try {
      process.env.ADE_FAKE_INIT_DELAY_MS = '400';
      const before = starts();
      host.sessions.connect(id);
      host.sessions.connect(id);
      await host.sessions.prompt(id, [{ type: 'text', text: 'say Two' }]);
      await waitFor(() => turns() === 2, 'the second turn');
      expect(starts()).toBe(before + 1);
    } finally {
      await host.dispose();
    }
  }, 60_000);

  it('does not take a conversation back from a terminal because of typing', async () => {
    const { host, id } = await rested();
    try {
      await host.sessions.detach(id);
      host.sessions.connect(id);
      expect(host.sessions.connectingSince(id)).toBeNull();
    } finally {
      await host.dispose();
    }
  }, 60_000);

  it('stops an early start when the agent is stopped', async () => {
    const { host, id } = await rested();
    try {
      process.env.ADE_FAKE_INIT_DELAY_MS = '5000';
      host.sessions.connect(id);
      await waitFor(() => host.sessions.connectingSince(id), 'connecting');
      await host.sessions.stopAgent(id);
      await waitFor(() => !host.sessions.connectingSince(id), 'the start to end', 3000);
      expect(host.sessions.isLive(id)).toBe(false);
    } finally {
      await host.dispose();
    }
  }, 60_000);

  it('goes on with session/resume when the agent offers it, without a replay', async () => {
    const { host, id, turns } = await rested();
    try {
      process.env.ADE_FAKE_RESUME = '1';
      await host.sessions.prompt(id, [{ type: 'text', text: 'say Two' }]);
      await waitFor(() => turns() === 2, 'the second turn');
      const sent = JSON.stringify(host.sessions.protocol(id));
      expect(sent).toContain('session/resume');
      expect(sent).not.toContain('session/load');
      const notices = host.repos.events.list(id).flatMap((e) => (e.type === 'notice' ? [e.text] : []));
      expect(notices).toContain('Reconnected to the agent session.');
    } finally {
      await host.dispose();
    }
  }, 60_000);

  it('starts no agent once the session was stopped, or ADE closed, while its worktree was still being made', async () => {
    const { host, id } = await rested();
    const { workspaceId } = host.repos.sessions.require(id);
    const begin = () => host.sessions.create({ workspaceId, agentId: 'fake', prompt: [{ type: 'text', text: 'hang' }], permissionProfile: 'ask', hostSandbox: false });
    const stopped = await begin();
    expect(host.repos.sessions.require(stopped.id).state).toBe('starting');
    await host.sessions.stopAgent(stopped.id);
    expect(host.repos.sessions.require(stopped.id).state).toBe('interrupted');
    const closed = await begin();
    await host.dispose();
    await new Promise((r) => setTimeout(r, 1500));
    // On Windows an agent that runs in the folder keeps it from being removed.
    for (const s of [stopped, closed]) rmSync(s.worktreePath!, { recursive: true, force: true });
    expect(existsSync(closed.worktreePath!)).toBe(false);
  }, 60_000);

  it('shows as starting on the orb, also from Interrupted', () => {
    expect(orbMode('ready', 'idle', false, true)).toBe('starting');
    expect(orbMode('interrupted', 'stopped', false, true)).toBe('starting');
    expect(orbMode('interrupted', 'stopped', false)).toBe('stopped');
    expect(orbMode('discarded', null, false, true)).toBe('stopped');
  });
});
