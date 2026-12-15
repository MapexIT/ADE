import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

/** Parallel (PL) and session start (ST) bug hunt: the new-session dialog's host side and compare runs. */

let root: string;
let repo: string;
let host: Host;

const ID = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const text = (t: string) => [{ type: 'text' as const, text: t }];

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-pl-'));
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

describe('the base branch of a new session', { timeout: 60_000 }, () => {
  it('a base that does not exist says so, instead of asking for a first commit', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const create = (baseRef: string) => host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text('say hi'), permissionProfile: 'ask', bringChanges: false, baseRef });
    await expect(create('no-such-branch')).rejects.toThrow('"no-such-branch" is not a branch or commit in this repository.');
    await expect(create('--output=x')).rejects.toThrow('is not a branch or commit');
    expect(host.repos.sessions.list(ws.id)).toHaveLength(0);
  });

  it('a repository without commits still asks for a first commit', async () => {
    const empty = join(root, 'empty');
    mkdirSync(empty);
    await git(['init', '-q', '-b', 'main'], { cwd: empty });
    const ws = await host.handlers['workspace.open']({ path: empty });
    await expect(
      host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text('say hi'), permissionProfile: 'ask', bringChanges: false }),
    ).rejects.toThrow('needs at least one commit');
  });
});

describe('compare runs (PL-03)', { timeout: 60_000 }, () => {
  it('an agent that cannot start refuses the whole run before any session is created', async () => {
    const runtimes = (host.sessions as unknown as { runtimes: Map<string, object> }).runtimes;
    const fake = runtimes.get('fake')!;
    // A stand-in for an agent that is not installed here; nothing real is looked up or run.
    runtimes.set('codex', Object.create(fake, { launchable: { value: async () => ({ ok: false, reason: 'Codex is not installed.' }) } }));
    const ws = await host.handlers['workspace.open']({ path: repo });
    await expect(
      host.handlers['sessions.compare']({ workspaceId: ws.id, agentIds: ['fake', 'codex'], prompt: text('say hi'), permissionProfile: 'ask', bringChanges: false }),
    ).rejects.toThrow('Codex is not installed.');
    expect(host.repos.sessions.list(ws.id)).toHaveLength(0);
  });
});

describe('the bulk start cap line (CO-15, PL-02)', { timeout: 60_000 }, () => {
  it('counts sessions running in every workspace, since the cap is shared', async () => {
    const other = join(root, 'other');
    mkdirSync(other);
    await git(['init', '-q', '-b', 'main'], { cwd: other });
    writeFileSync(join(other, 'a.txt'), 'a\n');
    await git(['add', '-A'], { cwd: other });
    await git(['commit', '-q', '-m', 'init'], { cwd: other, env: ID });
    host.repos.settings.set('concurrencyCap', 2);
    const wsOther = await host.handlers['workspace.open']({ path: other });
    const busy = await host.handlers['sessions.create']({ workspaceId: wsOther.id, agentId: 'fake', prompt: text('hang'), permissionProfile: 'ask', bringChanges: false });
    await host.handlers['workspace.open']({ path: repo });
    expect(await host.handlers['sessions.slots']({})).toEqual({ cap: 2, live: 1 });
    await Promise.resolve(host.handlers['sessions.cancel']({ sessionId: busy.id })).catch(() => undefined);
  });
});

describe('workflow agent steps under the cap (WF-02, PL-02)', { timeout: 90_000 }, () => {
  it('cancelling a run whose agent step waits as Queued discards it, so it never starts later', async () => {
    mkdirSync(join(repo, '.ade', 'workflows'), { recursive: true });
    writeFileSync(join(repo, '.ade', 'workflows', 'one.yaml'), `name: One\nnodes:\n  - { id: work, type: agent, agent: fake, prompt: "say Step ran." }\n`);
    host.repos.settings.set('concurrencyCap', 1);
    const ws = await host.handlers['workspace.open']({ path: repo });
    const busy = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text('hang'), permissionProfile: 'ask', bringChanges: false });
    const started = await host.workflows.start({ workspaceId: ws.id, workflowId: 'repo:one.yaml' });
    const stepId = await waitFor(() => host.workflows.get(started.id)!.nodes.find((n) => n.id === 'work')!.sessionId);
    await waitFor(() => host.repos.sessions.get(stepId)?.state === 'queued');
    await host.handlers['workflows.cancel']({ runId: started.id });
    await waitFor(() => host.repos.sessions.get(stepId)?.state === 'discarded');
    await waitFor(() => host.repos.sessions.get(busy.id)?.state === 'working');
    await Promise.resolve(host.handlers['sessions.cancel']({ sessionId: busy.id }));
    await waitFor(() => host.repos.sessions.get(busy.id)?.state === 'ready');
    await new Promise((r) => setTimeout(r, 1500));
    expect(host.repos.sessions.get(stepId)?.state).toBe('discarded');
    expect(host.repos.events.list(stepId).some((e) => e.type === 'agent.message')).toBe(false);
  });
});

function waitFor<T>(check: () => T | undefined | null | false, timeoutMs = 20_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const v = check();
      if (v) return resolve(v);
      if (Date.now() - started > timeoutMs) return reject(new Error('timed out waiting'));
      setTimeout(tick, 25);
    };
    tick();
  });
}
