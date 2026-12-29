import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WorkflowRunView } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;

const ID = {
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
};
const ALL_FAKE = { 'claude-code': 'fake', codex: 'fake', opencode: 'fake' } as const;

function makeHost() {
  return createHost({
    userData: join(root, 'userData'),
    node: { command: process.execPath, args: [] },
    nodeEnv: {},
    fakeAgentEntry: FAKE_AGENT_ENTRY,
  });
}

/** A node script that passes when `file` exists in the working folder. */
const exists = (file: string) => `[node, -e, "process.exit(require('fs').existsSync('${file}') ? 0 : 1)"]`;

function writeWorkflow(name: string, yaml: string) {
  mkdirSync(join(repo, '.ade', 'workflows'), { recursive: true });
  writeFileSync(join(repo, '.ade', 'workflows', `${name}.yaml`), yaml);
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-wf-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ID });
  host = makeHost();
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
      setTimeout(tick, 25);
    };
    tick();
  });
}

const run = (id: string): WorkflowRunView => host.workflows.get(id)!;
const until = (id: string, status: WorkflowRunView['status'], current?: string) =>
  waitFor(() => {
    const r = run(id);
    return r.status === status && (current === undefined || r.current === current) ? r : null;
  });
const node = (r: WorkflowRunView, id: string) => r.nodes.find((n) => n.id === id)!;

const STORY = `
name: Story to pull request (test)
budgets: { loops: 3 }
nodes:
  - { id: plan, type: agent, agent: claude-code, profile: read-only, prompt: "say The plan for {{workItem.title}} is one file." }
  - { id: approve-plan, type: gate, question: "Is the plan right?" }
  - { id: build, type: agent, agent: codex, model: fake-large, profile: auto-edit, prompt: "edit feature.txt built\\nwhichmodel\\nsay Got: {{summary}}" }
  - { id: tests, type: command, run: ${exists('feature.txt')} }
  - { id: retry, type: loop, max: 3 }
  - { id: critique, type: agent, agent: opencode, profile: read-only, prompt: "say Reviewed the change." }
  - { id: review, type: gate, question: "Review the change before the pull request" }
  - { id: open-pr, type: land, mode: pull-request }
edges:
  - { from: plan, to: approve-plan }
  - { from: approve-plan, to: build, when: pass }
  - { from: build, to: tests }
  - { from: tests, to: critique, when: pass }
  - { from: tests, to: retry, when: fail }
  - { from: retry, to: build }
  - { from: critique, to: review }
  - { from: review, to: open-pr, when: pass }
`;

