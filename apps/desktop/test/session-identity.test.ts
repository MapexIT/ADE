import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import type { Session } from '@ade/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { sessionName } from '../src/host/session-names.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;
const open = () => createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-ident-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo });
  host = open();
});

// Some tests leave live fake-agent sessions; ending their process trees took over 20 s on Windows CI.
afterEach(async () => {
  await host.dispose();
  removeTemp(root);
}, 60_000);

function waitFor(check: () => boolean, timeoutMs = 20_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      if (check()) return resolve();
      if (Date.now() - started > timeoutMs) return reject(new Error('timed out waiting'));
      setTimeout(tick, 20);
    };
    tick();
  });
}

const text = (t: string) => [{ type: 'text' as const, text: t }];
const key = (s: { identity?: { shape: string; fill: string } }) => `${s.identity?.shape}/${s.identity?.fill}`;

describe('PL-11 session identity', () => {
  it('gives each new session its own mark, stored as an event and kept across a restart', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const created: Session[] = [];
    for (const p of ['say one', 'say two', 'say three']) created.push(await host.sessions.create({ workspaceId: ws.id, agentId: 'fake', prompt: text(p), permissionProfile: 'ask' }));
    expect(new Set(created.map(key)).size).toBe(3);
    for (const s of created) {
      expect(host.repos.sessions.require(s.id).identity).toEqual(s.identity);
      expect(host.repos.events.list(s.id).filter((e) => e.type === 'session.identity')).toHaveLength(1);
    }
    await waitFor(() => created.every((s) => host.repos.sessions.require(s.id).state === 'ready'));
    await host.dispose();
    host = open();
    expect(created.map((s) => key(host.repos.sessions.require(s.id)))).toEqual(created.map(key));
  }, 40_000);

  it('renames and changes the mark; an empty name goes back to the derived one', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const s = await host.sessions.create({ workspaceId: ws.id, agentId: 'fake', prompt: text('say hi'), permissionProfile: 'ask' });
    const renamed = await host.handlers['sessions.setIdentity']({ sessionId: s.id, name: '  Login work  ' });
    expect(renamed.identity).toEqual({ ...s.identity, name: 'Login work' });
    expect(sessionName(host.repos, renamed)).toBe('Login work');
    const marked = await host.handlers['sessions.setIdentity']({ sessionId: s.id, shape: 'star', fill: 'half' });
    expect(marked.identity).toEqual({ shape: 'star', fill: 'half', name: 'Login work' });
    const reset = await host.handlers['sessions.setIdentity']({ sessionId: s.id, name: '' });
    expect(reset.identity?.name).toBeNull();
    expect(sessionName(host.repos, reset)).toBe('say hi');
    await expect(host.handlers['sessions.setIdentity']({ sessionId: 'nope', name: 'x' })).rejects.toMatchObject({ code: 'not_found' });
  }, 40_000);

  it('a renamed session has its new name on every page, and is found by it and by its old title', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const s = await host.sessions.create({ workspaceId: ws.id, agentId: 'fake', prompt: text('say hi'), permissionProfile: 'ask', title: 'First words' });
    await waitFor(() => host.repos.sessions.require(s.id).state === 'ready');
    await host.handlers['sessions.setIdentity']({ sessionId: s.id, name: 'Login work' });
    const graph = await host.handlers['git.graph']({ workspaceId: ws.id, limit: 400, remotes: false });
    expect(graph.branches.find((b) => b.name === s.branch)?.session?.title).toBe('Login work');
    expect((await host.handlers['catchUp.list']({ workspaceId: ws.id })).map((i) => i.title)).toEqual(['Login work']);
    const search = (query: string) => host.handlers['history.sessions']({ workspaceId: ws.id, query });
    expect((await search('login'))[0]).toMatchObject({ sessionId: s.id, title: 'Login work' });
    expect((await search('first words'))[0]).toMatchObject({ sessionId: s.id, title: 'Login work' });
    expect(await search('nothing like it')).toEqual([]);
    await host.handlers['sessions.setIdentity']({ sessionId: s.id, name: null });
    expect((await host.handlers['catchUp.list']({ workspaceId: ws.id })).map((i) => i.title)).toEqual(['First words']);
  }, 40_000);

  it('numbers two live sessions with the same name in notifications', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const a = await host.sessions.create({ workspaceId: ws.id, agentId: 'fake', prompt: text('say same'), permissionProfile: 'ask' });
    const b = await host.sessions.create({ workspaceId: ws.id, agentId: 'fake', prompt: text('say same'), permissionProfile: 'ask' });
    expect([sessionName(host.repos, a), sessionName(host.repos, host.repos.sessions.require(b.id))]).toEqual(['say same', 'say same (2)']);
  }, 40_000);

  it('backfills sessions from before PL-11 without repeating a live mark', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const a = await host.sessions.create({ workspaceId: ws.id, agentId: 'fake', prompt: text('say a'), permissionProfile: 'ask' });
    const b = await host.sessions.create({ workspaceId: ws.id, agentId: 'fake', prompt: text('say b'), permissionProfile: 'ask' });
    // Make them look like sessions from before session identity.
    host.repos.db.run("DELETE FROM events WHERE type = 'session.identity'");
    expect(host.repos.sessions.require(a.id).identity).toBeUndefined();
    expect(host.sessions.backfillIdentities()).toBe(2);
    expect(host.sessions.backfillIdentities()).toBe(0);
    expect(key(host.repos.sessions.require(a.id))).not.toBe(key(host.repos.sessions.require(b.id)));
  }, 40_000);
});
