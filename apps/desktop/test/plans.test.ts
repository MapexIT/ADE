import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PLAN_LIMITS, PlanFile, PlanStartTask, type PlanView } from '@ade/contracts';
import { buildTaskPrompt } from '@ade/session-core';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { draftFromReply, draftPrompt } from '../src/host/plans.ts';
import { parsePlan, planYaml, PlanStore } from '../src/host/plan-store.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;
let workspaceId: string;

const ID = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-plan-'));
  repo = join(root, 'repo');
  mkdirSync(join(repo, 'src', 'auth'), { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  writeFileSync(join(repo, 'src', 'auth', 'login.ts'), 'export {};\n');
  writeFileSync(join(repo, 'src', 'auth', 'session.ts'), 'export {};\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ID });
  host = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
  workspaceId = (await host.handlers['workspace.open']({ path: repo })).id;
});

// Disposing kills every agent process still running; Windows runners can be slow at that.
afterEach(async () => {
  await host.dispose();
  removeTemp(root);
}, 60_000);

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

async function waitView(path: string, check: (v: PlanView) => boolean, timeoutMs = 20_000): Promise<PlanView> {
  const started = Date.now();
  for (;;) {
    const v = await host.handlers['plans.get']({ workspaceId, path });
    if (check(v)) return v;
    if (Date.now() - started > timeoutMs) throw new Error(`timed out: ${JSON.stringify(v.tasks.map((t) => [t.task.id, t.state]))}`);
    await new Promise((r) => setTimeout(r, 30));
  }
}

const stateOf = (v: PlanView, id: string) => v.tasks.find((t) => t.task.id === id)?.state;
const ready = (id: string) => host.repos.sessions.require(id).state === 'ready' && host.repos.turns.list(id).every((t) => t.endedAt);

async function savePlan(tasks: unknown[], path = 'checkout.yaml') {
  const plan = PlanFile.parse({ version: 1, title: 'Checkout', goal: 'Rebuild the checkout', tasks });
  return host.handlers['plans.save']({ workspaceId, path, plan, create: true });
}

async function startTask(path: string, taskId: string, brief: string, extra: { onTopOf?: string; agentId?: 'fake' } = {}) {
  const [preview] = await host.handlers['plans.startPreview']({ workspaceId, path, taskIds: [taskId] });
  const prompt = extra.onTopOf ? preview!.onTopPrompt! : preview!.prompt;
  expect(prompt.startsWith(brief)).toBe(true);
  const { started } = await host.handlers['plans.start']({
    workspaceId,
    path,
    tasks: [{ taskId, agentId: extra.agentId ?? 'fake', profile: 'ask', prompt, ...(extra.onTopOf ? { onTopOf: extra.onTopOf } : {}) }],
  });
  return started[0]!.sessionId;
}

describe('PL-08 plans with the fake agent and real Git', () => {
  it('saves a plan as YAML, lists it, and refuses a plan with a cycle', async () => {
    const view = await savePlan([
      { id: 'T1', title: 'Login', brief: 'edit src/auth/login.ts one', paths: ['src/auth/**'] },
      { id: 'T2', title: 'Session', paths: ['src/auth/session.ts'] },
      { id: 'T3', title: 'Docs', after: ['T1', 'T2'] },
    ]);
    expect(view.tasks.map((t) => [t.task.id, t.wave, t.state])).toEqual([
      ['T1', 1, 'ready'],
      ['T2', 1, 'ready'],
      ['T3', 2, 'blocked'],
    ]);
    // Collision forecast from the tracked files.
    expect(view.tasks[0]!.overlaps).toEqual([{ taskId: 'T2', files: 1, examples: ['src/auth/session.ts'] }]);
    const text = readFileSync(join(repo, '.ade', 'plans', 'checkout.yaml'), 'utf8');
    expect(text).toContain('title: Checkout');
    expect(text).not.toContain('state');
    expect(parsePlan(text).plan?.tasks).toHaveLength(3);
    expect(await host.handlers['plans.list']({ workspaceId })).toEqual([{ path: 'checkout.yaml', title: 'Checkout', tasks: 3, landed: 0, error: null }]);

    const cyclic = PlanFile.parse({ version: 1, title: 'Bad', tasks: [{ id: 'A', title: 'a', after: ['B'] }, { id: 'B', title: 'b', after: ['A'] }] });
    await expect(host.handlers['plans.save']({ workspaceId, path: 'bad.yaml', plan: cyclic, create: true })).rejects.toThrow(/A → B → A/);
    expect(existsSync(join(repo, '.ade', 'plans', 'bad.yaml'))).toBe(false);
    // The draft view still shows the problem and gives no wave.
    const draft = await host.handlers['plans.forecast']({ workspaceId, path: null, plan: cyclic });
    expect(draft.problems).toHaveLength(1);
    expect(draft.tasks.map((t) => t.wave)).toEqual([0, 0]);
    const empty = PlanFile.parse({ version: 1, title: 'x', tasks: [] });
    await expect(host.handlers['plans.save']({ workspaceId, path: 'checkout.yaml', plan: empty, create: true })).rejects.toThrow(/already exists/);
  });

  it('starts a task as a session with its fence and link, follows it to Landed, and opens the next wave once', async () => {
    const notes: { title: string; body: string }[] = [];
    host.bus.on('notify', (n) => notes.push(n));
    await savePlan([
      { id: 'T1', title: 'Login', brief: 'edit src/auth/login.ts one', paths: ['src/auth/**'] },
      { id: 'T2', title: 'Next', after: ['T1'] },
    ]);
    const sessionId = await startTask('checkout.yaml', 'T1', 'edit src/auth/login.ts one');
    const session = host.repos.sessions.require(sessionId);
    expect(session.title).toBe('T1: Login');
    expect(host.plans.links.get(sessionId)).toMatchObject({ planPath: 'checkout.yaml', taskId: 'T1', onTopOf: null });
    await waitFor(() => host.repos.events.list(sessionId).some((e) => e.type === 'fence.set'));
    const fence = host.repos.events.list(sessionId).find((e) => e.type === 'fence.set');
    expect(fence).toMatchObject({ globs: ['src/auth/**'] });
    expect(host.repos.events.list(sessionId).some((e) => e.type === 'notice' && e.text.startsWith('Started for task T1 of the plan "Checkout"'))).toBe(true);
    expect(host.repos.audit.forSession(sessionId, 'plan.task_started')).toHaveLength(1);

    await waitFor(() => ready(sessionId));
    let view = await waitView('checkout.yaml', (v) => stateOf(v, 'T1') === 'to-review');
    expect(view.tasks[0]!.attempts).toHaveLength(1);
    await expect(host.handlers['plans.markDone']({ workspaceId, path: 'checkout.yaml', taskId: 'T1' })).rejects.toThrow(/not landed/);

    await host.handlers['sessions.land']({ sessionId, mode: 'apply', files: ['src/auth/login.ts'] });
    view = await waitView('checkout.yaml', (v) => stateOf(v, 'T1') === 'landed' && stateOf(v, 'T2') === 'ready');
    await waitFor(() => notes.some((n) => n.title === 'Wave 2 is ready to start'));
    expect(notes.find((n) => n.title === 'Wave 2 is ready to start')?.body).toBe('Checkout: T2 can start. Nothing has been started.');
    // Nothing started by itself.
    expect(host.repos.sessions.list(workspaceId)).toHaveLength(1);

    // Mark done in file keeps the task landed without the session.
    view = await host.handlers['plans.markDone']({ workspaceId, path: 'checkout.yaml', taskId: 'T1' });
    expect(view.tasks[0]!.task.done).toBe(true);
    expect(readFileSync(join(repo, '.ade', 'plans', 'checkout.yaml'), 'utf8')).toContain('done: true');
    await new Promise((r) => setTimeout(r, 300));
    expect(notes.filter((n) => n.title.startsWith('Wave'))).toHaveLength(1);
  });

  it('a discarded attempt makes the task Ready again and stays listed; deleting the session removes its link', async () => {
    await savePlan([{ id: 'T1', title: 'Login', brief: 'edit src/auth/login.ts one', paths: ['src/auth/**'] }]);
    const first = await startTask('checkout.yaml', 'T1', 'edit src/auth/login.ts one');
    await waitFor(() => ready(first));
    await host.handlers['sessions.discard']({ sessionId: first });
    let view = await waitView('checkout.yaml', (v) => stateOf(v, 'T1') === 'ready');
    expect(view.tasks[0]!.attempts.map((a) => a.state)).toEqual(['discarded']);
    expect(view.tasks[0]!.evidence).toBeNull();

    const second = await startTask('checkout.yaml', 'T1', 'edit src/auth/login.ts one');
    await expect(host.handlers['plans.start']({ workspaceId, path: 'checkout.yaml', tasks: [{ taskId: 'T1', agentId: 'fake', profile: 'ask', prompt: 'x' }] })).rejects.toThrow(
      /already running/,
    );
    await waitFor(() => ready(second));
    view = await waitView('checkout.yaml', (v) => v.tasks[0]!.attempts.length === 2 && stateOf(v, 'T1') === 'to-review');

    await host.handlers['sessions.deleteEnded']({ workspaceId, sessionIds: [first] });
    expect(host.plans.links.get(first)).toBeNull();
    expect(host.plans.links.get(second)).not.toBeNull();
  });

  it('starts on top of an unlanded prerequisite from its last checkpoint and says "Land after"', async () => {
    await savePlan([
      { id: 'T1', title: 'Login', brief: 'edit src/auth/login.ts one', paths: ['src/auth/**'] },
      { id: 'T2', title: 'Docs', brief: 'edit docs/notes.md two', paths: ['docs/**'], after: ['T1'] },
    ]);
    const t1 = await startTask('checkout.yaml', 'T1', 'edit src/auth/login.ts one');
    await waitFor(() => ready(t1));
    let view = await waitView('checkout.yaml', (v) => !!v.tasks[1]!.onTop);
    const checkpoint = host.repos.turns.list(t1).at(-1)!.endCheckpoint!;
    expect(view.tasks[1]).toMatchObject({ state: 'blocked', onTop: { taskId: 'T1', sessionId: t1, checkpoint } });
    // The dialog offers it on top, and says why it does not start without.
    expect((await host.handlers['plans.startPreview']({ workspaceId, path: 'checkout.yaml', taskIds: ['T2'] }))[0]).toMatchObject({ startable: false, reason: 'T2 waits for T1 to land.', onTop: { taskId: 'T1' } });
    // Without "on top of" a blocked task does not start.
    await expect(host.handlers['plans.start']({ workspaceId, path: 'checkout.yaml', tasks: [{ taskId: 'T2', agentId: 'fake', profile: 'ask', prompt: 'x' }] })).rejects.toThrow(/waits for T1/);

    const t2 = await startTask('checkout.yaml', 'T2', 'edit docs/notes.md two', { onTopOf: t1 });
    // VERIFY answered: sessions.create accepts a live session's checkpoint commit as baseRef.
    expect(host.repos.sessions.require(t2).baseCommit).toBe(checkpoint);
    await waitFor(() => ready(t2));
    expect(readFileSync(join(host.repos.sessions.require(t2).worktreePath!, 'src', 'auth', 'login.ts'), 'utf8')).toBe('one');
    view = await waitView('checkout.yaml', (v) => stateOf(v, 'T2') === 'to-review');
    expect(view.tasks[1]!.landAfter).toBe('T1');
    expect(view.tasks[1]!.attempts[0]!.onTopOf).toEqual({ taskId: 'T1', sessionId: t1 });
  });

  it('one task of a wave that cannot start is named, and the others run', async () => {
    await savePlan([
      { id: 'T1', title: 'One', brief: 'say one' },
      { id: 'T2', title: 'Two', brief: 'say two' },
      { id: 'T3', title: 'Three', brief: 'say three' },
    ]);
    const tasks = ['T1', 'T2', 'T3'].map((taskId) => ({ taskId, agentId: 'fake' as const, profile: 'ask' as const, prompt: 'say hi', ...(taskId === 'T2' ? { baseRef: 'no-such-ref' } : {}) }));
    const res = await host.handlers['plans.start']({ workspaceId, path: 'checkout.yaml', tasks });
    expect(res.started.map((s) => s.taskId)).toEqual(['T1', 'T3']);
    expect(res.failed).toMatchObject([{ taskId: 'T2' }]);
    for (const s of res.started) await waitFor(() => ready(s.sessionId));
  });

  it('the concurrency cap queues the third task of a wave', async () => {
    host.repos.settings.set('concurrencyCap', 2);
    await savePlan([
      { id: 'T1', title: 'One', brief: 'hang' },
      { id: 'T2', title: 'Two', brief: 'hang' },
      { id: 'T3', title: 'Three', brief: 'hang' },
    ]);
    const previews = await host.handlers['plans.startPreview']({ workspaceId, path: 'checkout.yaml', taskIds: ['T1', 'T2', 'T3'] });
    const { started } = await host.handlers['plans.start']({
      workspaceId,
      path: 'checkout.yaml',
      tasks: previews.map((p) => ({ taskId: p.taskId, agentId: 'fake' as const, profile: 'ask' as const, prompt: p.prompt })),
    });
    expect(started.map((s) => s.state)).toEqual(['starting', 'starting', 'queued']);
    const view = await waitView('checkout.yaml', (v) => stateOf(v, 'T1') === 'working' && stateOf(v, 'T2') === 'working');
    expect(stateOf(view, 'T3')).toBe('queued');
    expect(view.counts).toMatchObject({ total: 3, working: 2, queued: 1 });
    // The queued one first, so cancelling another does not let it start a new hanging agent.
    for (const s of [...started].reverse()) await Promise.resolve(host.handlers['sessions.cancel']({ sessionId: s.sessionId })).catch(() => undefined);
  });

  it('evidence: a named check passes after the change and goes out of date after another change', async () => {
    const config = host.repos.runs.saveUser({ workspaceId, name: 'unit', command: [process.execPath, '-e', 'process.exit(0)'], cwd: repo });
    await host.handlers['checks.saveSettings']({ workspaceId, settings: { configIds: [config.id], afterTurn: false } });
    await savePlan([{ id: 'T1', title: 'Login', brief: 'edit src/auth/login.ts one', paths: ['src/auth/**'], doneWhen: { checks: ['unit', 'gone'] } }]);
    const id = await startTask('checkout.yaml', 'T1', 'edit src/auth/login.ts one');
    await waitFor(() => ready(id));
    let view = await host.handlers['plans.get']({ workspaceId, path: 'checkout.yaml' });
    expect(view.tasks[0]!.evidence?.checks.map((c) => c.status)).toEqual(['not-run', 'not-found']);

    await host.handlers['checks.run']({ sessionId: id });
    view = await host.handlers['plans.get']({ workspaceId, path: 'checkout.yaml' });
    expect(view.tasks[0]!.evidence?.checks.map((c) => c.status)).toEqual(['passes', 'not-found']);
    expect(view.tasks[0]!.evidence?.complete).toBe(false);

    await host.handlers['sessions.prompt']({ sessionId: id, content: [{ type: 'text', text: 'edit src/auth/login.ts two\nedit README.md changed' }] });
    await waitFor(() => host.repos.turns.list(id).length === 2 && ready(id));
    await host.fences.idle(id);
    view = await host.handlers['plans.get']({ workspaceId, path: 'checkout.yaml' });
    expect(view.tasks[0]!.evidence).toMatchObject({ checks: [{ name: 'unit', status: 'out-of-date' }, { name: 'gone', status: 'not-found' }], outside: ['README.md'], complete: false });
  });

  it('drafts a plan with an agent: a fenced YAML reply becomes a draft, an invalid one returns errors', async () => {
    const yaml = 'version: 1\\ntitle: Drafted\\ngoal: Faster login\\ntasks:\\n  - id: T1\\n    title: Cache tokens\\n    paths: [src/auth/**]\\n  - id: T2\\n    title: Docs\\n    after: [T1]';
    const good = await host.handlers['plans.draft']({ workspaceId, agentId: 'fake', goal: `say Here is the plan:\\n\`\`\`yaml\\n${yaml}\\n\`\`\`` });
    expect(good.problems).toEqual([]);
    expect(good.plan?.tasks.map((t) => [t.id, t.after])).toEqual([
      ['T1', []],
      ['T2', ['T1']],
    ]);
    // Nothing is saved by drafting.
    expect(await host.handlers['plans.list']({ workspaceId })).toEqual([]);

    const bad = await host.handlers['plans.draft']({ workspaceId, agentId: 'fake', goal: 'say ```yaml\\ntitle: No version\\ntasks: []\\n```' });
    expect(bad.plan).toBeNull();
    expect(bad.problems[0]).toMatch(/^version:/);
    expect(bad.reply).toContain('No version');
  });
});

describe('PL-08 draft helpers', () => {
  it('asks for YAML with the workspace checks, and reads a reply with plan problems as a draft with problems', () => {
    expect(draftPrompt('Faster login', ['unit', 'lint'])).toContain("run configurations: unit, lint.");
    expect(draftPrompt('Faster login', []).endsWith('Goal:\nFaster login')).toBe(true);
    const d = draftFromReply('```yaml\nversion: 1\ntitle: P\ntasks:\n  - id: A\n    title: a\n    after: [Z]\n```');
    expect(d.plan?.title).toBe('P');
    expect(d.problems).toEqual(['A comes after Z, which is not in this plan.']);
    expect(draftFromReply('not: [valid').problems[0]).toMatch(/The YAML is invalid/);
  });

  it('writes short YAML that reads back the same', () => {
    const plan = PlanFile.parse({ version: 1, title: 'P', tasks: [{ id: 'A', title: 'a' }, { id: 'B', title: 'b', after: ['A'], doneWhen: { checks: ['unit'] }, agent: 'codex' }] });
    const text = planYaml(plan);
    expect(text).not.toContain('brief');
    expect(text).not.toContain('paths');
    expect(parsePlan(text).plan).toEqual(plan);
  });

  it('the prompt of a task at every limit can still be started', () => {
    const long = (n: number) => 'word '.repeat(n / 5).trim();
    const plan = PlanFile.parse({
      version: 1,
      title: 'P'.repeat(PLAN_LIMITS.title),
      goal: long(PLAN_LIMITS.goal),
      tasks: [
        {
          id: 'T1',
          title: 'T'.repeat(PLAN_LIMITS.title),
          brief: long(PLAN_LIMITS.brief),
          paths: Array.from({ length: 20 }, (_, i) => `src/${String(i).padStart(2, '0')}/${'p'.repeat(185)}/**`),
          doneWhen: { checks: Array.from({ length: PLAN_LIMITS.checks }, (_, i) => `${i}${'c'.repeat(198)}`), notes: long(PLAN_LIMITS.notes) },
        },
      ],
    });
    // Before the fix the prompt was cut off at 40,000 characters, so plans.start refused the whole wave.
    const prompt = buildTaskPrompt(plan, plan.tasks[0]!, { onTopOf: 'T0' });
    expect(PlanStartTask.safeParse({ taskId: 'T1', agentId: 'fake', profile: 'ask', prompt }).success).toBe(true);
  });

  it('Save refuses to overwrite a plan that changed on disk since it was loaded; Overwrite (no hash) writes', async () => {
    const saved = await savePlan([{ id: 'T1', title: 'Login' }]);
    const file = join(repo, '.ade', 'plans', 'checkout.yaml');
    expect(saved.hash).toMatch(/^[0-9a-f]{64}$/);
    // plans.get reports the hash of the file as it is on disk.
    const loaded = await host.handlers['plans.get']({ workspaceId, path: 'checkout.yaml' });
    expect(loaded.hash).toBe(saved.hash);
    // A draft forecast is not a file and carries no hash.
    expect((await host.handlers['plans.forecast']({ workspaceId, path: 'checkout.yaml', plan: loaded.plan })).hash).toBeNull();

    // Unchanged on disk: Save with the loaded hash writes and returns the new hash.
    const edited = PlanFile.parse({ ...loaded.plan, goal: 'Mine' });
    const next = await host.handlers['plans.save']({ workspaceId, path: 'checkout.yaml', plan: edited, create: false, expectedHash: loaded.hash });
    expect(next.hash).not.toBe(loaded.hash);
    expect(readFileSync(file, 'utf8')).toContain('goal: Mine');

    // Another editor (or git checkout, or an agent) changes the file: Save with the old hash is refused, file untouched.
    const outside = 'version: 1\ntitle: Checkout\ngoal: Theirs # edited outside\ntasks:\n  - id: T1\n    title: Login\n';
    writeFileSync(file, outside);
    const mine = PlanFile.parse({ ...loaded.plan, goal: 'Mine again' });
    await expect(host.handlers['plans.save']({ workspaceId, path: 'checkout.yaml', plan: mine, create: false, expectedHash: next.hash })).rejects.toMatchObject({
      code: 'conflict',
      message: 'This plan changed on disk since you opened it.',
    });
    expect(readFileSync(file, 'utf8')).toBe(outside);
    const reloaded = await host.handlers['plans.get']({ workspaceId, path: 'checkout.yaml' });
    expect(reloaded.plan.goal).toBe('Theirs');

    // Overwrite (keep mine): no expected hash.
    const forced = await host.handlers['plans.save']({ workspaceId, path: 'checkout.yaml', plan: mine, create: false, expectedHash: null });
    expect(readFileSync(file, 'utf8')).toContain('goal: Mine again');
    expect(forced.hash).toBe((await host.handlers['plans.get']({ workspaceId, path: 'checkout.yaml' })).hash);
  });

  it('Mark done in file is refused with a conflict when the file changed on disk since it was loaded', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ade-plan-conflict-'));
    try {
      mkdirSync(join(dir, '.ade', 'plans'), { recursive: true });
      const file = join(dir, '.ade', 'plans', 'p.yaml');
      writeFileSync(file, 'version: 1\ntitle: P\ntasks:\n  - id: T1\n    title: a\n');
      const store = new PlanStore(() => dir);
      const { hash } = await store.load('w', 'p.yaml');
      writeFileSync(file, 'version: 1\ntitle: P\ntasks:\n  - id: T1\n    title: changed\n');
      await expect(store.markDone('w', 'p.yaml', 'T1', hash)).rejects.toMatchObject({ code: 'conflict' });
      expect(readFileSync(file, 'utf8')).not.toContain('done: true');
      // Save of a file that was deleted meanwhile is a conflict, not a silent re-create.
      const plan = PlanFile.parse({ version: 1, title: 'P', tasks: [{ id: 'T1', title: 'a' }] });
      const fresh = (await store.load('w', 'p.yaml')).hash;
      removeTemp(file);
      await expect(store.write('w', 'p.yaml', plan, false, fresh)).rejects.toMatchObject({ code: 'conflict' });
      expect(existsSync(file)).toBe(false);
      // With the current hash it goes through.
      writeFileSync(file, 'version: 1\ntitle: P\ntasks:\n  - id: T1\n    title: a\n');
      await store.markDone('w', 'p.yaml', 'T1', (await store.load('w', 'p.yaml')).hash);
      expect(readFileSync(file, 'utf8')).toContain('done: true');
    } finally {
      removeTemp(dir);
    }
  });

  it('Mark done in file keeps CRLF line ends, a byte order mark and comments', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ade-plan-style-'));
    try {
      mkdirSync(join(dir, '.ade', 'plans'), { recursive: true });
      const file = join(dir, '.ade', 'plans', 'p.yaml');
      writeFileSync(file, '\uFEFF# my plan\r\nversion: 1\r\ntitle: P\r\ntasks:\r\n  - id: T1 # first\r\n    title: a\r\n');
      await new PlanStore(() => dir).markDone('w', 'p.yaml', 'T1');
      expect(readFileSync(file, 'utf8')).toBe('\uFEFF# my plan\r\nversion: 1\r\ntitle: P\r\ntasks:\r\n  - id: T1 # first\r\n    title: a\r\n    done: true\r\n');
      writeFileSync(file, 'version: 1\ntitle: P\ntasks:\n  - id: T1\n    title: a\n');
      await new PlanStore(() => dir).markDone('w', 'p.yaml', 'T1');
      expect(readFileSync(file, 'utf8')).toBe('version: 1\ntitle: P\ntasks:\n  - id: T1\n    title: a\n    done: true\n');
    } finally {
      removeTemp(dir);
    }
  });
});
