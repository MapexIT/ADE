import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionEvent } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { projectSession, stepsFrom } from '@ade/session-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

/** WA-14: what the fake agent's run stores is enough to rebuild its steps, with start times and live usage. */

let root: string;
let repo: string;
let host: Host;

const ID = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-steps-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ID });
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

describe('live steps with the fake agent (WA-14)', () => {
  it('stores start times, publishes usage with the cost, and the stored log gives the steps', async () => {
    const usage: unknown[] = [];
    host.bus.on('context.usage', (u) => usage.push(u));
    // Answer every approval as it comes (the `ask` step, and any command the profile asks about).
    host.bus.on('session.event', (e) => {
      if (e.type !== 'permission.requested') return;
      const allow = e.options.find((o) => o.kind === 'allow_once') ?? e.options[0]!;
      setTimeout(() => void Promise.resolve().then(() => host.handlers['sessions.answerPermission']({ sessionId: e.sessionId, requestId: e.requestId, optionId: allow.optionId })).catch(() => undefined), 50);
    });
    const ws = await host.handlers['workspace.open']({ path: repo });
    const script = ['think a', 'slow 300 README.md', 'edit n.txt x', `run "${process.execPath}" -e "console.log(1)"`, 'ask npm test', 'usage 5000 200000', 'say done'].join('\n');
    const session = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: [{ type: 'text', text: script }], permissionProfile: 'ask', bringChanges: false });
    await waitFor(() => host.repos.events.list(session.id).some((e) => e.type === 'turn.ended'));
    const events = host.repos.events.list(session.id) as SessionEvent[];

    for (const e of events) {
      if (e.type !== 'agent.thought' && e.type !== 'agent.message') continue;
      expect(e.startedAt).toBeTypeOf('string');
      expect(Date.parse(e.startedAt!)).toBeLessThanOrEqual(Date.parse(e.ts));
    }
    expect(usage).toContainEqual(expect.objectContaining({ sessionId: session.id, used: 5000, size: 200000, costUsd: 0.01 }));

    const fold = stepsFrom(events);
    const main = fold.steps.filter((s) => s.n > 0);
    expect(main.map((s) => s.kind)).toEqual(['thinking', 'read', 'edit', 'command', 'writing', 'command', 'writing']);
    expect(main.map((s) => s.n)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(main.every((s) => s.state === 'done' && s.startKnown)).toBe(true);
    // The slow read really took its time; the command joined its tool call; the approval wait is on the ask step.
    // `slow 300`: Windows CI measured 219 ms between the stored start and end (timer and process start-up), so
    // the bound only proves the step was not instant.
    expect(main[1]!.endedAt! - main[1]!.startedAt).toBeGreaterThanOrEqual(150);
    expect(main[3]).toMatchObject({ title: expect.stringMatching(/^Running /), result: 'exit 0 · 1 line' });
    expect(main[5]!.waitedMs).toBeGreaterThan(0);
    expect(fold.turns[0]).toMatchObject({ steps: 7, stopReason: 'end_turn' });
    const keys = new Set(projectSession(events).items.map((i) => i.key));
    for (const s of main) expect(keys.has(s.itemKey!)).toBe(true);
  });
});
