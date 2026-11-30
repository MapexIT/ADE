import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { projectSession, subagentDigest, subagentOrder } from '@ade/session-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-sub-'));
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

describe('SA-01 sub-agents through the fake agent', () => {
  it('stores sub-agent events that derive the tree, the activity and the summaries', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const session = await host.sessions.create({ workspaceId: ws.id, agentId: 'fake', prompt: [{ type: 'text', text: 'scenario subagents' }], permissionProfile: 'ask' });
    await waitFor(() => host.repos.sessions.require(session.id).state === 'ready' && host.repos.turns.list(session.id).some((t) => t.endedAt));
    const events = host.repos.events.list(session.id);
    const view = projectSession(events);
    expect(view.subagents.reported).toBe(true);
    const tree = subagentOrder(view.subagents);
    expect(tree.map((a) => [a.description, a.depth, a.status])).toEqual([
      ['Map the auth module', 0, 'finished'],
      ['Check token refresh', 1, 'finished'],
      ['Run the auth tests', 0, 'failed'],
    ]);
    const [explore, nested, tests] = tree;
    expect(explore).toMatchObject({ agentType: 'Explore', prompt: expect.stringContaining('Find every file that handles sign-in') });
    expect(explore!.result).toContain('notes/auth.md');
    expect(subagentDigest(explore!)).toMatchObject({ filesChanged: ['notes/auth.md'], filesRead: ['src/auth/login.ts'], subagents: 1 });
    expect(nested!.result).toBe('Token refresh lives in src/auth/refresh.ts.');
    expect(subagentDigest(tests!)).toMatchObject({ commands: ['pnpm test auth'], errors: ['pnpm test auth', 'Sub-agent failed: The test runner could not start: no test script.'] });
    // The sub-agents' words stay out of the main timeline and out of "the agent's reply".
    const main = view.items.flatMap((i) => (i.kind === 'agent-message' ? [i.text] : []));
    expect(main).toEqual(['I will split this into sub-agents.', 'All sub-agents reported back.']);
    expect(events.some((e) => e.type === 'agent.message' && e.parentToolCallId === explore!.id && e.text === 'Found the login handler.')).toBe(true);
  });
});
