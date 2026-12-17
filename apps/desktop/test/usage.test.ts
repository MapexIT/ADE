import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionEvent, SessionEventOf, UsageView } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;

const ID = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };

const makeHost = () =>
  createHost({
    userData: join(root, 'userData'),
    node: { command: process.execPath, args: [] },
    nodeEnv: {},
    fakeAgentEntry: FAKE_AGENT_ENTRY,
  });

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-usage-'));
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
      setTimeout(tick, 20);
    };
    tick();
  });
}

const text = (t: string) => [{ type: 'text' as const, text: t }];
const ofType = <T extends SessionEvent['type']>(id: string, type: T) => host.repos.events.list(id).filter((e): e is SessionEventOf<T> => e.type === type);
const state = (id: string) => host.repos.sessions.get(id)?.state;
const endedTurns = (id: string) => ofType(id, 'turn.ended').length;

async function start(prompt: string) {
  const ws = await host.handlers['workspace.open']({ path: repo });
  return host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text(prompt), permissionProfile: 'auto-edit', bringChanges: false });
}

async function turn(id: string, prompt: string) {
  const before = endedTurns(id);
  await host.handlers['sessions.prompt']({ sessionId: id, content: text(prompt) });
  await waitFor(() => endedTurns(id) > before && state(id) === 'ready');
}

const fake = (v: UsageView) => v.agents.find((a) => a.agentId === 'fake');

describe('ST-08 usage per CLI with the fake agent', () => {
  it('counts reported tokens and cost per turn, records limit windows and pushes the view live', async () => {
    const pushes: UsageView[] = [];
    host.bus.on('usage.changed', (v) => pushes.push(v));
    const s = await start('tokens 1000 200 300\ncost 0.10\nratelimit allowed five_hour 0.2 120\nsay First.');
    await waitFor(() => endedTurns(s.id) === 1 && state(s.id) === 'ready');
    // The prompt response's usage is stored with the turn end.
    expect(ofType(s.id, 'turn.ended')[0]!.tokens).toEqual({ input: 1000, output: 200, cachedRead: 300, cachedWrite: null, thought: null, total: 1500 });
    await turn(s.id, 'tokens 500 50\ncost 0.25\nratelimit allowed_warning five_hour 0.85 120\nsay Second.');
    // A turn without counts: the totals become "at least".
    await turn(s.id, 'say Third.');

    // The limit window is recorded once per change (the second report moved by more than 5%).
    const windows = ofType(s.id, 'usage.window');
    expect(windows.map((w) => w.limit.status)).toEqual(['allowed', 'warning']);

    const view = await host.handlers['usage.get']({});
    const u = fake(view)!;
    expect(u.today).toMatchObject({ turns: 3, sessions: 1, input: 1500, output: 250, cached: 300, partialTokens: true });
    expect(Number(u.today.cost!.toFixed(2))).toBe(0.25);
    expect(u.window).toMatchObject({ window: 'five_hour', status: 'warning', utilization: 0.85 });
    expect(u.window!.totals).toMatchObject({ turns: 3 });
    expect(u.live.map((l) => l.sessionId)).toEqual([s.id]);
    expect(u.live[0]!.contextSize).toBe(200000);
    expect(u.history.at(-1)).toMatchObject({ turns: 3, tokens: 2050 });

    // Pushed while it worked, never faster than twice a second.
    await waitFor(() => pushes.some((p) => fake(p)?.today.turns === 3));
    const times = pushes.map((p) => Date.parse(p.at));
    for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(450);
  });

  it('shows a usage limit a turn stopped on, and rebuilds the same totals after a restart', async () => {
    const s = await start('tokens 100 10\ncost 0.05\nsay Before.');
    await waitFor(() => endedTurns(s.id) === 1 && state(s.id) === 'ready');
    await host.handlers['sessions.prompt']({ sessionId: s.id, content: text('fail Usage limit reached. Try again in 2 hours.') });
    await waitFor(() => ofType(s.id, 'quota.reached').length === 1);
    await waitFor(() => state(s.id) === 'ready');
    const before = fake(await host.handlers['usage.get']({}))!;
    expect(before.limit).toMatchObject({ kind: 'usage' });
    expect(before.limit!.resetAt).not.toBeNull();
    expect(before.lastLimitToday).toMatchObject({ kind: 'usage' });
    expect(before.today).toMatchObject({ turns: 2, input: 100, output: 10, partialTokens: true });

    await host.dispose();
    host = makeHost();
    const after = fake(await host.handlers['usage.get']({}));
    expect(after?.today).toEqual(before.today);
    expect(after?.history).toEqual(before.history);
    expect(after?.lastLimitToday).toEqual(before.lastLimitToday);
    // Nothing runs after a restart.
    expect(after?.live).toEqual([]);
  });

  it('counts a session handed to another agent for each agent what it did itself (SR-07)', async () => {
    const s = await start('tokens 100 10\nsay Before.');
    await waitFor(() => endedTurns(s.id) === 1 && state(s.id) === 'ready');
    // As a hand-off from Codex after the first turn leaves it.
    host.repos.audit.append({ workspaceId: s.workspaceId, sessionId: s.id, actor: 'user', action: 'session.handed_off', detail: { from: 'codex', to: 'fake' } });
    await turn(s.id, 'tokens 50 5\nsay After.');
    await host.dispose();
    host = makeHost();
    const view = await host.handlers['usage.get']({});
    expect(fake(view)!.today).toMatchObject({ turns: 1, input: 50 });
    expect(view.agents.find((a) => a.agentId === 'codex')!.today).toMatchObject({ turns: 1, input: 100 });
  });
});
