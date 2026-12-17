import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BulkRun } from '@ade/contracts';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-bulk-'));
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
  vi.restoreAllMocks();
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
      setTimeout(tick, 25);
    };
    tick();
  });
}

const state = (id: string | null) => (id ? host.repos.sessions.require(id).state : null);
const item = (run: BulkRun, key: string) => run.items.find((i) => i.key === key)!;

describe('CO-15 bulk start', () => {
  it('starts 5 items under a cap of 2: queueing, a failed start with retry, and cancel of queued', async () => {
    await host.handlers['settings.set']({ key: 'concurrencyCap', value: 2 });
    const ws = await host.handlers['workspace.open']({ path: repo });
    // The third start is refused once (as a missing agent would be); the rest must still start.
    const create = host.sessions.create.bind(host.sessions);
    let refused = false;
    vi.spyOn(host.sessions, 'create').mockImplementation(async (input, extra) => {
      if (input.title === 'Task 3' && !refused) {
        refused = true;
        throw new Error('Fake Agent is not installed.');
      }
      return create(input, extra);
    });
    const events: (BulkRun | null)[] = [];
    host.bus.on('bulk.changed', (e) => events.push(e.run));

    const items = [1, 2, 3, 4, 5].map((n) => ({
      key: `task:${n}`,
      title: `Task ${n}`,
      prompt: `sleep 1500\nsay done ${n}`,
      // Items 4 and 5 preview the same branch name; each still gets its own.
      branch: n >= 4 ? 'agent/same-name' : `agent/task-${n}`,
      task: `Task ${n}`,
    }));
    const run = await host.handlers['bulk.start']({ workspaceId: ws.id, source: 'tasks', target: { kind: 'agent', agentId: 'fake', permissionProfile: 'ask' }, items });

    expect(run.items.map((i) => i.status)).toEqual(['started', 'started', 'failed', 'started', 'started']);
    expect(item(run, 'task:3').error).toBe('Fake Agent is not installed.');
    const started = run.items.filter((i) => i.sessionId).map((i) => state(i.sessionId));
    expect(started.filter((s) => s === 'queued')).toHaveLength(2);
    expect(started.filter((s) => s !== 'queued')).toHaveLength(2);
    expect(item(run, 'task:4').branch).toBe('agent/same-name');
    expect(item(run, 'task:5').branch).toBe('agent/same-name-2');
    expect(events.length).toBeGreaterThan(run.items.length);

    // Retry starts the failed item through the same path; with both slots taken it waits as Queued.
    const retried = await host.handlers['bulk.retry']({ runId: run.id, key: 'task:3' });
    expect(item(retried, 'task:3')).toMatchObject({ status: 'started', error: null, attempts: 2 });
    expect(state(item(retried, 'task:3').sessionId)).toBe('queued');
    await expect(host.handlers['bulk.retry']({ runId: run.id, key: 'task:1' })).rejects.toMatchObject({ code: 'invalid_state' });

    // Cancel discards only the queued ones; nothing was created on disk for them.
    const queuedKeys = retried.items.filter((i) => state(i.sessionId) === 'queued').map((i) => i.key);
    expect(queuedKeys).toHaveLength(3);
    const after = await host.handlers['bulk.cancelQueued']({ runId: run.id });
    for (const key of queuedKeys) {
      expect(item(after, key).status).toBe('cancelled');
      expect(state(item(after, key).sessionId)).toBe('discarded');
    }
    const running = after.items.filter((i) => i.status === 'started');
    expect(running).toHaveLength(2);
    await waitFor(() => running.every((i) => state(i.sessionId) === 'ready'));
    // Nothing else starts once the running ones finish: the cancelled sessions stay discarded.
    await new Promise((r) => setTimeout(r, 200));
    for (const key of queuedKeys) expect(state(item(after, key).sessionId)).toBe('discarded');

    const audit = host.repos.audit.exportAll(ws.id).map((a) => a.action);
    expect(audit).toContain('bulk.started');
    expect(audit).toContain('bulk.retried');
    expect(audit).toContain('bulk.cancelledQueued');
    expect(audit.filter((a) => a === 'session.created')).toHaveLength(5);
    expect(await host.handlers['bulk.list']({ workspaceId: ws.id })).toHaveLength(1);
  }, 60_000);

  it('links work items, names branches as a single start does, and marks a session that fails to start', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const run = await host.handlers['bulk.start']({
      workspaceId: ws.id,
      source: 'work-items',
      target: { kind: 'agent', agentId: 'fake', permissionProfile: 'ask', baseRef: 'no-such-ref' },
      items: [{ key: 'sc-1', title: 'One', prompt: 'say one', branch: 'agent/sc-1-one', workItem: { ref: 'sc-1', url: null, acceptance: '' } }],
    });
    // A base that does not exist refuses the start with the reason in words.
    expect(item(run, 'sc-1')).toMatchObject({ status: 'failed', workItemRef: 'sc-1' });
    expect(item(run, 'sc-1').error).toMatch(/commit/);

    const ok = await host.handlers['bulk.start']({
      workspaceId: ws.id,
      source: 'work-items',
      target: { kind: 'agent', agentId: 'fake', permissionProfile: 'ask' },
      items: [{ key: 'sc-1', title: 'One', prompt: 'say one', branch: 'agent/sc-1-one', workItem: { ref: 'sc-1', url: null, acceptance: '' } }],
    });
    const session = host.repos.sessions.require(item(ok, 'sc-1').sessionId!);
    expect(session).toMatchObject({ workItemRef: 'sc-1', branch: 'agent/sc-1-one' });
    await waitFor(() => state(session.id) === 'ready');

    // A second session for the same item (as a single start would make) gets its own branch instead of failing.
    const again = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', title: 'One', prompt: [{ type: 'text', text: 'say again' }], permissionProfile: 'ask', bringChanges: false, workItemRef: 'sc-1' });
    expect(again.branch).toBe('agent/sc-1-one-2');
    await waitFor(() => state(again.id) === 'ready');

    // A setup failure stops the session before its first turn: the bulk item says so, with the reason.
    mkdirSync(join(repo, '.ade'), { recursive: true });
    writeFileSync(join(repo, '.ade', 'workspace.yaml'), `setup:\n  - ["${process.execPath.replace(/\\/g, '/')}", "-e", "process.exit(3)"]\n`);
    const failing = await host.handlers['bulk.start']({
      workspaceId: ws.id,
      source: 'tasks',
      target: { kind: 'agent', agentId: 'fake', permissionProfile: 'ask' },
      items: [{ key: 'task:1', title: 'Setup fails', prompt: 'say never', branch: 'agent/setup-fails' }],
    });
    await waitFor(() => state(item(failing, 'task:1').sessionId) === 'interrupted');
    const listed = (await host.handlers['bulk.list']({ workspaceId: ws.id })).find((r) => r.id === failing.id)!;
    expect(item(listed, 'task:1').status).toBe('failed');
    expect(item(listed, 'task:1').error).toMatch(/Setup failed/);

    // Brought back in its own session: it counts as started, and Retry does not make a second one.
    writeFileSync(join(repo, '.ade', 'workspace.yaml'), 'setup: []\n');
    const sessionId = item(listed, 'task:1').sessionId!;
    await host.handlers['sessions.prompt']({ sessionId, content: [{ type: 'text', text: 'say now it works' }] });
    await waitFor(() => state(sessionId) === 'ready');
    const now = (await host.handlers['bulk.list']({ workspaceId: ws.id })).find((r) => r.id === failing.id)!;
    expect(item(now, 'task:1')).toMatchObject({ status: 'started', error: null });
    await expect(host.handlers['bulk.retry']({ runId: failing.id, key: 'task:1' })).rejects.toMatchObject({ code: 'invalid_state' });
  }, 60_000);

  it('starts a workflow for 3 items: each run gets its item, and agent steps wait under the cap', async () => {
    await host.handlers['settings.set']({ key: 'concurrencyCap', value: 1 });
    mkdirSync(join(repo, '.ade', 'workflows'), { recursive: true });
    writeFileSync(
      join(repo, '.ade', 'workflows', 'build.yaml'),
      'name: Build\nnodes:\n  - { id: build, type: agent, agent: fake, prompt: "sleep 600\\nsay Built: {{workItem.description}} ({{workItem.ref}})" }\n  - { id: ok, type: gate }\nedges:\n  - { from: build, to: ok }\n',
    );
    const ws = await host.handlers['workspace.open']({ path: repo });
    const run = await host.handlers['bulk.start']({
      workspaceId: ws.id,
      source: 'work-items',
      target: { kind: 'workflow', workflowId: 'repo:build.yaml', agentOverrides: {} },
      items: ['sc-1', 'sc-2', 'sc-3'].map((ref) => ({ key: ref, title: `Item ${ref}`, prompt: `Do ${ref}`, workItem: { ref, url: null, acceptance: '' } })),
    });
    expect(run.kind).toBe('workflow');
    expect(run.targetLabel).toBe('Build');
    expect(run.items.every((i) => i.status === 'started' && i.runId)).toBe(true);

    // Every run starts; their agent steps are sessions, and only one works at a time under a cap of 1.
    const stepSession = (runId: string) => host.workflows.get(runId)?.nodes.find((n) => n.id === 'build')?.sessionId ?? null;
    await waitFor(() => run.items.every((i) => stepSession(i.runId!)));
    const states = run.items.map((i) => state(stepSession(i.runId!)));
    expect(states.filter((s) => s === 'queued')).toHaveLength(2);
    for (const i of run.items) expect(host.repos.sessions.require(stepSession(i.runId!)!).workItemRef).toBe(i.key);

    // Cancel the third run while its step is still queued; the first two go on to their gates and wait for the user.
    const third = run.items[2]!;
    const after = await host.handlers['bulk.cancelQueued']({ runId: run.id, keys: [third.key] });
    expect(item(after, third.key).status).toBe('cancelled');
    expect(state(stepSession(third.runId!))).toBe('discarded');
    await waitFor(() => host.workflows.get(third.runId!)?.status === 'cancelled' || host.workflows.get(third.runId!)?.status === 'failed');
    for (const i of run.items.slice(0, 2)) await waitFor(() => host.workflows.get(i.runId!)?.status === 'waiting-gate');
    // No gate is approved for the user.
    expect(host.workflows.get(run.items[0]!.runId!)?.nodes.find((n) => n.id === 'ok')?.status).toBe('waiting');
    const said = host.repos.events.list(stepSession(run.items[0]!.runId!)!).flatMap((e) => (e.type === 'agent.message' ? [e.text] : []));
    expect(said.join('')).toContain('Built: Do sc-1 (sc-1)');
  }, 60_000);

  it('items left pending when ADE closed mid-start become failed starts that can be retried', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const pending = { key: 'a', title: 'Task A', branch: null, workItemRef: null, status: 'pending', sessionId: null, runId: null, error: null, attempts: 0 };
    host.repos.settings.set('bulk.runs', [
      {
        id: 'run-1', workspaceId: ws.id, source: 'tasks', kind: 'agent', targetId: 'fake', targetLabel: 'Fake', createdAt: new Date().toISOString(),
        items: [pending], target: { kind: 'agent', agentId: 'fake', permissionProfile: 'ask' }, inputs: { a: { key: 'a', title: 'Task A', prompt: 'say retried' } },
      },
    ]);
    await host.dispose();
    host = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
    const [run] = host.bulk.list(ws.id);
    expect(item(run!, 'a')).toMatchObject({ status: 'failed', error: 'ADE was closed before this item started.' });
    const retried = await host.bulk.retry('run-1', 'a');
    expect(item(retried, 'a').status).toBe('started');
  }, 60_000);
});
