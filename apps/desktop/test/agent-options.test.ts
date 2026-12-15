import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionEvent, SessionEventOf } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { applyEvent, emptyView } from '@ade/session-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;

const ID = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-options-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ID });
  host = createHost({
    userData: join(root, 'userData'),
    node: { command: process.execPath, args: [] },
    nodeEnv: {},
    fakeAgentEntry: FAKE_AGENT_ENTRY,
  });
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
const events = (id: string) => host.repos.events.list(id);
const ofType = <T extends SessionEvent['type']>(id: string, type: T) => events(id).filter((e): e is SessionEventOf<T> => e.type === type);
const state = (id: string) => host.repos.sessions.get(id)?.state;
const endedTurns = (id: string) => ofType(id, 'turn.ended').length;

async function start(prompt: string) {
  const ws = await host.handlers['workspace.open']({ path: repo });
  return host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text(prompt), permissionProfile: 'auto-edit', bringChanges: false });
}

/** Sends a prompt and waits until its turn has ended and the session is Ready again. */
async function turn(id: string, prompt: string) {
  const before = endedTurns(id);
  await host.handlers['sessions.prompt']({ sessionId: id, content: text(prompt) });
  await waitFor(() => endedTurns(id) > before && state(id) === 'ready');
}

/** The settings the timeline shows, by id. */
const values = (id: string) => Object.fromEntries(events(id).reduce(applyEvent, emptyView()).options.map((o) => [o.id, o.value]));

describe('WA-19 agent settings with the fake agent', () => {
  it('shows what the agent offers, changes it and gives it back to a restarted agent', async () => {
    const session = await start('say Hello.');
    await waitFor(() => endedTurns(session.id) === 1 && state(session.id) === 'ready');
    expect(values(session.id)).toEqual({ model: 'fake-small', fast: false });

    await host.handlers['sessions.setOption']({ sessionId: session.id, optionId: 'model', value: 'fake-large' });
    await host.handlers['sessions.setOption']({ sessionId: session.id, optionId: 'effort', value: 'high' });
    expect(values(session.id)).toEqual({ model: 'fake-large', effort: 'high', fast: false });
    await expect(host.handlers['sessions.setOption']({ sessionId: session.id, optionId: 'mode', value: 'plan' })).rejects.toThrow('does not offer that setting');
    await expect(host.handlers['sessions.setOption']({ sessionId: session.id, optionId: 'effort', value: 'extreme' })).rejects.toThrow('does not offer that value');

    // The agent's process ends; the next message starts it again, and it comes back on its own defaults.
    await host.handlers['sessions.detach']({ sessionId: session.id });
    await expect(host.handlers['sessions.setOption']({ sessionId: session.id, optionId: 'fast', value: true })).rejects.toThrow('not running');
    await turn(session.id, 'say Again.');
    expect(values(session.id)).toEqual({ model: 'fake-large', effort: 'high', fast: false });
  });
});
