import { mkdirSync, mkdtempSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { DEFAULT_SETTINGS } from '@ade/reasoning';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import type { AgentRuntime } from '@ade/acp-client';
import { promptText, ReasoningService, reasonedContent, reasoningContext } from '../src/host/reasoning-service.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-reason-'));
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

const text = (t: string) => [{ type: 'text' as const, text: t }];
const ended = (id: string, turns: number) => waitFor(() => host.repos.sessions.require(id).state === 'ready' && host.repos.turns.list(id).filter((t) => t.endedAt).length >= turns);
const start = async () => {
  const ws = await host.handlers['workspace.open']({ path: repo });
  const session = await host.sessions.create({ workspaceId: ws.id, agentId: 'fake', prompt: text('say hi'), permissionProfile: 'ask' });
  await ended(session.id, 1);
  return session;
};
const events = (id: string) => host.repos.events.list(id);
const finished = (id: string) => waitFor(() => events(id).find((e) => e.type === 'reasoning.finished'));
const sent = (id: string) => events(id).flatMap((e) => (e.type === 'user.message' ? [promptText(e.content)] : []));

describe('GN-01 prompt content helpers', () => {
  it('reasons over the words and attached files, and keeps attachments in the turn', () => {
    const content = [
      { type: 'text' as const, text: 'Fix it' },
      { type: 'resource' as const, uri: 'file:///a.ts', name: 'a.ts', text: 'const a = 1;', mimeType: null },
    ];
    expect(promptText(content)).toBe('Fix it');
    expect(reasoningContext(content)).toBe('Fix it\n\nAttached file a.ts:\nconst a = 1;');
    expect(reasonedContent(content, 'new')).toEqual([{ type: 'text', text: 'new' }, content[1]]);
  });
});

