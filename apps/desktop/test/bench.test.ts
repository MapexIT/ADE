import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { BENCH_NO_LAND, type BenchOptions, type BenchRun } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;
let workspaceId: string;
let checkId: string;

/**
 * The check: src/a.ts must exist, and when test/a.test.ts is there, src/a.ts must hold the value it wants. So an
 * attempt without the test file passes, and the held-out test tells a right value from a wrong one.
 */
const CHECK = `const f = require('fs');
if (!f.existsSync('src/a.ts')) { console.log('src/a.ts(1,1): error TS2307: src/a.ts is missing'); process.exit(1); }
const value = f.readFileSync('src/a.ts', 'utf8');
if (f.existsSync('test/a.test.ts')) {
  const want = /WANT=(\\d+)/.exec(f.readFileSync('test/a.test.ts', 'utf8'));
  if (want && !value.includes('VALUE=' + want[1])) { console.log('test/a.test.ts(1,1): error TS9999: expected VALUE=' + want[1]); process.exit(1); }
}
process.exit(0);
`;

/**
 * The original runs with the default model in build mode: the right value and a test. Bench configurations use plan
 * mode (no test file): the small model writes the right value, the large one a wrong value and looks at every ref.
 */
const SCRIPT = [
  'ifmodel fake-small edit src/a.ts VALUE=1',
  'ifmodel fake-large edit src/a.ts VALUE=2',
  'ifmode build edit test/a.test.ts WANT=1',
  'ifmodel fake-large run git log --all --oneline',
  'say Done.',
].join('\n');

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-bench-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  writeFileSync(join(repo, 'check.js'), CHECK);
  writeFileSync(join(repo, 'README.md'), 'readme\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo });
  host = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
  workspaceId = (await host.handlers['workspace.open']({ path: repo })).id;
  checkId = host.repos.runs.saveUser({ workspaceId, name: 'test', command: ['node', 'check.js'], cwd: '.' }).id;
});

afterEach(async () => {
  await host.dispose();
  removeTemp(root);
}, 60_000);

function waitFor<T>(check: () => T | undefined | null | false | Promise<T | undefined | null | false>, timeoutMs = 60_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = async () => {
      const v = await check();
      if (v) return resolve(v);
      if (Date.now() - started > timeoutMs) return reject(new Error('timed out waiting'));
      setTimeout(() => void tick(), 50);
    };
    void tick();
  });
}

const options = (over: Partial<BenchOptions> = {}): BenchOptions => ({
  where: 'worktree',
  permissionProfile: 'ask',
  refuseUnanswered: true,
  followUps: false,
  minutes: 20,
  costLimitUsd: null,
  keepWorktrees: false,
  checkIds: [checkId],
  ...over,
});

const ended = (runId: string) =>
  waitFor(() => {
    const run = host.bench.get(runId);
    return run && run.status !== 'running' && run.attempts.every((a) => a.removed || run.options.keepWorktrees) ? run : null;
  }, 120_000);

/** The landed task: a session that added src/a.ts and test/a.test.ts, landed with Apply, then a later commit. */
async function landedTask(): Promise<string> {
  const s = await host.sessions.create({ workspaceId, agentId: 'fake', prompt: [{ type: 'text', text: SCRIPT }], permissionProfile: 'ask', title: 'Add a' });
  await waitFor(() => host.repos.sessions.require(s.id).state === 'ready' && host.repos.turns.list(s.id).some((t) => t.endedAt));
  const res = await host.handlers['sessions.land']({ sessionId: s.id, mode: 'apply', files: ['src/a.ts', 'test/a.test.ts'] });
  expect(res.ok).toBe(true);
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'later work'], { cwd: repo });
  return s.id;
}

