import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BaselineView, Session } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let userData: string;
let host: Host;
let workspaceId: string;
let disposed: boolean;

/** Fails with one tsc-style problem per line of marker.txt that says "broken". */
const CHECK = `const f = require('fs');
const lines = f.readFileSync('marker.txt', 'utf8').split(/\\r?\\n/);
let bad = 0;
lines.forEach((l, i) => { if (l.includes('broken')) { bad++; console.log('src/marker.ts(' + (i + 1) + ',1): error TS9' + String(i).padStart(3, '0') + ': ' + l); } });
process.exit(bad ? 1 : 0);
`;

async function makeRepo(marker: string, extra: Record<string, string> = {}) {
  root = mkdtempSync(join(tmpdir(), 'ade-base-'));
  repo = join(root, 'repo');
  userData = join(root, 'userData');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  writeFileSync(join(repo, 'check.js'), CHECK);
  writeFileSync(join(repo, 'marker.txt'), marker);
  for (const [path, content] of Object.entries(extra)) {
    mkdirSync(join(repo, path, '..'), { recursive: true });
    writeFileSync(join(repo, path), content);
  }
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo });
  host = createHost({ userData, node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
  disposed = false;
  workspaceId = (await host.handlers['workspace.open']({ path: repo })).id;
}

async function useChecks(...configs: { name: string; command: string[] }[]) {
  const ids = configs.map((c) => host.repos.runs.saveUser({ workspaceId, name: c.name, command: c.command, cwd: '.' }).id);
  await host.handlers['checks.saveSettings']({ workspaceId, settings: { configIds: ids, afterTurn: false } });
  return ids;
}

afterEach(async () => {
  if (!disposed) await host.dispose();
  removeTemp(root);
});

function waitFor<T>(check: () => T | undefined | null | false | Promise<T | undefined | null | false>, timeoutMs = 30_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = async () => {
      const v = await check();
      if (v) return resolve(v);
      if (Date.now() - started > timeoutMs) return reject(new Error('timed out waiting'));
      setTimeout(() => void tick(), 25);
    };
    void tick();
  });
}

const text = (t: string) => [{ type: 'text' as const, text: t }];

async function session(title: string, files: Record<string, string>, prompt = 'say ready'): Promise<Session & { worktreePath: string }> {
  const s = await host.sessions.create({ workspaceId, agentId: 'fake', prompt: text(prompt), permissionProfile: 'ask', title });
  await waitFor(() => host.repos.sessions.require(s.id).state === 'ready' && host.repos.turns.list(s.id).some((t) => t.endedAt));
  const live = host.repos.sessions.require(s.id) as Session & { worktreePath: string };
  for (const [path, content] of Object.entries(files)) writeFileSync(join(live.worktreePath, path), content);
  return live;
}

/** Waits until no check of the session is queued or running. */
const settled = (sessionId: string) =>
  waitFor(async () => {
    const v = await host.handlers['baseline.get']({ sessionId });
    return v.checks.every((c) => c.state === 'idle') && !v.waiting ? v : null;
  }, 60_000);

const baseRuns = () => host.repos.runs.history(workspaceId).filter((r) => r.sessionId === null);
const worktrees = async () => (await git(['worktree', 'list', '--porcelain'], { cwd: repo })).match(/^worktree /gm)?.length ?? 0;
const checkedEvents = (sessionId: string) => host.repos.events.listOfTypes(sessionId, ['baseline.checked']);

