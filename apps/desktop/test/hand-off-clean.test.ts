import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentAuthRequiredError, type AgentSession, type StartOptions } from '@ade/acp-client';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { contextFold, projectSession } from '@ade/session-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

type Startable = { start(o: StartOptions): Promise<AgentSession> };
const text = (t: string) => [{ type: 'text' as const, text: t }];

let root: string;
let repo: string;
let host: Host;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-clean-'));
  repo = join(root, 'repo');
  mkdirSync(join(repo, '.ade/skills/demo'), { recursive: true });
  writeFileSync(join(repo, '.ade/skills/demo/SKILL.md'), '---\nname: demo\ndescription: d\n---\nhi\n');
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo });
  host = createHost({ userData: join(root, 'ud'), homeDir: join(root, 'home'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY, fakeStandIns: ['codex', 'gemini', 'claude-code'] });
});
afterEach(async () => {
  await host.dispose();
  removeTemp(root);
});

async function until(check: () => unknown): Promise<void> {
  for (const end = Date.now() + 30_000; Date.now() < end; await new Promise((r) => setTimeout(r, 25))) if (check()) return;
  throw new Error('timed out waiting');
}
const state = (id: string) => host.repos.sessions.require(id).state;
const runtime = (id: 'codex' | 'gemini' | 'claude-code') => (host.sessions as unknown as { runtimes: Map<string, Startable> }).runtimes.get(id)!;

describe('a session handed to another CLI', () => {
  it('shows nothing of the agent before it, and brings its skills', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const s = await host.sessions.create({ workspaceId: ws.id, agentId: 'claude-code', prompt: text('say one'), permissionProfile: 'ask', bringChanges: false, skills: ['demo'] });
    await until(() => state(s.id) === 'ready');
    const view = () => projectSession(host.repos.events.list(s.id));
    expect(view().options.length).toBeGreaterThan(0);
    const gemini = runtime('gemini');
    const start = gemini.start.bind(gemini);
    gemini.start = async (o) => Object.assign(await start(o), { options: [], models: [], modes: [], currentModeId: null });
    await host.sessions.handOff(s.id, 'gemini');
    expect(view()).toMatchObject({ options: [], modes: [], modeId: null });
    expect(contextFold(host.repos.events.list(s.id).filter((e) => e.type !== 'turn.ended' && e.type !== 'context.measured'))).toMatchObject({ used: null });
    expect(existsSync(join(host.repos.sessions.require(s.id).worktreePath!, '.agents/skills/demo/SKILL.md'))).toBe(true);
  });

  it('starts again with its own model after neither agent could start', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const [claude, codex] = [runtime('claude-code'), runtime('codex')];
    const codexStart = codex.start.bind(codex);
    claude.start = codex.start = async () => {
      throw new Error('not installed');
    };
    const s = await host.sessions.create({ workspaceId: ws.id, agentId: 'claude-code', prompt: text('say one'), permissionProfile: 'ask', bringChanges: false, modelId: 'claude-only' });
    await until(() => state(s.id) === 'interrupted');
    await host.sessions.handOff(s.id, 'codex');
    codex.start = codexStart;
    host.sessions.retryStart(s.id);
    await until(() => state(s.id) === 'ready');
  });
});

describe('ST-01 an agent nobody is signed in to', () => {
  it('needs a sign-in until it starts, or the user checks again', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const health = async (refresh: boolean) => (await host.handlers['agents.status']({ refresh })).find((a) => a.id === 'codex')!.health;
    expect(await health(false)).toBe('ready');
    const codex = runtime('codex');
    const start = codex.start.bind(codex);
    codex.start = async () => {
      throw new AgentAuthRequiredError('Authentication required');
    };
    const s = await host.sessions.create({ workspaceId: ws.id, agentId: 'codex', prompt: text('say one'), permissionProfile: 'ask', bringChanges: false });
    await until(() => state(s.id) === 'interrupted');
    expect(await health(false)).toBe('needs-sign-in');
    codex.start = start;
    host.sessions.retryStart(s.id);
    await until(() => state(s.id) === 'ready');
    expect(await health(false)).toBe('ready');
  });
});