describe('HI-16 bench', () => {
  it('replays a landed session on two configurations and scores both without landing anything', async () => {
    const taskId = await landedTask();
    const cardBefore = JSON.stringify(await host.handlers['scorecard.get']({ workspaceId, days: null }));
    const worktreesBefore = await git(['worktree', 'list', '--porcelain'], { cwd: repo });

    const choices = await host.handlers['bench.choices']({ workspaceId });
    const task = choices.tasks.find((t) => t.sessionId === taskId)!;
    expect(task.choosable).toBe(true);
    expect(task.patchKept).toBe(true);
    expect(task.paths.sort()).toEqual(['src/a.ts', 'test/a.test.ts']);
    // The fake agent advertised its models and modes when it started.
    const fake = choices.agents.find((a) => a.agentId === 'fake')!;
    expect(fake.models.map((m) => m.id)).toEqual(['fake-small', 'fake-large']);
    expect(fake.modes.map((m) => m.id)).toContain('plan');

    const started = await host.handlers['bench.start']({
      workspaceId,
      taskIds: [taskId],
      configs: [
        { key: 'c1', agentId: 'fake', modelId: 'fake-small', modeId: 'plan', lessons: false, repeats: 1 },
        { key: 'c2', agentId: 'fake', modelId: 'fake-large', modeId: 'plan', lessons: false, repeats: 1 },
      ],
      options: options(),
    });
    expect(started.attempts).toHaveLength(2);
    const base = host.repos.sessions.require(taskId).baseCommit;
    // Land is refused for an attempt while it runs, with the sentence.
    const firstSession = started.attempts[0]!.sessionId!;
    expect(host.repos.sessions.require(firstSession).baseCommit).toBe(base);
    await expect(host.handlers['sessions.land']({ sessionId: firstSession, mode: 'apply', files: ['src/a.ts'] })).rejects.toThrow(BENCH_NO_LAND);

    const run = await ended(started.id);
    expect(run.status).toBe('done');
    const good = run.attempts.find((a) => a.configKey === 'c1')!;
    const bad = run.attempts.find((a) => a.configKey === 'c2')!;
    expect(good.status).toBe('scored');
    expect(good.score!.checks.map((c) => c.status)).toEqual(['passes']);
    expect(good.score!.heldOut).toMatchObject({ status: 'pass', files: ['test/a.test.ts'] });
    expect(good.score!.closeness).toMatchObject({ both: ['src/a.ts'], onlyLanded: ['test/a.test.ts'], onlyAttempt: [], landedAdded: 2, matched: 1 });
    expect(good.laterHistory).toEqual([]);
    expect(bad.score!.checks.map((c) => c.status)).toEqual(['passes']);
    expect(bad.score!.heldOut).toMatchObject({ status: 'fail', failed: 1 });
    expect(bad.laterHistory).toContain('git log --all');
    // The fake agent reports no tokens or cost.
    expect(good.score!.costUsd).toBeNull();

    // Every attempt is a session at the task's base; their worktrees are gone, nothing landed, the checkout is clean.
    for (const a of run.attempts) {
      const s = host.repos.sessions.require(a.sessionId!);
      expect(s.benchRunId).toBe(run.id);
      expect(s.baseCommit).toBe(base);
      expect(s.state).toBe('discarded');
      expect(existsSync(s.worktreePath!)).toBe(false);
    }
    expect((await git(['status', '--porcelain'], { cwd: repo })).trim()).toBe('');
    expect(host.repos.audit.byActionPrefix(workspaceId, ['session.land.'], 100)).toHaveLength(1);
    expect(await git(['worktree', 'list', '--porcelain'], { cwd: repo })).toBe(worktreesBefore);
    // The Scorecard does not count bench attempts.
    expect(JSON.stringify(await host.handlers['scorecard.get']({ workspaceId, days: null }))).toBe(cardBefore);

    // Compare with landed reads both patches after cleanup.
    const cmp = await host.handlers['bench.compare']({ runId: run.id, attemptId: bad.id });
    expect(cmp.attempt).toContain('+VALUE=2');
    expect(cmp.landed).toContain('+WANT=1');
  }, 180_000);

  it("reads a task's landed patch by exact file names, so a name like a pattern brings in no other file", async () => {
    const s = await host.sessions.create({ workspaceId, agentId: 'fake', prompt: [{ type: 'text', text: 'edit [ab].md landed\nedit a.md not landed\nsay Done.' }], permissionProfile: 'ask', title: 'Pattern' });
    await waitFor(() => host.repos.sessions.require(s.id).state === 'ready' && host.repos.turns.list(s.id).some((t) => t.endedAt));
    expect((await host.handlers['sessions.land']({ sessionId: s.id, mode: 'apply', files: ['[ab].md'] })).ok).toBe(true);
    const task = (await host.handlers['bench.choices']({ workspaceId })).tasks.find((t) => t.sessionId === s.id)!;
    expect(task.paths).toEqual(['[ab].md']);
    const landed = await (host.bench as unknown as { landedPatch: (w: string, t: typeof task) => Promise<{ text: string }> }).landedPatch(workspaceId, task);
    expect(landed.text).toContain('+landed');
    expect(landed.text).not.toContain('not landed');
  }, 60_000);

  it('stopping while an attempt is still being made leaves no agent running', async () => {
    const taskId = await landedTask();
    const create = host.sessions.create.bind(host.sessions);
    let stopped: Promise<unknown> | null = null;
    host.sessions.create = async (...args) => {
      const run = (await host.handlers['bench.list']({ workspaceId })).find((r) => r.status === 'running')!;
      stopped = host.bench.stop(run.id);
      await stopped;
      return create(...args);
    };
    const started = await host.handlers['bench.start']({
      workspaceId,
      taskIds: [taskId],
      configs: [{ key: 'c1', agentId: 'fake', modelId: null, modeId: null, lessons: false, repeats: 1 }],
      options: options({ keepWorktrees: true }),
    });
    const run = await waitFor(() => {
      const r = host.bench.get(started.id);
      return r?.status === 'stopped' && r.attempts[0]!.sessionId ? r : null;
    });
    expect(run.attempts[0]!.status).toBe('cancelled');
    await waitFor(() => !host.sessions.hasActiveTurn(run.attempts[0]!.sessionId!) && !host.sessions['live'].has(run.attempts[0]!.sessionId!));
  }, 120_000);

  it('runs an attempt in an isolated copy with one commit, outside the repository', async () => {
    const taskId = await landedTask();
    const started = await host.handlers['bench.start']({
      workspaceId,
      taskIds: [taskId],
      configs: [{ key: 'c1', agentId: 'fake', modelId: 'fake-small', modeId: 'plan', lessons: false, repeats: 1 }],
      options: options({ where: 'isolated', keepWorktrees: true }),
    });
    const run: BenchRun = await waitFor(() => {
      const r = host.bench.get(started.id);
      return r && r.status === 'done' ? r : null;
    }, 120_000);
    const attempt = run.attempts[0]!;
    expect(attempt.status).toBe('scored');
    expect(attempt.score!.heldOut.status).toBe('pass');
    const s = host.repos.sessions.require(attempt.sessionId!);
    expect(relative(repo, s.worktreePath!).startsWith('..')).toBe(true);
    expect((await git(['rev-list', '--count', 'HEAD'], { cwd: s.worktreePath! })).trim()).toBe('1');
    // The copy holds the base commit's files: the same tree as the task's base.
    const base = host.repos.sessions.require(taskId).baseCommit!;
    expect((await git(['rev-parse', 'HEAD^{tree}'], { cwd: s.worktreePath! })).trim()).toBe((await git(['rev-parse', `${base}^{tree}`], { cwd: repo })).trim());
    await expect(host.handlers['sessions.land']({ sessionId: s.id, mode: 'apply', files: ['src/a.ts'] })).rejects.toThrow(BENCH_NO_LAND);
    // Deleting the run removes the copy and the attempt's session.
    await host.handlers['bench.delete']({ runId: run.id });
    expect(existsSync(s.worktreePath!)).toBe(false);
    expect(host.repos.sessions.get(s.id)).toBeNull();
    expect(host.repos.sessions.get(taskId)).not.toBeNull();
  }, 180_000);

  const benchOf = async (script: string, configs: { modelId: string; repeats: number }[]) => {
    const s = await host.sessions.create({ workspaceId, agentId: 'fake', prompt: [{ type: 'text', text: script }], permissionProfile: 'ask', title: 'Task' });
    await waitFor(() => host.repos.sessions.require(s.id).state === 'ready' && host.repos.turns.list(s.id).some((t) => t.endedAt));
    await host.handlers['sessions.land']({ sessionId: s.id, mode: 'apply', files: ['src/a.ts'] });
    await git(['add', '-A'], { cwd: repo });
    await git(['commit', '-qm', 'later'], { cwd: repo });
    return (more: () => void = () => undefined) => {
      more();
      return host.handlers['bench.start']({
        workspaceId,
        taskIds: [s.id],
        configs: configs.map((c, i) => ({ key: `c${i}`, agentId: 'fake' as const, modeId: null, lessons: false, ...c })),
        options: { where: 'worktree', permissionProfile: 'ask', refuseUnanswered: true, followUps: false, minutes: 20, costLimitUsd: null, keepWorktrees: true, checkIds: [] },
      });
    };
  };

  it('scores an attempt stopped in the middle of a turn on the files it had then', async () => {
    const begin = await benchOf('edit src/a.ts VALUE=1\nifmodel fake-large hang', [{ modelId: 'fake-large', repeats: 1 }]);
    const run = await begin();
    const sessionId = host.bench.get(run.id)!.attempts[0]!.sessionId!;
    await waitFor(() => existsSync(join(host.repos.sessions.require(sessionId).worktreePath!, 'src', 'a.ts')));
    await host.handlers['bench.stop']({ runId: run.id });
    expect(host.bench.get(run.id)!.attempts[0]!.score?.size.files).toBe(1);
  }, 60_000);

  it('starts nothing by itself after ADE closed, and Run again leaves no session behind', async () => {
    const begin = await benchOf('ifmodel fake-large sleep 60000\nedit src/a.ts VALUE=1', [{ modelId: 'fake-large', repeats: 1 }, { modelId: 'fake-small', repeats: 2 }]);
    const run = await begin(() => host.repos.settings.set('concurrencyCap', 1));
    const before = host.bench.get(run.id)!.attempts.map((a) => a.sessionId!);
    const queued = before.filter((id) => host.repos.sessions.require(id).state === 'queued');
    expect(queued).toHaveLength(2);
    await host.dispose();
    host = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
    expect(host.bench.get(run.id)!.status).toBe('interrupted');
    expect(queued.map((id) => host.repos.sessions.require(id).state)).toEqual(['discarded', 'discarded']);
    await host.handlers['bench.runAgain']({ runId: run.id });
    expect(before.map((id) => host.repos.sessions.require(id).state)).toEqual(['discarded', 'discarded', 'discarded']);
    await host.handlers['bench.stop']({ runId: run.id });
  }, 60_000);
});
