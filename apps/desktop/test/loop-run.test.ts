import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoopRecipe, LoopRun, LoopStep, SessionEvent } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;
let workspaceId: string;

/** Passes when src/a.txt says what test/want.test.txt wants; prints how far off a number is. */
const CHECK = `const f = require('fs');
const read = (p) => f.existsSync(p) ? f.readFileSync(p, 'utf8').trim() : '';
const want = read('test/want.test.txt'), got = read('src/a.txt');
if (want === got) process.exit(0);
console.log('expected ' + want + ' but got ' + (got || 'nothing')); process.exit(1);
`;
const SIZE = `console.log('size ' + require('fs').readFileSync('size.txt', 'utf8').trim());`;

const start = () => createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY, loopRuns: { retryDelayMs: 50 } });

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-loop-'));
  repo = join(root, 'repo');
  mkdirSync(join(repo, 'test'), { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  await git(['config', 'core.autocrlf', 'false'], { cwd: repo });
  writeFileSync(join(repo, 'check.js'), CHECK);
  writeFileSync(join(repo, 'size.js'), SIZE);
  writeFileSync(join(repo, 'size.txt'), '10\n');
  writeFileSync(join(repo, 'test', 'want.test.txt'), 'right\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo });
  host = start();
  workspaceId = (await host.handlers['workspace.open']({ path: repo })).id;
});

afterEach(async () => {
  await host.dispose();
  removeTemp(root);
}, 60_000);

const small = { agentId: 'fake', modelId: 'fake-small' } as const;
const large = { agentId: 'fake', modelId: 'fake-large' } as const;
/** The fake agent runs the script lines in its prompt, so a step's instructions are what it does. */
const work = (instructions: string, over: object = {}): LoopStep => ({ kind: 'work', id: 'work', name: 'Worker', agents: [small], turns: 'round', memory: 'fresh', instructions, ...over }) as LoopStep;
const review = (instructions: string, over: object = {}): LoopStep => ({ kind: 'review', id: 'review', name: 'Reviewer', agents: [large], turns: 'round', memory: 'fresh', instructions, ...over }) as LoopStep;
const test: LoopStep = { kind: 'check', id: 'test', name: 'Tests', command: ['node', 'check.js'], cwd: '.', minutes: 5, metric: null };
const size = (target: number | null = null): LoopStep => ({ kind: 'check', id: 'size', name: 'Size', command: ['node', 'size.js'], cwd: '.', minutes: 5, metric: { pattern: 'size (\\d+)', better: 'lower', target, minChange: 0 } });
const recipe = (steps: LoopStep[], over: Partial<LoopRecipe> = {}): LoopRecipe => ({ name: 'Fix it', goal: 'Reach the goal', steps, keep: 'always', protect: ['**/*.test.*'], everyMinutes: 0, stop: { rounds: 6, minutes: 60, costUsd: null, tokens: null, stuck: 3 }, permissionProfile: 'auto-edit', fullAccess: false, lessons: true, ...over });

const get = async (id: string) => (await host.handlers['loops.list']({ workspaceId })).find((r) => r.id === id)!;
async function until(id: string, ok: (r: LoopRun) => boolean, timeoutMs = 90_000): Promise<LoopRun> {
  const by = Date.now() + timeoutMs;
  for (;;) {
    const r = await get(id);
    if (r && ok(r)) return r;
    if (Date.now() > by) throw new Error(`timed out: ${JSON.stringify({ status: r?.status, reason: r?.reason, rounds: r?.rounds.map((x) => [x.outcome, x.why, x.steps.map((s) => [s.name, s.status, s.summary.slice(0, 200)])]) }, null, 1)}`);
    await new Promise((x) => setTimeout(x, 40));
  }
}
const still = (r: LoopRun) => r.status !== 'running';
const go = (r: LoopRecipe) => host.handlers['loops.start']({ workspaceId, recipe: r });
const more = { rounds: 0, minutes: 0, costUsd: 0, tokens: 0, fresh: false, steer: null };
const prompts = (sessionId: string) => host.repos.events.list(sessionId).filter((e): e is Extract<SessionEvent, { type: 'user.message' }> => e.type === 'user.message');
const file = (r: LoopRun, p: string) => readFileSync(join(host.repos.sessions.require(r.keptSessionId!).worktreePath!, p), 'utf8').trim();

describe('PL-22: loops', () => {
  it('fixes until the check passes with two CLIs taking turns, then leaves one session that can land', async () => {
    const r = await go(recipe([work('ifmodel fake-small edit src/a.txt wrong\nifmodel fake-large edit src/a.txt right\nsay LEARNED: The value must be right for the check.', { agents: [small, large] }), test]));
    const done = await until(r.id, still);
    expect(done).toMatchObject({ status: 'done', reason: { kind: 'met' } });
    expect(done.baseline).toMatchObject([{ status: 'failed' }]);
    expect(done.rounds.map((x) => x.outcome)).toEqual(['not-yet', 'passed']);
    expect(done.rounds.map((x) => x.steps[0]!.agent?.modelId)).toEqual(['fake-small', 'fake-large']);
    expect(done.notes).toMatchObject([{ rounds: [1], by: 'agent' }]);
    // The second worker was told what failed.
    const second = prompts(done.rounds[1]!.steps[0]!.sessionId!)[0]!;
    expect(JSON.stringify(second)).toContain('expected right but got wrong');
    expect(second.origin).toBe('loop');

    const kept = host.repos.sessions.require(done.keptSessionId!);
    expect(kept.loopRunId).toBeUndefined();
    expect(kept.title).toBe('Fix it');
    expect(file(done, 'src/a.txt')).toBe('right');
    // The other worker is discarded, and the checkout is untouched.
    expect(host.repos.sessions.require(done.rounds[0]!.steps[0]!.sessionId!).state).toBe('discarded');
    expect(existsSync(join(repo, 'src/a.txt'))).toBe(false);
    const files = (await host.handlers['sessions.changes']({ sessionId: kept.id, turnIndex: null })).map((c) => c.path);
    expect(files).toEqual(['src/a.txt']);
    await host.handlers['sessions.land']({ sessionId: kept.id, mode: 'apply', files });
    expect(readFileSync(join(repo, 'src/a.txt'), 'utf8').trim()).toBe('right');
  }, 120_000);

  it('puts a protected test back, so changing it does not pass', async () => {
    const r = await go(recipe([work('edit test/want.test.txt cheat\nedit test/new.test.txt mine\nedit src/a.txt cheat\nsay Done.'), test], { stop: { rounds: 1, minutes: 60, costUsd: null, tokens: null, stuck: 3 } }));
    const paused = await until(r.id, still);
    expect(paused).toMatchObject({ status: 'paused', reason: { kind: 'rounds' } });
    expect(paused.rounds[0]).toMatchObject({ outcome: 'not-yet', restored: ['test/want.test.txt'] });
    expect(file(paused, 'test/want.test.txt')).toBe('right');
    expect(file(paused, 'test/new.test.txt')).toBe('mine');
    // Nothing lands while the loop is open.
    await expect(host.handlers['sessions.land']({ sessionId: paused.keptSessionId!, mode: 'apply', files: ['src/a.txt'] })).rejects.toThrow(/loop/);
    expect((await host.handlers['inbox.list']({})).filter((i) => i.loopRunId === r.id)).toMatchObject([{ kind: 'paused' }]);
  }, 120_000);

  it('pauses when stuck, takes the user’s edits and words on Resume, and never makes a second session', async () => {
    const r = await go(recipe([work('edit src/a.txt wrong\nsay Tried.'), test], { stop: { rounds: 9, minutes: 60, costUsd: null, tokens: null, stuck: 2 } }));
    const stuck = await until(r.id, still);
    expect(stuck.reason?.kind).toBe('stuck');
    expect(stuck.rounds.length).toBe(3);
    const kept = host.repos.sessions.require(stuck.keptSessionId!);
    writeFileSync(join(kept.worktreePath!, 'test', 'want.test.txt'), 'wrong\n');
    await host.handlers['loops.resume']({ runId: r.id, ...more, steer: 'I changed the test on purpose' });
    const done = await until(r.id, still);
    expect(done).toMatchObject({ status: 'done', keptSessionId: kept.id });
    expect(file(done, 'test/want.test.txt')).toBe('wrong');
    expect(JSON.stringify(prompts(kept.id).at(-1))).toContain('I changed the test on purpose');
    expect(new Set(done.rounds.flatMap((x) => x.steps.flatMap((s) => (s.sessionId ? [s.sessionId] : [])))).size).toBe(1);
    // Fresh memory: every round after the first began a new conversation.
    expect(host.repos.events.listOfTypes(kept.id, ['context.fresh_start'])).toHaveLength(3);
  }, 120_000);

  it('keeps a better number and takes a worse one back, and goes back to a round', async () => {
    const r = await go(recipe([work('ifmodel fake-small edit size.txt 7\nifmodel fake-large edit size.txt 9\nsay Done.', { agents: [small, large], memory: 'continue' }), size()], { keep: 'better', stop: { rounds: 2, minutes: 60, costUsd: null, tokens: null, stuck: 3 } }));
    const done = await until(r.id, still);
    expect(done.rounds.map((x) => x.outcome)).toEqual(['not-yet', 'reverted']);
    expect(done).toMatchObject({ status: 'done', best: 7, reason: { kind: 'rounds' } });
    expect(done.baseline![0]!.value).toBe(10);
    expect(file(done, 'size.txt')).toBe('7');
    await host.handlers['loops.delete']({ runId: r.id });
    expect(await get(r.id)).toBeUndefined();
    expect((await git(['for-each-ref', 'refs/ade/loops/'], { cwd: repo })).trim()).toBe('');
    expect(host.repos.sessions.get(done.keptSessionId!)).not.toBeNull();
  }, 120_000);

  it('needs the reviewer’s verdict, ignores what the reviewer writes, and skips it when a check failed', async () => {
    const r = await go(recipe([work('edit src/a.txt right\nsay Done.'), test, review('say Looks great to me!')], { stop: { rounds: 1, minutes: 60, costUsd: null, tokens: null, stuck: 3 } }));
    const paused = await until(r.id, still);
    expect(paused.rounds[0]!.steps.map((s) => s.status)).toEqual(['done', 'passed', 'failed']);
    expect(paused.rounds[0]!.steps[2]!.summary).toMatch(/no verdict/);
    expect(host.repos.sessions.require(paused.rounds[0]!.steps[2]!.sessionId!).permissionProfile).toBe('read-only');
    const back = await host.handlers['loops.goBack']({ runId: r.id, round: 0 });
    expect(back.headCommit).toBe(back.baseCommit);
    expect(existsSync(join(host.repos.sessions.require(paused.keptSessionId!).worktreePath!, 'src/a.txt'))).toBe(false);
    const ended = await host.handlers['loops.stop']({ runId: r.id });
    expect(ended).toMatchObject({ status: 'stopped', keptSessionId: null });
    expect(host.repos.sessions.require(paused.keptSessionId!).state).toBe('discarded');

    const passes = await go(recipe([work('edit src/a.txt right\nsay Done.'), test, review('say All good.\\nVERDICT: PASS')]));
    expect(await until(passes.id, still)).toMatchObject({ status: 'done' });
    const fails = await go(recipe([work('edit src/a.txt no\nsay Done.'), test, review('say VERDICT: PASS')], { stop: { rounds: 1, minutes: 60, costUsd: null, tokens: null, stuck: 3 } }));
    expect((await until(fails.id, still)).rounds[0]!.steps.map((s) => s.status)).toEqual(['done', 'failed', 'skipped']);
  }, 180_000);

  it('hands a step to the next CLI at a usage limit, and pauses when none is left', async () => {
    const limited = 'ifmodel fake-small fail Usage limit reached. Try again in 2 hours.\nifmodel fake-large edit src/a.txt right\nsay Done.';
    const both = await until((await go(recipe([work(limited, { agents: [small, large] }), test]))).id, still);
    expect(both).toMatchObject({ status: 'done' });
    expect(both.rounds[0]!.steps[0]!.agent?.modelId).toBe('fake-large');
    const alone = await until((await go(recipe([work(limited), test]))).id, still);
    expect(alone).toMatchObject({ status: 'paused', reason: { kind: 'quota' } });
    expect(alone.rounds[0]!.outcome).toBe('interrupted');
  }, 120_000);

  it('pauses at once without keeping the round, and after ADE closed goes on from the last kept one', async () => {
    const r = await go(recipe([work('edit src/a.txt half\nhang'), test]));
    await until(r.id, (x) => x.rounds.length === 1 && !!x.rounds[0]!.steps[0]?.sessionId && host.sessions.hasActiveTurn(x.rounds[0]!.steps[0]!.sessionId!));
    const paused = await host.handlers['loops.pause']({ runId: r.id, now: true });
    expect(paused).toMatchObject({ status: 'paused', reason: { kind: 'user' }, rounds: [{ outcome: 'interrupted' }] });
    const wt = host.repos.sessions.require(paused.rounds[0]!.steps[0]!.sessionId!).worktreePath!;
    expect(existsSync(join(wt, 'src/a.txt'))).toBe(false);

    await host.handlers['loops.resume']({ runId: r.id, ...more });
    await until(r.id, (x) => x.rounds.length === 2 && !!x.rounds[1]!.steps[0]?.sessionId && host.sessions.hasActiveTurn(x.rounds[1]!.steps[0]!.sessionId!));
    await host.dispose();
    host = start();
    const back = await until(r.id, still);
    expect(back).toMatchObject({ status: 'paused', reason: { kind: 'closed' } });
    expect(back.rounds.map((x) => x.outcome)).toEqual(['interrupted', 'interrupted']);
    // Finish with nothing kept yet: no result, no session left behind.
    const done = await host.handlers['loops.finish']({ runId: r.id });
    expect(done).toMatchObject({ status: 'done', keptSessionId: null });
    expect(host.repos.sessions.list(workspaceId).every((s) => s.state === 'discarded')).toBe(true);
  }, 120_000);

  it('asks first when the checks pass already, and takes other steps while paused', async () => {
    const pass: LoopStep = { ...(test as Extract<LoopStep, { kind: 'check' }>), command: ['node', '-e', '0'] };
    const r = await go(recipe([work('edit src/a.txt right\nsay Done.'), pass]));
    const asked = await until(r.id, still);
    expect(asked).toMatchObject({ status: 'paused', reason: { kind: 'check' }, rounds: [] });
    expect((await host.handlers['inbox.list']({})).some((i) => i.loopRunId === r.id)).toBe(true);
    await expect(host.handlers['loops.change']({ runId: r.id, steps: [pass] })).rejects.toThrow(/does the work/);
    const changed = await host.handlers['loops.change']({ runId: r.id, steps: [work('edit src/a.txt right\nsay Done.', { agents: [large] }), test] });
    expect(changed).toMatchObject({ baseline: null, reason: { kind: 'user' } });
    await host.handlers['loops.resume']({ runId: r.id, ...more });
    const done = await until(r.id, still);
    expect(done).toMatchObject({ status: 'done', baseline: [{ status: 'failed' }], rounds: [{ outcome: 'passed' }] });
    expect(done.rounds[0]!.steps[0]!.agent?.modelId).toBe('fake-large');
  }, 120_000);

  it('does not let a check pass on files it wrote itself', async () => {
    const fixes: LoopStep = { kind: 'check', id: 'fix', name: 'Format', command: ['node', '-e', "require('fs').writeFileSync('src/a.txt','right')"], cwd: '.', minutes: 5, metric: null };
    const r = await go(recipe([work('edit src/a.txt wrong\nsay Done.'), fixes, test], { stop: { rounds: 1, minutes: 60, costUsd: null, tokens: null, stuck: 3 } }));
    const paused = await until(r.id, still);
    expect(paused.rounds[0]!.steps.map((s) => s.status)).toEqual(['done', 'failed', 'failed']);
    expect(paused.rounds[0]!.steps[1]!.summary).toMatch(/It changed src\/a.txt/);
    expect(file(paused, 'src/a.txt')).toBe('wrong');
  }, 120_000);

  it('runs nothing after a pause that comes while a fresh conversation starts, and leaves no session behind', async () => {
    const r = await go(recipe([work('edit src/a.txt wrong\nsay Done.', { memory: 'fresh' }), test]));
    // The second round has begun, and its conversation is still starting.
    const at = await until(r.id, (x) => x.rounds.length === 2 && !!x.rounds[1]!.steps[0]?.sessionId);
    const id = at.rounds[1]!.steps[0]!.sessionId!;
    const paused = await host.handlers['loops.pause']({ runId: r.id, now: true });
    expect(paused.status).toBe('paused');
    const turns = host.repos.turns.list(id).length;
    expect(host.sessions.isBusy(id)).toBe(false);
    await new Promise((x) => setTimeout(x, 1500));
    expect(host.repos.turns.list(id)).toHaveLength(turns);
    expect((await get(r.id)).headCommit).toBe(paused.headCommit);

    // New conversations replace the session that held the work; the old one does not stay open.
    await host.handlers['loops.resume']({ runId: r.id, ...more, fresh: true });
    const stuck = await until(r.id, still);
    expect(stuck.keptSessionId).not.toBe(id);
    expect(host.repos.sessions.require(id).state).toBe('discarded');
    // The kept session discarded by hand: Finish still hands over the work.
    await host.handlers['sessions.discard']({ sessionId: stuck.keptSessionId! });
    const done = await host.handlers['loops.finish']({ runId: r.id });
    expect(done.status).toBe('done');
    expect(file(done, 'src/a.txt')).toBe('wrong');
    expect(host.repos.sessions.list(workspaceId).filter((s) => s.state !== 'discarded').map((s) => s.id)).toEqual([done.keptSessionId]);
  }, 120_000);

  it('stops while the first worktree is being made without leaving a session', async () => {
    const r = await go(recipe([work('say Done.'), test]));
    expect(await host.handlers['loops.stop']({ runId: r.id })).toMatchObject({ status: 'stopped' });
    await new Promise((x) => setTimeout(x, 1000));
    expect(host.repos.sessions.list(workspaceId).filter((s) => s.state !== 'discarded')).toEqual([]);
  }, 60_000);

  it('works through a backlog, and tells the user when a turn is cancelled in its session', async () => {
    const r = await go(recipe([work('edit TODO.md - [x] one\\n- [x] two\nsay Done.'), { kind: 'backlog', id: 'list', name: 'Backlog', path: 'TODO.md' }]));
    expect(await until(r.id, still)).toMatchObject({ status: 'done', rounds: [{ steps: [{}, { summary: 'All 2 items are ticked.' }] }] });
    const h = await go(recipe([work('hang'), test]));
    const at = await until(h.id, (x) => !!x.rounds[0]?.steps[0]?.sessionId && host.sessions.hasActiveTurn(x.rounds[0].steps[0].sessionId));
    await host.handlers['sessions.cancel']({ sessionId: at.rounds[0]!.steps[0]!.sessionId! });
    expect((await until(h.id, still)).reason?.text).toMatch(/cancelled/);
  }, 120_000);

  it('PL-23: turns a note into a lesson only when the user says so, with where it came from', async () => {
    const r = await until((await go(recipe([work('edit src/a.txt right\nsay LEARNED: The check compares two text files.'), test]))).id, still);
    const list = () => host.handlers['lessons.list']({ workspaceId });
    expect(JSON.stringify(await list())).not.toContain('two text files');
    const after = await host.handlers['loops.addLesson']({ runId: r.id, noteId: r.notes[0]!.id, text: 'The check compares two text files.', route: 'first-prompt' });
    expect(after.notes[0]!.lessonId).toBeTruthy();
    expect(JSON.stringify(await list())).toContain('"origin":"loop"');
    await expect(host.handlers['loops.addLesson']({ runId: r.id, noteId: r.notes[0]!.id, text: 'again', route: 'first-prompt' })).rejects.toThrow(/already/);
    const mine = await host.handlers['loops.notes']({ runId: r.id, notes: [{ id: null, text: 'My own note', carried: true }] });
    expect(mine.notes).toMatchObject([{ by: 'user', text: 'My own note' }]);
  }, 60_000);

  it('never moves its session onto a newer commit, so a later round cannot take the user’s commits back (RV-11)', async () => {
    const r = await until((await go(recipe([work('edit src/a.txt wrong'), test], { stop: { rounds: 1, minutes: 60, costUsd: null, tokens: null, stuck: 3 } }))).id, still);
    expect(r.status).toBe('paused');
    writeFileSync(join(repo, 'size.txt'), '5\n');
    await git(['commit', '-qam', 'user'], { cwd: repo });
    const sessionId = r.keptSessionId!;
    expect((await host.handlers['sessions.baseStatus']({ sessionId })).behind).toBe(0);
    await expect(host.handlers['sessions.rebase']({ sessionId, askAgent: false })).rejects.toThrow(/belongs to a loop/);
    await host.handlers['loops.finish']({ runId: r.id });
    expect((await host.handlers['sessions.baseStatus']({ sessionId })).behind).toBe(1);
    await host.handlers['sessions.rebase']({ sessionId, askAgent: false });
    expect((await host.handlers['sessions.changes']({ sessionId, turnIndex: null })).map((c) => c.path)).toEqual(['src/a.txt']);
  });
});