describe('RV-20 baseline', () => {
  it('says Failed before when the base is broken and the session leaves it, and confirms the agent', async () => {
    await makeRepo('ok\nbroken here\n');
    const [lint] = await useChecks({ name: 'lint', command: ['node', 'check.js'] });
    const s = await session('A', { 'other.txt': 'x\n' }, 'say I changed other.txt. The lint failure is pre-existing.');
    expect((await host.handlers['checks.run']({ sessionId: s.id }))[0]!.exitCode).toBe(1);

    const before = await host.handlers['baseline.get']({ sessionId: s.id });
    expect(before.claims).toEqual([{ turnIndex: 0, quote: 'The lint failure is pre-existing.', results: [] }]);
    expect(before.checks[0]!.base).toBeNull();

    await host.handlers['baseline.run']({ sessionId: s.id, configIds: [], force: false });
    const v = await settled(s.id);
    const check = v.checks.find((c) => c.configId === lint)!;
    expect(check.base).toMatchObject({ status: 'ran', exitCode: 1, fromSessionId: null });
    expect(check.verdict).toBe('before');
    expect(check.fresh.before.map((p) => p.path)).toEqual(['src/marker.ts']);
    expect(v.claims[0]!.results).toEqual([{ name: 'lint', confirmed: true }]);
    expect(checkedEvents(s.id)).toHaveLength(1);
  }, 120_000);

  it('says New when the base is fine and the session breaks it; a second session reuses the result', async () => {
    await makeRepo('ok\n');
    await useChecks({ name: 'test', command: ['node', 'check.js'] });
    const a = await session('A', { 'marker.txt': 'ok\nbroken now\n' });
    await host.handlers['checks.run']({ sessionId: a.id });
    await host.handlers['baseline.run']({ sessionId: a.id, configIds: [], force: false });
    const v = await settled(a.id);
    expect(v.checks[0]!.verdict).toBe('new');
    expect(v.checks[0]!.fresh.added).toHaveLength(1);
    expect((await host.handlers['baseline.prompt']({ sessionId: a.id })).text).toContain('src/marker.ts:2  TS9001  broken now');
    expect(baseRuns()).toHaveLength(1);

    const b = await session('B', { 'marker.txt': 'broken too\n' });
    expect(b.baseCommit).toBe(a.baseCommit);
    await host.handlers['checks.run']({ sessionId: b.id });
    const reused = await host.handlers['baseline.get']({ sessionId: b.id });
    expect(reused.checks[0]!.base).toMatchObject({ status: 'ran', exitCode: 0, fromSessionId: a.id });
    expect(reused.checks[0]!.verdict).toBe('new');
    // Without force nothing runs again.
    await host.handlers['baseline.run']({ sessionId: b.id, configIds: [], force: false });
    await settled(b.id);
    expect(baseRuns()).toHaveLength(1);
    expect(checkedEvents(b.id)).toHaveLength(0);
  }, 120_000);

  it('reads Could not tell when the setup fails on the base', async () => {
    // The setup passes in the session's worktree and fails in the base copy.
    await makeRepo('broken\n', {
      '.ade/workspace.yaml': 'setup:\n  - node setup.js\n',
      'setup.js': "process.exit(process.cwd().includes('baseline-tmp') ? 3 : 0);\n",
    });
    await useChecks({ name: 'lint', command: ['node', 'check.js'] });
    const s = await session('A', {});
    await host.handlers['checks.run']({ sessionId: s.id });
    await host.handlers['baseline.run']({ sessionId: s.id, configIds: [], force: false });
    const v = await settled(s.id);
    expect(v.checks[0]!.base).toMatchObject({ status: 'setup-failed', exitCode: 3 });
    expect(v.checks[0]!.verdict).toBe('unknown');
    expect(readdirSync(join(userData, 'baseline-tmp'))).toEqual([]);
  }, 120_000);

  it('cancel stops the run, removes the copy and writes no event', async () => {
    await makeRepo('ok\n');
    const [slow] = await useChecks({ name: 'slow', command: ['node', '-e', "require('fs').writeFileSync('started.txt','1'); setTimeout(() => process.exit(1), 60000)"] });
    const s = await session('A', {});
    // A failing result here to compare with, without waiting a minute for the slow check.
    const now = new Date().toISOString();
    host.repos.runs.record({ runConfigId: slow!, sessionId: s.id, worktreePath: s.worktreePath, command: ['node'], startedAt: now, endedAt: now, exitCode: 1, output: '' }, workspaceId);
    await host.handlers['baseline.run']({ sessionId: s.id, configIds: [], force: false });
    const tmp = join(userData, 'baseline-tmp');
    await waitFor(() => readdirSync(tmp).some((d) => existsSync(join(tmp, d, 'started.txt'))));
    expect((await host.handlers['baseline.get']({ sessionId: s.id })).checks[0]!.state).toBe('running');
    await host.handlers['baseline.cancel']({ sessionId: s.id });
    const v = await host.handlers['baseline.get']({ sessionId: s.id });
    expect(v.checks[0]!.state).toBe('idle');
    expect(v.checks[0]!.base).toBeNull();
    expect(checkedEvents(s.id)).toHaveLength(0);
    expect(readdirSync(tmp)).toEqual([]);
    expect(await worktrees()).toBe(2);
  }, 120_000);

  it('keeps the copy for reuse, and removes it on dispose with a clean worktree list', async () => {
    await makeRepo('broken\n');
    const [lint] = await useChecks({ name: 'lint', command: ['node', 'check.js'] });
    const s = await session('A', {});
    await host.handlers['checks.run']({ sessionId: s.id });
    await host.handlers['baseline.run']({ sessionId: s.id, configIds: [], force: false });
    await settled(s.id);
    const tmp = join(userData, 'baseline-tmp');
    expect(readdirSync(tmp)).toHaveLength(1);
    expect(await worktrees()).toBe(3);

    // Run the base again (forced) reuses the same copy; two agreeing runs stay "before".
    await host.handlers['baseline.run']({ sessionId: s.id, configIds: [lint!], force: true });
    const v: BaselineView = await settled(s.id);
    expect(v.checks[0]!.verdict).toBe('before');
    expect(checkedEvents(s.id)).toHaveLength(2);
    expect(readdirSync(tmp)).toHaveLength(1);

    // "Run again here" with a now-passing worktree reads Unstable.
    writeFileSync(join(s.worktreePath, 'marker.txt'), 'ok\n');
    expect((await host.handlers['baseline.rerunHere']({ sessionId: s.id, configId: lint! })).checks[0]!.verdict).toBe('unstable');

    await host.dispose();
    disposed = true;
    expect(readdirSync(tmp)).toEqual([]);
    expect((await git(['worktree', 'list', '--porcelain'], { cwd: repo })).match(/^worktree /gm)).toHaveLength(2);
  }, 120_000);
});