describe('workflow runs with real sessions (M6-T02)', () => {
  it('M6 gate: three agents, stops at both gates, hands off, lands one commit', async () => {
    writeWorkflow('story', STORY);
    const ws = await host.handlers['workspace.open']({ path: repo });
    const base = (await git(['rev-parse', 'HEAD'], { cwd: repo })).trim();
    const started = await host.workflows.start({
      workspaceId: ws.id,
      workflowId: 'repo:story.yaml',
      workItem: { title: 'Dark mode', ref: 'sc-42' },
      agentOverrides: ALL_FAKE,
    });

    // Gate 1.
    let r = await until(started.id, 'waiting-gate', 'approve-plan');
    expect(node(r, 'plan').summary).toBe('The plan for Dark mode is one file.');
    const inbox = host.sessions.inbox();
    expect(inbox.find((i) => i.kind === 'gate' && i.runId === started.id)?.title).toBe('Is the plan right?');
    expect(() =>
      host.handlers['workflows.decideGate']({ runId: started.id, nodeId: 'build', approved: true }),
    ).toThrow('not waiting');
    host.handlers['workflows.decideGate']({ runId: started.id, nodeId: 'approve-plan', approved: true });

    // Gate 2, after build (hand-off), tests and a third agent.
    r = await until(started.id, 'waiting-gate', 'review');
    const sessions = ['plan', 'build', 'critique'].map((id) => node(r, id).sessionId!);
    expect(new Set(sessions).size).toBe(3);
    expect(node(r, 'tests').status).toBe('passed');
    expect(node(r, 'build').attempts).toBe(1);
    const build = host.repos.sessions.require(sessions[1]!);
    const events = host.repos.events.list(build.id);
    expect(events.some((e) => e.type === 'agent.message' && e.text.includes('Model: fake-large'))).toBe(true);
    expect(
      events.some(
        (e) => e.type === 'agent.message' && e.text.includes('Got: The plan for Dark mode is one file.'),
      ),
    ).toBe(true);
    // The third agent starts from the build's end checkpoint, so it sees the built file.
    const critique = host.repos.sessions.require(sessions[2]!);
    expect(readFileSync(join(critique.worktreePath!, 'feature.txt'), 'utf8')).toBe('built');
    // Nothing has landed yet.
    expect((await git(['log', '--oneline', 'main'], { cwd: repo })).trim().split('\n')).toHaveLength(1);

    host.handlers['workflows.decideGate']({ runId: started.id, nodeId: 'review', approved: true });
    r = await until(started.id, 'succeeded');
    expect(node(r, 'open-pr').summary).toContain('push the branch and open the pull request yourself');

    // One commit with every node's work, directly on top of the run's base.
    const landed = host.repos.sessions.require(critique.id);
    expect(landed.state).toBe('landed');
    const parent = (await git(['rev-parse', `${landed.branch}~1`], { cwd: repo })).trim();
    expect(parent).toBe(base);
    expect(
      (await git(['show', '--name-only', '--format=%s', landed.branch!], { cwd: repo })).trim().split('\n'),
    ).toEqual(['Dark mode', '', 'feature.txt']);
    const audit = host.repos.audit.list(ws.id).map((a) => a.action);
    expect(audit).toEqual(
      expect.arrayContaining(['workflow.started', 'workflow.gate.approved', 'workflow.landed']),
    );
  }, 60_000);

  it('a failing check loops back, pauses at the loop limit, and resumes', async () => {
    writeWorkflow(
      'loop',
      `
name: Loop
nodes:
  - { id: build, type: agent, agent: fake, prompt: "say Trying." }
  - { id: tests, type: command, run: ${exists('never.txt')} }
  - { id: retry, type: loop, max: 2 }
  - { id: gate, type: gate }
edges:
  - { from: build, to: tests }
  - { from: tests, to: gate, when: pass }
  - { from: tests, to: retry, when: fail }
  - { from: retry, to: build }
`,
    );
    const ws = await host.handlers['workspace.open']({ path: repo });
    const started = await host.workflows.start({ workspaceId: ws.id, workflowId: 'repo:loop.yaml' });
    let r = await until(started.id, 'paused');
    expect(r.pauseReason).toContain('looped 2 times');
    expect(node(r, 'build').attempts).toBe(3);
    expect(host.sessions.inbox().some((i) => i.kind === 'paused' && i.runId === started.id)).toBe(true);
    const history = host.repos.runs.history(ws.id);
    expect(history.length).toBe(3);
    expect(history[0]!.exitCode).toBe(1);

    host.handlers['workflows.resume']({ runId: started.id });
    r = await waitFor(() => {
      const x = run(started.id);
      return x.status === 'paused' && node(x, 'build').attempts === 5 ? x : null;
    });
    await host.handlers['workflows.cancel']({ runId: started.id });
    expect(run(started.id).status).toBe('cancelled');
    expect(host.sessions.inbox().some((i) => i.runId === started.id)).toBe(false);
  }, 60_000);

  it('fans out to parallel checks; the gate waits for both while the cycle goes round once, then pauses (WF-16, WF-17)', async () => {
    writeWorkflow(
      'fan',
      `
name: Fan
nodes:
  - { id: build, type: agent, agent: fake, prompt: "say Built." }
  - { id: a, type: command, run: ${exists('README.md')} }
  - { id: b, type: command, run: ${exists('never.txt')} }
  - { id: review, type: gate, question: "Both checks ran" }
edges:
  - { from: build, to: a }
  - { from: build, to: b }
  - { from: a, to: review }
  - { from: b, to: review, when: pass }
  - { from: b, to: build, when: fail }
`,
    );
    const ws = await host.handlers['workspace.open']({ path: repo });
    const started = await host.workflows.start({ workspaceId: ws.id, workflowId: 'repo:fan.yaml' });
    expect(started.edges.map((e) => e.cycle)).toEqual([false, false, false, false, true]);
    const r = await until(started.id, 'paused');
    expect(r.pauseReason).toBe('The cycle back to build reached its limit of 1 round.');
    expect(node(r, 'build').attempts).toBe(2);
    expect(node(r, 'a').attempts).toBe(2);
    expect(node(r, 'b').attempts).toBe(2);
    expect(r.rounds).toEqual({ '4': 1 });
    // b went back round instead of passing, so the gate still waits for it: it never opened on a's result alone.
    expect(node(r, 'review').status).toBe('pending');
    const items = host.sessions.inbox().filter((i) => i.runId === started.id);
    expect(items.map((i) => i.kind)).toEqual(['paused']);
    await host.handlers['workflows.cancel']({ runId: started.id });
  }, 60_000);

  it('cancelling a run cancels the running agent', async () => {
    writeWorkflow(
      'hang',
      `name: Hang\nnodes:\n  - { id: work, type: agent, agent: fake, prompt: "say Starting.\\nhang" }\n`,
    );
    const ws = await host.handlers['workspace.open']({ path: repo });
    const started = await host.workflows.start({ workspaceId: ws.id, workflowId: 'repo:hang.yaml' });
    const sessionId = await waitFor(() => node(run(started.id), 'work').sessionId);
    await waitFor(() => host.repos.sessions.require(sessionId).state === 'working');
    await host.handlers['workflows.cancel']({ runId: started.id });
    expect(run(started.id).status).toBe('cancelled');
    await waitFor(() =>
      host.repos.events.list(sessionId).some((e) => e.type === 'turn.ended' && e.stopReason === 'cancelled'),
    );
  }, 30_000);

  it('retrying from a run paused at its cost limit is refused and leaves the run paused (WF-07)', async () => {
    writeWorkflow(
      'over',
      `name: Over\nbudgets: { costUsd: 0.1 }\nnodes:\n  - { id: a, type: agent, agent: fake, profile: auto-edit, prompt: "cost 0.4\\nedit one.txt first" }\n  - { id: ok, type: gate }\nedges:\n  - { from: a, to: ok }\n`,
    );
    const ws = await host.handlers['workspace.open']({ path: repo });
    const started = await host.workflows.start({ workspaceId: ws.id, workflowId: 'repo:over.yaml' });
    const paused = await until(started.id, 'paused');
    expect(paused.pauseReason).toMatch(/cost limit/);
    const head = host.repos.workflowRuns.get(started.id)!.context;
    expect(() => host.handlers['workflows.retryFrom']({ runId: started.id, nodeId: 'a' })).toThrow(/Raise the limit/);
    await new Promise((r) => setTimeout(r, 200));
    expect(run(started.id).status).toBe('paused');
    expect(host.repos.workflowRuns.get(started.id)!.context).toEqual(head);
  }, 60_000);

  it('cancelling a run counts what its running agent had cost (WF-07)', async () => {
    writeWorkflow('spend', `name: Spend\nnodes:\n  - { id: work, type: agent, agent: fake, prompt: "cost 0.4\\nhang" }\n`);
    const costs: { sessionId: string; costUsd: number | null }[] = [];
    host.bus.on('context.usage', (u) => costs.push(u));
    const ws = await host.handlers['workspace.open']({ path: repo });
    const started = await host.workflows.start({ workspaceId: ws.id, workflowId: 'repo:spend.yaml' });
    const sessionId = await waitFor(() => node(run(started.id), 'work').sessionId);
    await waitFor(() => costs.some((u) => u.sessionId === sessionId && u.costUsd === 0.4));
    await host.handlers['workflows.cancel']({ runId: started.id });
    expect(run(started.id).status).toBe('cancelled');
    expect(run(started.id).used.costUsd).toBeCloseTo(0.4);
    expect(node(run(started.id), 'work').status).toBe('stopped');
  }, 30_000);

  it('cancelling a run never starts a parallel agent step that waited its turn (WF-16)', async () => {
    writeWorkflow(
      'pair',
      `name: Pair\nnodes:\n  - { id: left, type: agent, agent: fake, prompt: "say Left.\\nhang" }\n  - { id: right, type: agent, agent: fake, prompt: "say Right.\\nhang" }\n`,
    );
    const ws = await host.handlers['workspace.open']({ path: repo });
    const started = await host.workflows.start({ workspaceId: ws.id, workflowId: 'repo:pair.yaml' });
    const first = await waitFor(() => node(run(started.id), 'left').sessionId ?? node(run(started.id), 'right').sessionId);
    await waitFor(() => host.repos.sessions.require(first).state === 'working');
    const ofRun = () => host.repos.sessions.list(ws.id).filter((x) => x.title.startsWith('Pair:'));
    expect(ofRun()).toHaveLength(1);
    const t0 = Date.now();
    await host.handlers['workflows.cancel']({ runId: started.id });
    // The hanging turn is cancelled, not waited for.
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(run(started.id).status).toBe('cancelled');
    await waitFor(() => host.repos.events.list(first).some((e) => e.type === 'turn.ended' && e.stopReason === 'cancelled'));
    await new Promise((r) => setTimeout(r, 500));
    expect(ofRun()).toHaveLength(1);
  }, 60_000);

  it('hands on the work as it is when a gate is approved, and what commands changed (WF-05, WF-06)', async () => {
    writeWorkflow(
      'revise',
      `
name: Revise
nodes:
  - { id: make, type: command, run: [node, -e, "require('fs').writeFileSync('made.txt', 'by a command')"] }
  - { id: plan, type: agent, agent: fake, prompt: "say The old plan." }
  - { id: ok, type: gate }
  - { id: build, type: agent, agent: fake, profile: auto-edit, prompt: "say Got: {{summary}}" }
  - { id: end, type: gate }
edges:
  - { from: make, to: plan }
  - { from: plan, to: ok }
  - { from: ok, to: build }
  - { from: build, to: end }
`,
    );
    const ws = await host.handlers['workspace.open']({ path: repo });
    const started = await host.workflows.start({ workspaceId: ws.id, workflowId: 'repo:revise.yaml' });
    const planned = node(await until(started.id, 'waiting-gate', 'ok'), 'plan').sessionId!;
    const tree = host.repos.sessions.require(planned).worktreePath!;
    expect(readFileSync(join(tree, 'made.txt'), 'utf8')).toBe('by a command');
    // The user has the plan changed, and changes a file, before approving.
    await host.handlers['sessions.prompt']({ sessionId: planned, content: [{ type: 'text', text: 'say The new plan.' }] });
    await waitFor(() => host.repos.turns.list(planned).filter((t) => t.endedAt).length === 2 && host.repos.sessions.require(planned).state === 'ready');
    writeFileSync(join(tree, 'by-hand.txt'), 'mine');
    host.handlers['workflows.decideGate']({ runId: started.id, nodeId: 'ok', approved: true });
    expect(() => host.handlers['workflows.decideGate']({ runId: started.id, nodeId: 'ok', approved: true })).toThrow(/not waiting/);
    const built = node(await until(started.id, 'waiting-gate', 'end'), 'build').sessionId!;
    const got = host.repos.events.list(built).flatMap((e) => (e.type === 'agent.message' ? [e.text] : [])).join('');
    expect(got).toContain('Got: The new plan.');
    expect(readFileSync(join(host.repos.sessions.require(built).worktreePath!, 'by-hand.txt'), 'utf8')).toBe('mine');
  }, 60_000);

  it('retries a step from where the work was before it (WF-08)', async () => {
    writeWorkflow(
      'retry',
      `name: Retry\nnodes:\n  - { id: a, type: agent, agent: fake, profile: auto-edit, prompt: "edit one.txt first" }\n  - { id: b, type: agent, agent: fake, profile: auto-edit, prompt: "edit two.txt second" }\n  - { id: ok, type: gate }\nedges:\n  - { from: a, to: b }\n  - { from: b, to: ok }\n`,
    );
    const ws = await host.handlers['workspace.open']({ path: repo });
    const started = await host.workflows.start({ workspaceId: ws.id, workflowId: 'repo:retry.yaml' });
    const first = node(await until(started.id, 'waiting-gate', 'ok'), 'b').sessionId!;
    writeFileSync(join(host.repos.sessions.require(first).worktreePath!, 'left.txt'), 'of the failed try');
    host.handlers['workflows.retryFrom']({ runId: started.id, nodeId: 'b' });
    const second = await waitFor(() => {
      const n = node(run(started.id), 'b');
      return n.sessionId && n.sessionId !== first && run(started.id).status === 'waiting-gate' ? n.sessionId : null;
    });
    const tree = host.repos.sessions.require(second).worktreePath!;
    expect(existsSync(join(tree, 'one.txt'))).toBe(true);
    expect(existsSync(join(tree, 'left.txt'))).toBe(false);
  }, 60_000);

  it('a retry of one parallel step keeps what the other made, and one from a gate starts before the steps after it (WF-08)', async () => {
    const step = (id: string) => `  - { id: ${id}, type: agent, agent: fake, profile: auto-edit, prompt: "edit ${id}.txt ${id}" }\n`;
    writeWorkflow('parallel', `name: Parallel\nnodes:\n${step('a')}${step('b')}${step('c')}  - { id: ok, type: gate }\n${step('z')}  - { id: end, type: gate }\nedges:\n  - { from: a, to: b }\n  - { from: a, to: c }\n  - { from: b, to: ok }\n  - { from: c, to: ok }\n  - { from: ok, to: z }\n  - { from: z, to: end }\n`);
    const ws = await host.handlers['workspace.open']({ path: repo });
    const started = await host.workflows.start({ workspaceId: ws.id, workflowId: 'repo:parallel.yaml' });
    const sessionOf = (id: string) => node(run(started.id), id).sessionId;
    const tree = (id: string) => host.repos.sessions.require(sessionOf(id)!).worktreePath!;
    await until(started.id, 'waiting-gate', 'ok');
    // The one that worked first: the other is built on it.
    const [first, second] = host.repos.sessions.require(sessionOf('b')!).createdAt < host.repos.sessions.require(sessionOf('c')!).createdAt ? ['b', 'c'] : ['c', 'b'];
    const was = { first: sessionOf(first!), second: sessionOf(second!) };
    host.handlers['workflows.retryFrom']({ runId: started.id, nodeId: first! });
    await waitFor(() => sessionOf(first!) && sessionOf(first!) !== was.first && run(started.id).status === 'waiting-gate');
    expect(sessionOf(second!)).toBe(was.second);
    host.handlers['workflows.decideGate']({ runId: started.id, nodeId: 'ok', approved: true });
    await until(started.id, 'waiting-gate', 'end');
    expect(['a', 'b', 'c', 'z'].filter((id) => existsSync(join(tree('z'), `${id}.txt`)))).toEqual(['a', 'b', 'c', 'z']);

    const z = sessionOf('z');
    writeFileSync(join(tree('z'), 'left.txt'), 'of the failed try');
    host.handlers['workflows.retryFrom']({ runId: started.id, nodeId: 'ok' });
    await until(started.id, 'waiting-gate', 'ok');
    host.handlers['workflows.decideGate']({ runId: started.id, nodeId: 'ok', approved: true });
    await waitFor(() => sessionOf('z') && sessionOf('z') !== z && run(started.id).status === 'waiting-gate');
    expect(existsSync(join(tree('z'), 'left.txt'))).toBe(false);
    expect(existsSync(join(tree('z'), 'c.txt'))).toBe(true);
  }, 90_000);

  it('ends a command step when ADE closes, and the run comes back paused (WF-07)', async () => {
    const beat = join(root, 'beat').replace(/\\/g, '/');
    writeWorkflow('slow', `name: Slow\nnodes:\n  - { id: watch, type: command, run: [node, -e, "setInterval(() => require('fs').writeFileSync('${beat}', String(Date.now())), 50)"] }\n`);
    const ws = await host.handlers['workspace.open']({ path: repo });
    const started = await host.workflows.start({ workspaceId: ws.id, workflowId: 'repo:slow.yaml' });
    await waitFor(() => existsSync(beat));
    await host.dispose();
    const last = readFileSync(beat, 'utf8');
    await new Promise((r) => setTimeout(r, 400));
    expect(readFileSync(beat, 'utf8')).toBe(last);
    host = makeHost();
    expect(run(started.id).status).toBe('paused');
  }, 60_000);

  it('resuming a run that ADE closed during a step starts that step again (WF-07)', async () => {
    writeWorkflow(
      'restart',
      `name: Restart\nnodes:\n  - { id: work, type: agent, agent: fake, prompt: "say Starting.\\nhang" }\n  - { id: ok, type: gate }\nedges:\n  - { from: work, to: ok }\n`,
    );
    const ws = await host.handlers['workspace.open']({ path: repo });
    const started = await host.workflows.start({ workspaceId: ws.id, workflowId: 'repo:restart.yaml' });
    const first = await waitFor(() => node(run(started.id), 'work').sessionId);
    await waitFor(() => host.repos.sessions.require(first).state === 'working');
    await host.dispose();
    host = makeHost();
    const recovered = run(started.id);
    expect(recovered.status).toBe('paused');
    expect(node(recovered, 'work').status).toBe('pending');
    host.handlers['workflows.resume']({ runId: started.id });
    const second = await waitFor(() => {
      const id = node(run(started.id), 'work').sessionId;
      return id && id !== first ? id : null;
    });
    expect(run(started.id).status).toBe('running');
    expect(node(run(started.id), 'work').status).toBe('running');
    await waitFor(() => host.repos.sessions.require(second).state === 'working');
    await host.handlers['workflows.cancel']({ runId: started.id });
    expect(run(started.id).status).toBe('cancelled');
  }, 60_000);

  it('a waiting gate survives a restart; an unknown or invalid workflow is refused', async () => {
    writeWorkflow(
      'gate',
      `name: Gate\nnodes:\n  - { id: hello, type: agent, agent: fake, prompt: "say Hi." }\n  - { id: ok, type: gate }\nedges:\n  - { from: hello, to: ok }\n`,
    );
    writeWorkflow(
      'bad',
      `name: Bad\nnodes:\n  - { id: a, type: agent, agent: fake, prompt: "x" }\n  - { id: ship, type: land, mode: commit }\nedges:\n  - { from: a, to: ship }\n`,
    );
    const ws = await host.handlers['workspace.open']({ path: repo });
    await expect(
      host.workflows.start({ workspaceId: ws.id, workflowId: 'repo:bad.yaml' }),
    ).rejects.toMatchObject({ code: 'invalid_workflow' });
    await expect(
      host.workflows.start({ workspaceId: ws.id, workflowId: 'repo:../escape.yaml' }),
    ).rejects.toMatchObject({ code: 'not_found' });

    const started = await host.workflows.start({ workspaceId: ws.id, workflowId: 'repo:gate.yaml' });
    await until(started.id, 'waiting-gate', 'ok');
    await host.dispose();
    host = makeHost();
    expect(run(started.id).status).toBe('waiting-gate');
    expect(host.sessions.inbox().some((i) => i.kind === 'gate' && i.runId === started.id)).toBe(true);
    host.handlers['workflows.decideGate']({ runId: started.id, nodeId: 'ok', approved: true });
    await until(started.id, 'succeeded');
    expect(host.workflows.list(ws.id).map((x) => x.id)).toContain(started.id);
  }, 30_000);

  it('saves an edited workflow as YAML and tests one node on sample input (WF-01, WF-11)', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const tpl = await host.workflows.detail(ws.id, 'template:cross-review');
    const def = tpl.definition as { name: string; nodes: { id: string; prompt?: string }[] };
    def.name = 'My review';
    def.nodes[0]!.prompt = 'Build it carefully';
    const saved = await host.workflows.save(ws.id, 'my-review.yaml', def);
    expect(saved).toMatchObject({ id: 'repo:my-review.yaml', name: 'My review', source: 'repository' });
    expect(readFileSync(join(repo, '.ade', 'workflows', 'my-review.yaml'), 'utf8')).toContain(
      'Build it carefully',
    );
    expect((await host.workflows.detail(ws.id, 'repo:my-review.yaml')).summary.name).toBe('My review');
    // An empty workflow (started from scratch) saves; it only cannot run until it has a first step.
    const empty = await host.workflows.save(ws.id, 'x.yaml', { name: 'x', nodes: [] });
    expect(empty.problems.map((p) => p.message)).toEqual(['This workflow has no steps yet. Add a first step from the palette.']);
    await expect(host.workflows.save(ws.id, 'y.yaml', { name: 'y', nodes: [{ id: 'Bad Id', type: 'gate' }] })).rejects.toMatchObject({
      code: 'invalid_workflow',
    });

    const tested = await host.workflows.testNode({
      workspaceId: ws.id,
      node: { id: 'echo', type: 'agent', agent: 'fake', prompt: 'say Got {{checkOutput}}' },
      sample: { checkOutput: 'three failures' },
      workItem: {},
      agentOverrides: {},
    });
    const done = await until(tested.id, 'succeeded');
    const sessionId = node(done, 'echo').sessionId!;
    expect(
      host.repos.events
        .list(sessionId)
        .some((e) => e.type === 'agent.message' && e.text === 'Got three failures'),
    ).toBe(true);
    await expect(
      host.workflows.testNode({
        workspaceId: ws.id,
        node: { id: 'ship', type: 'land', mode: 'commit' },
        sample: {},
        workItem: {},
        agentOverrides: {},
      }),
    ).rejects.toMatchObject({ code: 'not_testable' });
  }, 30_000);

  it('a gate before Land cannot be approved while a parallel agent still works', async () => {
    writeWorkflow(
      'two',
      `name: Two
nodes:
  - { id: a, type: agent, agent: fake, profile: auto-edit, prompt: "edit a.txt a" }
  - { id: b, type: agent, agent: fake, prompt: "hang" }
  - { id: ok, type: gate }
  - { id: ship, type: land, mode: commit }
edges:
  - { from: a, to: ok }
  - { from: ok, to: ship }
`,
    );
    const ws = await host.handlers['workspace.open']({ path: repo });
    const { id } = await host.handlers['workflows.start']({ workspaceId: ws.id, workflowId: 'repo:two.yaml', workItem: { title: 'T' }, agentOverrides: {} });
    await waitFor(() => node(run(id), 'ok').status === 'waiting' && node(run(id), 'b').status === 'running');
    expect(() => host.workflows.decideGate(id, 'ok', true)).toThrow(/b is still working in this run/);
    expect(node(run(id), 'ok').status).toBe('waiting');
    await host.workflows.cancel(id);
  }, 40_000);

  it('event triggers start repository workflows only when allowed, and never from their own sessions (WF-10)', async () => {
    writeWorkflow(
      'on-ready',
      `name: Second opinion
trigger: ready-session
nodes:
  - { id: check, type: agent, agent: fake, profile: read-only, prompt: "say Checked: {{summary}}" }
  - { id: ok, type: gate }
edges:
  - { from: check, to: ok }
`,
    );
    writeWorkflow(
      'on-fail',
      `name: Fix it
trigger: failed-check
nodes:
  - { id: fix, type: agent, agent: fake, prompt: "say Fixing: {{checkOutput}}" }
  - { id: ok, type: gate }
edges:
  - { from: fix, to: ok }
`,
    );
    const ws = await host.handlers['workspace.open']({ path: repo });
    const text = (t: string) => [{ type: 'text' as const, text: t }];
    const start = (prompt: string) =>
      host.handlers['sessions.create']({
        workspaceId: ws.id,
        agentId: 'fake',
        prompt: text(prompt),
        permissionProfile: 'auto-edit',
        bringChanges: false,
      });

    // Off by default: a ready session starts nothing.
    const quiet = await start('say Nothing to see.');
    await waitFor(() => host.repos.sessions.require(quiet.id).state === 'ready');
    await new Promise((r) => setTimeout(r, 200));
    expect(host.workflows.list(ws.id)).toHaveLength(0);
    // A value stored before settings were checked is not a yes: Settings shows the box unticked.
    host.repos.settings.set('workflows.autoTriggers', 'yes');
    expect(await host.workflows.fire('ready-session', ws.id, { sessionId: null, title: 'Old setting' })).toEqual([]);

    host.repos.settings.set('workflows.autoTriggers', true);
    const session = await start('edit notes.txt hello\nsay Wrote the notes.');
    const triggered = await waitFor(() =>
      host.workflows.list(ws.id).find((r) => r.workflowName === 'Second opinion'),
    );
    const r = await until(triggered.id, 'waiting-gate', 'ok');
    const checker = host.repos.sessions.require(node(r, 'check').sessionId!);
    // The run continues from the session's work, and its own session finishing triggered nothing more.
    expect(readFileSync(join(checker.worktreePath!, 'notes.txt'), 'utf8')).toBe('hello');
    expect(
      host.repos.events
        .list(checker.id)
        .some((e) => e.type === 'agent.message' && e.text === 'Checked: Wrote the notes.'),
    ).toBe(true);
    expect(host.workflows.list(ws.id).filter((x) => x.workflowName === 'Second opinion')).toHaveLength(1);
    expect(
      host.repos.audit.list(ws.id).some((a) => a.action === 'workflow.triggered' && a.actor === 'workflow'),
    ).toBe(true);

    // A turn that was cancelled finished nothing.
    const stopped = await start('hang');
    await waitFor(() => host.repos.sessions.require(stopped.id).state === 'working');
    await host.handlers['sessions.cancel']({ sessionId: stopped.id });
    await waitFor(() => host.repos.sessions.require(stopped.id).state === 'ready');
    await new Promise((r) => setTimeout(r, 300));
    expect(host.workflows.list(ws.id).filter((x) => x.workflowName === 'Second opinion')).toHaveLength(1);

    // A failed run starts the failed-check workflow with the output as {{checkOutput}}.
    host.handlers['runs.record']({
      runConfigId: null,
      sessionId: session.id,
      worktreePath: session.worktreePath!,
      command: ['pnpm', 'test'],
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
      exitCode: 1,
      output: 'boom',
    });
    const fix = await waitFor(() => host.workflows.list(ws.id).find((x) => x.workflowName === 'Fix it'));
    const fr = await until(fix.id, 'waiting-gate', 'ok');
    const fixer = node(fr, 'fix').sessionId!;
    expect(
      host.repos.events
        .list(fixer)
        .some((e) => e.type === 'agent.message' && e.text === 'Fixing: $ pnpm test'),
    ).toBe(true);
  }, 60_000);

  const userCommit = async () => {
    writeFileSync(join(repo, 'README.md'), 'The user went on\n');
    await git(['commit', '-qam', 'user'], { cwd: repo, env: ID });
    return (await git(['rev-parse', 'HEAD'], { cwd: repo })).trim();
  };

  it('lands only its own files on the commit the user moved it onto (RV-11)', async () => {
    writeWorkflow('moved', `
name: Moved
nodes:
  - { id: build, type: agent, agent: codex, profile: auto-edit, prompt: "edit feature.txt built" }
  - { id: review, type: gate, question: "ok?" }
  - { id: land, type: land, mode: commit }
edges:
  - { from: build, to: review }
  - { from: review, to: land, when: pass }
`);
    const ws = await host.handlers['workspace.open']({ path: repo });
    const r = await host.workflows.start({ workspaceId: ws.id, workflowId: 'repo:moved.yaml', workItem: { title: 'Run' }, agentOverrides: ALL_FAKE });
    const sessionId = node(await until(r.id, 'waiting-gate'), 'build').sessionId!;
    const head = await userCommit();
    await host.handlers['sessions.rebase']({ sessionId, askAgent: false });
    host.handlers['workflows.decideGate']({ runId: r.id, nodeId: 'review', approved: true });
    await until(r.id, 'succeeded');
    const branch = host.repos.sessions.require(sessionId).branch!;
    expect((await git(['rev-parse', `${branch}^`], { cwd: repo })).trim()).toBe(head);
    expect((await git(['show', '--name-only', '--format=', branch], { cwd: repo })).trim()).toBe('feature.txt');
  }, 40_000);

  it('a step that waited for a slot when ADE closed runs once, on Resume (WF-07)', async () => {
    writeWorkflow('one', 'name: One\nnodes:\n  - { id: build, type: agent, agent: codex, profile: auto-edit, prompt: "edit feature.txt built" }\n');
    host.repos.settings.set('concurrencyCap', 1);
    const ws = await host.handlers['workspace.open']({ path: repo });
    await host.sessions.create({ workspaceId: ws.id, agentId: 'fake', prompt: [{ type: 'text', text: 'hang' }], permissionProfile: 'ask', title: 'Other' });
    const r = await host.workflows.start({ workspaceId: ws.id, workflowId: 'repo:one.yaml', workItem: {}, agentOverrides: ALL_FAKE });
    const waiting = await waitFor(() => node(run(r.id), 'build').sessionId);
    expect(host.repos.sessions.require(waiting).state).toBe('queued');
    await host.dispose();
    host = makeHost();
    expect(run(r.id).status).toBe('paused');
    expect(host.repos.sessions.require(waiting).state).toBe('discarded');
    host.handlers['workflows.resume']({ runId: r.id });
    await until(r.id, 'succeeded');
    expect(host.repos.turns.list(waiting)).toHaveLength(0);
  }, 40_000);

  it('removes the folder its first commands ran in when the run ends', async () => {
    writeWorkflow('cmd', 'name: Cmd\nnodes:\n  - { id: t, type: command, run: [node, -e, "0"] }\n');
    const ws = await host.handlers['workspace.open']({ path: repo });
    const r = await host.workflows.start({ workspaceId: ws.id, workflowId: 'repo:cmd.yaml', workItem: {}, agentOverrides: ALL_FAKE });
    await until(r.id, 'succeeded');
    await host.dispose();
    expect(await git(['worktree', 'list'], { cwd: repo })).not.toContain('workflow-runs');
    host = makeHost();
  }, 40_000);
});
