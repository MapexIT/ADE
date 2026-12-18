import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hostApi } from '@ade/contracts';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-cli-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo });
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

/** A conversation the fake agent's "CLI" kept for the repository folder, as its transcript file. */
function cliConversation(id: string, cwd: string, title: string) {
  const dir = join(root, 'userData', 'fake-agent');
  mkdirSync(dir, { recursive: true });
  const history = [
    { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: title } },
    { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Earlier answer from the CLI' } },
  ];
  writeFileSync(join(dir, `${id}.json`), JSON.stringify({ cwd, modeId: 'build', history, title, updatedAt: '2026-11-27T10:00:00Z' }));
}

describe('SR-10 continue a conversation from the agent CLI', () => {
  it('lists the repository’s CLI conversations and continues one in a new worktree with its history', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    cliConversation('cli-1', ws.rootPath, 'Fix the parser');
    cliConversation('elsewhere', join(root, 'other'), 'Not this repository');

    const { sessions: listed } = await host.handlers['sessions.cliList']({ workspaceId: ws.id });
    expect(listed.filter((s) => s.agentId === 'fake' && !s.outside).map((s) => [s.sessionId, s.title])).toEqual([['cli-1', 'Fix the parser']]);
    // Another folder's conversation is there for All folders.
    expect(listed.find((s) => s.sessionId === 'elsewhere')).toMatchObject({ outside: true });

    const session = await host.handlers['sessions.create']({
      workspaceId: ws.id,
      agentId: 'fake',
      title: 'Fix the parser',
      prompt: [{ type: 'text', text: 'say carrying on' }],
      permissionProfile: 'ask',
      bringChanges: false,
      continueFrom: 'cli-1',
    });
    await waitFor(() => host.repos.sessions.require(session.id).state === 'ready' && host.repos.turns.list(session.id).some((t) => t.endedAt));
    const s = host.repos.sessions.require(session.id);
    expect(s.agentSessionId).toBe('cli-1');
    expect(s.worktreePath).not.toBe(ws.rootPath);
    const events = host.repos.events.list(session.id);
    expect(events.some((e) => e.type === 'agent.message' && e.text === 'Earlier answer from the CLI')).toBe(true);
    expect(events.some((e) => e.type === 'notice' && e.text.startsWith('Continued the conversation from the agent’s CLI.'))).toBe(true);
    expect(events.some((e) => e.type === 'agent.message' && e.text.includes('carrying on'))).toBe(true);

    // Once continued, it is no longer offered.
    const again = await host.handlers['sessions.cliList']({ workspaceId: ws.id });
    expect(again.sessions.some((x) => x.sessionId === 'cli-1')).toBe(false);
  });

  it('continues with no first message: the conversation loads and the session waits ready, nothing sent', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    cliConversation('cli-2', ws.rootPath, 'Tidy the parser');
    const session = await host.handlers['sessions.create']({
      workspaceId: ws.id,
      agentId: 'fake',
      title: 'Tidy the parser',
      prompt: [],
      permissionProfile: 'ask',
      bringChanges: false,
      continueFrom: 'cli-2',
    });
    await waitFor(() => host.repos.sessions.require(session.id).state === 'ready');
    expect(host.repos.turns.list(session.id)).toHaveLength(0);
    expect(host.repos.queue.list(session.id)).toHaveLength(0);
    const events = host.repos.events.list(session.id);
    expect(events.some((e) => e.type === 'agent.message' && e.text === 'Earlier answer from the CLI')).toBe(true);
    // Only what was said in the CLI shows, marked as such; nothing was sent.
    expect(events.flatMap((e) => (e.type === 'user.message' ? [e.origin] : []))).toEqual(['cli']);
    expect(events.some((e) => e.type === 'turn.started')).toBe(false);
  });

  it('does not offer a conversation the session left for a fresh start', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    cliConversation('cli-3', ws.rootPath, 'Rename the parser');
    const session = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: [], permissionProfile: 'ask', bringChanges: false, continueFrom: 'cli-3' });
    await waitFor(() => host.repos.sessions.require(session.id).state === 'ready');
    await host.sessions.freshStart(session.id, 'say fresh', { sections: [], usedBefore: null, sizeBefore: null });
    await waitFor(() => host.repos.sessions.require(session.id).state === 'ready' && host.repos.turns.list(session.id).some((t) => t.endedAt));
    expect(host.repos.sessions.require(session.id).agentSessionId).not.toBe('cli-3');
    expect(host.sessions.agentSessions(session.id)).toContain('cli-3');
    const { sessions: listed } = await host.handlers['sessions.cliList']({ workspaceId: ws.id });
    expect(listed.some((x) => x.sessionId === 'cli-3')).toBe(false);
  });

  it('needs a first message unless it continues a conversation', () => {
    const base = { workspaceId: '00000000-0000-4000-8000-000000000000', agentId: 'fake', permissionProfile: 'ask', bringChanges: false } as const;
    const schema = hostApi['sessions.create'].input;
    expect(schema.safeParse({ ...base, prompt: [] }).success).toBe(false);
    expect(schema.safeParse({ ...base, prompt: [], continueFrom: 'cli-1' }).success).toBe(true);
  });
});

describe('SR-10 which CLI conversations belong to the repository', () => {
  it('takes the root, subfolders and other worktrees, however the path is spelt, and nothing beside them', async () => {
    const { placeIn } = await import('../src/host/cli-list.ts');
    expect(placeIn('C:\\Work\\Repo', 'c:/work/repo', [], 'win32')).toBeNull();
    expect(placeIn('c:\\work\\repo\\', 'C:\\Work\\Repo', [], 'win32')).toBeNull();
    expect(placeIn('\\\\?\\C:\\Work\\Repo\\packages\\api', 'C:\\Work\\Repo', [], 'win32')).toBe('packages/api');
    expect(placeIn('C:/Work/Repo-wt/x', 'C:\\Work\\Repo', ['C:/Work/Repo', 'C:/Work/Repo-wt'], 'win32')).toBe('worktree Repo-wt, x');
    expect(placeIn('C:\\Work\\Repository', 'C:\\Work\\Repo', [], 'win32')).toBeUndefined();
    // A repository at the filesystem root holds every folder.
    expect(placeIn('/', '/', [], 'linux')).toBeNull();
    expect(placeIn('/srv/app', '/', [], 'linux')).toBe('srv/app');
    // Linux paths keep their case.
    expect(placeIn('/home/a/Repo', '/home/a/repo', [], 'linux')).toBeUndefined();
    expect(placeIn('/home/a/repo/src', '/home/a/repo', [], 'linux')).toBe('src');
  });

  it('lists a conversation from a subfolder and from another worktree', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const other = join(root, 'repo-feature');
    await git(['worktree', 'add', '-q', '-b', 'feature', other], { cwd: repo });
    cliConversation('sub', join(ws.rootPath, 'src'), 'In a subfolder');
    cliConversation('wt', other, 'In another worktree');
    cliConversation('beside', `${ws.rootPath}-not`, 'Beside it');
    const { sessions: listed } = await host.handlers['sessions.cliList']({ workspaceId: ws.id });
    const fake = listed.filter((s) => s.agentId === 'fake');
    expect(fake.filter((s) => !s.outside).map((s) => [s.sessionId, s.where]).sort()).toEqual([['sub', 'src'], ['wt', 'worktree repo-feature']]);
    expect(fake.find((s) => s.sessionId === 'beside')).toMatchObject({ outside: true });
  });
});