describe('GN-01 reasoning methods', () => {
  it('IO sends the prompt exactly as written', async () => {
    const s = await start();
    expect(await host.handlers['sessions.promptReasoned']({ sessionId: s.id, content: text('say plain'), settings: DEFAULT_SETTINGS })).toEqual({ reasoning: false });
    await ended(s.id, 2);
    expect(sent(s.id).at(-1)).toBe('say plain');
    expect(events(s.id).some((e) => e.type === 'reasoning.started')).toBe(false);
  });

  it('CoT adds the step-by-step instruction without extra calls', async () => {
    const s = await start();
    expect(await host.handlers['sessions.promptReasoned']({ sessionId: s.id, content: text('say cot'), settings: { ...DEFAULT_SETTINGS, method: 'cot' } })).toEqual({ reasoning: false });
    await ended(s.id, 2);
    expect(sent(s.id).at(-1)).toMatch(/^say cot\n\nBefore you change anything, think step by step/);
  });

  it('CoT-SC reasons read-only in a throwaway worktree, records each step, then sends the chosen approach', async () => {
    const s = await start();
    const settings = { ...DEFAULT_SETTINGS, method: 'cot-sc' as const, samples: 2 };
    expect(await host.handlers['sessions.promptReasoned']({ sessionId: s.id, content: text('say FINAL APPROACH: patch the parser'), settings })).toEqual({ reasoning: true });
    const done = await finished(s.id);
    expect(done).toMatchObject({ outcome: 'sent', approach: 'patch the parser', calls: 2 });
    await ended(s.id, 2);
    const last = sent(s.id).at(-1)!;
    expect(last.startsWith('say FINAL APPROACH: patch the parser')).toBe(true);
    expect(last).toContain('CoT Self-Consistency');
    const steps = events(s.id).filter((e) => e.type === 'reasoning.step');
    expect(steps.filter((e) => e.status === 'done').map((e) => e.phase)).toEqual(['sample', 'sample', 'select']);
    // The temporary worktree is gone and the session's own worktree is untouched by reasoning.
    const tmp = join(root, 'userData', 'reasoning-tmp');
    expect(existsSync(tmp) ? readdirSync(tmp) : []).toEqual([]);
    expect((await git(['worktree', 'list'], { cwd: repo })).split('\n').filter(Boolean)).toHaveLength(2);
  });

  it('parallel reasoning calls each work in their own worktree, all removed afterwards', async () => {
    const s = await start();
    const tmpRoot = join(root, 'lanes');
    const active = new Set<string>();
    const seen: string[] = [];
    let overlap = false;
    const ask = async (_rt: AgentRuntime, opts: { cwd: string }) => {
      if (active.has(opts.cwd)) overlap = true;
      active.add(opts.cwd);
      seen.push(opts.cwd);
      // Each call writes a file; no other call may see it.
      writeFileSync(join(opts.cwd, 'scratch.txt'), opts.cwd);
      await new Promise((r) => setTimeout(r, 150));
      active.delete(opts.cwd);
      return 'FINAL APPROACH: patch the parser';
    };
    const service = new ReasoningService(host.repos, host.sessions, new Map([['fake', {} as AgentRuntime]]), tmpRoot, () => null, () => ({}), ask as never);
    await service.prompt(s.id, text('say go'), { ...DEFAULT_SETTINGS, method: 'cot-sc', samples: 5 });
    expect(await finished(s.id)).toMatchObject({ outcome: 'sent', calls: 5 });
    expect(overlap).toBe(false);
    // Three at a time, so three worktrees; the fourth and fifth calls reuse a reset one.
    expect(new Set(seen).size).toBe(3);
    await ended(s.id, 2);
    await waitFor(() => !existsSync(tmpRoot) || readdirSync(tmpRoot).length === 0);
    expect((await git(['worktree', 'list'], { cwd: repo })).split('\n').filter(Boolean)).toHaveLength(2);
  });

  it('cancelling stops the reasoning agents and sends nothing', async () => {
    const s = await start();
    await host.handlers['sessions.promptReasoned']({ sessionId: s.id, content: text('hang'), settings: { ...DEFAULT_SETTINGS, method: 'got' } });
    await waitFor(() => events(s.id).some((e) => e.type === 'reasoning.step' && e.status === 'running'));
    await expect(host.handlers['sessions.promptReasoned']({ sessionId: s.id, content: text('again'), settings: { ...DEFAULT_SETTINGS, method: 'got' } })).rejects.toMatchObject({ code: 'busy' });
    await host.handlers['sessions.cancel']({ sessionId: s.id });
    expect(await finished(s.id)).toMatchObject({ outcome: 'cancelled' });
    expect(events(s.id).some((e) => e.type === 'notice' && e.text === 'Reasoning was cancelled. Nothing was sent.')).toBe(true);
    expect(sent(s.id)).toEqual(['say hi']);
  });

  it('a cancel that arrives as the last call finishes still sends nothing', async () => {
    const s = await start();
    const ask = async () => 'FINAL APPROACH: patch the parser';
    const service = new ReasoningService(host.repos, host.sessions, new Map([['fake', {} as AgentRuntime]]), join(root, 'lanes'), () => null, () => ({}), ask as never);
    // The user presses Cancel as the method reports its last step: the result is in, the worktrees are still there.
    const record = host.sessions.record.bind(host.sessions);
    host.sessions.record = ((id: string, e: Parameters<typeof record>[1]) => {
      const out = record(id, e);
      if (e.type === 'reasoning.step' && e.phase === 'select' && e.status === 'done') service.cancel(s.id);
      return out;
    }) as typeof host.sessions.record;
    await service.prompt(s.id, text('say go'), { ...DEFAULT_SETTINGS, method: 'cot-sc', samples: 2 });
    expect(await finished(s.id)).toMatchObject({ outcome: 'cancelled' });
    await waitFor(() => !service.isReasoning(s.id));
    await new Promise((r) => setTimeout(r, 300));
    expect(sent(s.id)).toEqual(['say hi']);
    expect(events(s.id).filter((e) => e.type === 'reasoning.finished')).toHaveLength(1);
  });
});

