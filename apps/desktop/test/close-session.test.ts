import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;

const ID = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-close-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ID });
  host = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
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
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ended = (id: string, turns: number) => host.repos.turns.list(id).filter((t) => t.endedAt).length >= turns && host.repos.sessions.require(id).state === 'ready';
/** Waits for the turns to end and gives the turn receipt time to arrive. */
const settle = async (id: string, turns = 1) => {
  await waitFor(() => ended(id, turns));
  await pause(400);
};

async function start(prompt: string) {
  const ws = await host.handlers['workspace.open']({ path: repo });
  const s = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text(prompt), permissionProfile: 'ask', bringChanges: false });
  return { ws, s };
}
const state = (id: string) => host.repos.sessions.require(id).state;

describe('PL-13 close a session from the Sessions list', () => {
  it('RV-08: Discard session in Review does the same while a turn still runs', async () => {
    const { s } = await start('edit notes.txt hello\nhang');
    await waitFor(() => state(s.id) === 'working' && existsSync(join(host.repos.sessions.require(s.id).worktreePath!, 'notes.txt')));
    const worktree = host.repos.sessions.require(s.id).worktreePath!;
    const { patchPath } = await host.handlers['sessions.discard']({ sessionId: s.id });
    expect(state(s.id)).toBe('discarded');
    expect(existsSync(worktree)).toBe(false);
    expect(patchPath && existsSync(patchPath)).toBeTruthy();
    expect(host.repos.turns.list(s.id).every((t) => t.endedAt)).toBe(true);
  });

  it('closes a session mid-turn: the turn is cancelled, queued messages are dropped, the worktree goes and a patch is kept', async () => {
    const { s } = await start('edit notes.txt hello\nhang');
    await waitFor(() => state(s.id) === 'working' && existsSync(join(host.repos.sessions.require(s.id).worktreePath!, 'notes.txt')));
    await host.handlers['sessions.queue']({ sessionId: s.id, content: text('say should never be sent') });
    const worktree = host.repos.sessions.require(s.id).worktreePath!;
    const { patchPath } = await host.handlers['sessions.close']({ sessionId: s.id });
    expect(state(s.id)).toBe('discarded');
    expect(existsSync(worktree)).toBe(false);
    expect(patchPath && existsSync(patchPath)).toBeTruthy();
    expect(host.repos.queue.list(s.id)).toEqual([]);
    await pause(300);
    expect(host.repos.turns.list(s.id)).toHaveLength(1);
  });

  it('closes a ready session and refuses one that has already ended', async () => {
    const { s } = await start('say Done.');
    await settle(s.id);
    await host.handlers['sessions.close']({ sessionId: s.id });
    expect(state(s.id)).toBe('discarded');
    await expect(host.handlers['sessions.close']({ sessionId: s.id })).rejects.toMatchObject({ code: 'invalid_state' });
  });

  it('closes a session still waiting for a free slot without starting it', async () => {
    await host.handlers['settings.set']({ key: 'concurrencyCap', value: 1 });
    const a = await start('hang');
    const b = await start('say never');
    await waitFor(() => state(b.s.id) === 'queued');
    expect(await host.handlers['sessions.close']({ sessionId: b.s.id })).toEqual({ patchPath: null });
    expect(state(b.s.id)).toBe('discarded');
    expect(host.repos.turns.list(b.s.id)).toEqual([]);
    await host.handlers['sessions.close']({ sessionId: a.s.id });
    expect(state(a.s.id)).toBe('discarded');
  });
});