describe('GN-01 background agent limit', () => {
  const running = (id: string) => {
    const open = new Set<string>();
    for (const e of events(id)) {
      if (e.type !== 'reasoning.step') continue;
      if (e.status === 'running') open.add(e.stepId);
      else open.delete(e.stepId);
    }
    return open.size;
  };

  it('saves the limit through settings.set, checks it, and reads what does not fit as the default', async () => {
    expect((await host.handlers['settings.get']({ key: 'reasoning.maxConcurrentAgents' })).value).toBeNull();
    const service = new ReasoningService(host.repos, host.sessions, new Map(), join(root, 'lanes'), () => null, () => ({}));
    expect(service.maxAgents()).toBe(3);
    await host.handlers['settings.set']({ key: 'reasoning.maxConcurrentAgents', value: 12 });
    expect((await host.handlers['settings.get']({ key: 'reasoning.maxConcurrentAgents' })).value).toBe(12);
    expect(service.maxAgents()).toBe(12);
    for (const bad of [0, 21, 2.5, '4']) await expect(async () => host.handlers['settings.set']({ key: 'reasoning.maxConcurrentAgents', value: bad })).rejects.toThrow();
    expect(service.maxAgents()).toBe(12);
    host.repos.settings.set('reasoning.maxConcurrentAgents', 99);
    expect(service.maxAgents()).toBe(3);
    // The session cap now goes to 20; values stored under the old maximum still fit.
    await host.handlers['settings.set']({ key: 'concurrencyCap', value: 20 });
    expect(host.sessions.concurrencyCap()).toBe(20);
    await expect(async () => host.handlers['settings.set']({ key: 'concurrencyCap', value: 21 })).rejects.toThrow();
    // A cap stored before values were checked is not used: the default is, which is what Settings shows.
    for (const old of [2.5, 25, '5', 'abc']) {
      host.repos.settings.set('concurrencyCap', old);
      expect(host.sessions.concurrencyCap()).toBe(3);
    }
  });

  it('two reasoning runs at once share one limit, and it does not use the session cap', async () => {
    const a = await start();
    const b = await start();
    await host.handlers['settings.set']({ key: 'reasoning.maxConcurrentAgents', value: 2 });
    let active = 0;
    let peak = 0;
    const ask = async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 60));
      active--;
      return 'FINAL APPROACH: patch the parser';
    };
    const service = new ReasoningService(host.repos, host.sessions, new Map([['fake', {} as AgentRuntime]]), join(root, 'lanes'), () => null, () => ({}), ask as never);
    await service.prompt(a.id, text('say go'), { ...DEFAULT_SETTINGS, method: 'cot-sc', samples: 4 });
    await service.prompt(b.id, text('say go'), { ...DEFAULT_SETTINGS, method: 'cot-sc', samples: 4 });
    expect(await finished(a.id)).toMatchObject({ outcome: 'sent', calls: 4 });
    expect(await finished(b.id)).toMatchObject({ outcome: 'sent', calls: 4 });
    expect(peak).toBe(2);
    expect(service.limiter.running).toBe(0);
    // Helpers are not sessions: no session was queued for them.
    expect(host.repos.sessions.inStates(['queued'])).toHaveLength(0);
    await ended(a.id, 2);
    await ended(b.id, 2);
  });

  it('a raised limit starts waiting steps at once; a lowered one stops nothing that runs', async () => {
    const s = await start();
    await host.handlers['settings.set']({ key: 'reasoning.maxConcurrentAgents', value: 1 });
    await host.handlers['sessions.promptReasoned']({ sessionId: s.id, content: text('hang'), settings: { ...DEFAULT_SETTINGS, method: 'got', branches: 3 } });
    await waitFor(() => running(s.id) === 1);
    await new Promise((r) => setTimeout(r, 300));
    expect(running(s.id)).toBe(1);
    await host.handlers['settings.set']({ key: 'reasoning.maxConcurrentAgents', value: 3 });
    await waitFor(() => running(s.id) === 3);
    await host.handlers['settings.set']({ key: 'reasoning.maxConcurrentAgents', value: 1 });
    await new Promise((r) => setTimeout(r, 300));
    expect(running(s.id)).toBe(3);
    await host.handlers['sessions.cancel']({ sessionId: s.id });
    expect(await finished(s.id)).toMatchObject({ outcome: 'cancelled' });
  });
});

describe('GN-01 outcomes and recovery', () => {
  it('records one failed outcome, not "sent" as well, when sending the reasoned prompt throws', async () => {
    const s = await start();
    const sessions = Object.create(host.sessions) as typeof host.sessions;
    sessions.prompt = () => Promise.reject(new Error('the queue is closed'));
    const ask = async () => 'FINAL APPROACH: patch the parser';
    const service = new ReasoningService(host.repos, sessions, new Map([['fake', {} as AgentRuntime]]), join(root, 'lanes'), () => null, () => ({}), ask as never);
    await service.prompt(s.id, text('say go'), { ...DEFAULT_SETTINGS, method: 'cot-sc', samples: 2 });
    await waitFor(() => !service.isReasoning(s.id));
    const outcomes = events(s.id).flatMap((e) => (e.type === 'reasoning.finished' ? [e.outcome] : []));
    expect(outcomes).toEqual(['failed']);
    expect(events(s.id).some((e) => e.type === 'notice' && e.level === 'error' && e.text.includes('the queue is closed'))).toBe(true);
    expect(sent(s.id)).toEqual(['say hi']);
  });

  it('a cancel that comes after the method chose, while its worktrees are removed, still sends nothing', async () => {
    const s = await start();
    const sessions = Object.create(host.sessions) as typeof host.sessions;
    const ask = async () => 'FINAL APPROACH: patch the parser';
    let service: ReasoningService | null = null;
    // The user presses Cancel reasoning the moment the choice is recorded: the card still offers it then.
    sessions.record = (id, event, turnId) => {
      const stored = host.sessions.record(id, event, turnId);
      if (event.type === 'reasoning.step' && event.phase === 'select') expect(service!.cancel(id)).toBe(true);
      return stored;
    };
    service = new ReasoningService(host.repos, sessions, new Map([['fake', {} as AgentRuntime]]), join(root, 'lanes'), () => null, () => ({}), ask as never);
    await service.prompt(s.id, text('say go'), { ...DEFAULT_SETTINGS, method: 'cot-sc', samples: 2 });
    await waitFor(() => !service.isReasoning(s.id));
    expect(events(s.id).flatMap((e) => (e.type === 'reasoning.finished' ? [e.outcome] : []))).toEqual(['cancelled']);
    expect(events(s.id).some((e) => e.type === 'notice' && e.text === 'Reasoning was cancelled. Nothing was sent.')).toBe(true);
    await new Promise((r) => setTimeout(r, 200));
    expect(sent(s.id)).toEqual(['say hi']);
  });

  it('recover closes a run ADE quit during and removes the worktrees it left registered in the repository', async () => {
    const s = await start();
    const before = (await git(['worktree', 'list'], { cwd: repo })).split('\n').filter(Boolean).length;
    const tmpRoot = join(root, 'left-lanes');
    mkdirSync(tmpRoot);
    // What a reasoning run leaves when ADE quits mid-call: a detached worktree in its temporary folder, and no outcome.
    await git(['worktree', 'add', '--detach', join(tmpRoot, 'lane-1'), 'HEAD'], { cwd: repo });
    host.sessions.record(s.id, { type: 'reasoning.started', runId: 'left-run', method: 'got', plannedCalls: 3 });
    expect((await git(['worktree', 'list'], { cwd: repo })).split('\n').filter(Boolean)).toHaveLength(before + 1);
    const service = new ReasoningService(host.repos, host.sessions, new Map(), tmpRoot, () => null, () => ({}));
    await service.recover();
    expect(events(s.id).filter((e) => e.type === 'reasoning.finished')).toEqual([expect.objectContaining({ runId: 'left-run', outcome: 'cancelled' })]);
    expect(readdirSync(tmpRoot)).toEqual([]);
    expect((await git(['worktree', 'list'], { cwd: repo })).split('\n').filter(Boolean)).toHaveLength(before);
  });
});

describe('GN-02 composer state and the shared prompt board', () => {
  it('keeps mode and method per session; anything invalid reads as nothing', async () => {
    const s = await start();
    expect(await host.handlers['composer.get']({ sessionId: s.id })).toBeNull();
    const state = { mode: 'board' as const, reasoning: { ...DEFAULT_SETTINGS, method: 'foa' as const, agents: 4 } };
    await host.handlers['composer.save']({ sessionId: s.id, state });
    expect(await host.handlers['composer.get']({ sessionId: s.id })).toEqual(state);
    host.repos.settings.set(`composer.${s.id}`, { mode: 'nope' });
    expect(await host.handlers['composer.get']({ sessionId: s.id })).toBeNull();
  });

  it('keeps one board per workspace, seeded from a session board saved before boards were shared', async () => {
    const s = await start();
    const box = { id: 'b1', title: 'Goal', text: 'Fix the parser', x: 16, y: 16, w: 280, h: 168, selected: true };
    expect(await host.handlers['promptBoard.get']({ workspaceId: s.workspaceId })).toEqual([]);
    // An older per-session composer state that still carries boxes.
    host.repos.settings.set(`composer.${s.id}`, { mode: 'board', reasoning: DEFAULT_SETTINGS, boxes: [box] });
    expect(await host.handlers['promptBoard.get']({ workspaceId: s.workspaceId })).toEqual([box]);
    const moved = { ...box, x: 64, selected: false };
    await host.handlers['promptBoard.save']({ workspaceId: s.workspaceId, boxes: [moved] });
    expect(await host.handlers['promptBoard.get']({ workspaceId: s.workspaceId })).toEqual([moved]);
    await expect((async () => host.handlers['promptBoard.get']({ workspaceId: '00000000-0000-4000-8000-000000000000' }))()).rejects.toThrow('Unknown workspace');
  });
});

describe('GN-01 starting a session with a reasoning method', () => {
  it('reasons about the first prompt once the worktree is ready, then sends it; the composer keeps the method', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const settings = { ...DEFAULT_SETTINGS, method: 'cot-sc' as const, samples: 2 };
    const s = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text('say FINAL APPROACH: start reasoned'), permissionProfile: 'ask', bringChanges: false, reasoning: settings });
    expect(await finished(s.id)).toMatchObject({ outcome: 'sent', approach: 'start reasoned', calls: 2 });
    await ended(s.id, 1);
    const first = sent(s.id)[0]!;
    expect(first.startsWith('say FINAL APPROACH: start reasoned')).toBe(true);
    expect(first).toContain('CoT Self-Consistency');
    expect(sent(s.id)).toHaveLength(1);
    expect(await host.handlers['composer.get']({ sessionId: s.id })).toEqual({ mode: 'chat', reasoning: settings });
  });

  it('CoT at the start adds the instruction; IO starts as before', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const cot = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text('say cot start'), permissionProfile: 'ask', bringChanges: false, reasoning: { ...DEFAULT_SETTINGS, method: 'cot' } });
    await ended(cot.id, 1);
    expect(sent(cot.id)[0]).toMatch(/^say cot start\n\nBefore you change anything/);
    const io = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text('say io start'), permissionProfile: 'ask', bringChanges: false });
    await ended(io.id, 1);
    expect(sent(io.id)).toEqual(['say io start']);
  });
});
