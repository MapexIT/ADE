import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionEvent, SessionState } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { projectSession, type TimelineItem } from '@ade/session-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

/** WA-01: the timeline seen live and the one rebuilt from stored events must match, message for message. */

let root: string;
let repo: string;
let host: Host;

const ID = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };

const makeHost = () => createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-timeline-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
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
const state = (id: string): SessionState => host.repos.sessions.require(id).state;
const words = (items: TimelineItem[]) =>
  items.flatMap((i) => (i.kind === 'agent-message' ? [`message: ${i.text}`] : i.kind === 'agent-thought' ? [`thought: ${i.text}`] : i.kind === 'turn' ? [`turn ${i.index}`] : []));

async function start(prompt: string) {
  const ws = await host.handlers['workspace.open']({ path: repo });
  return host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text(prompt), permissionProfile: 'ask', bringChanges: false });
}

async function turn(sessionId: string, prompt: string, turns: number) {
  await host.handlers['sessions.prompt']({ sessionId, content: text(prompt) });
  await waitFor(() => host.repos.turns.list(sessionId).length === turns && state(sessionId) === 'ready', 40_000);
}

describe('WA-01 messages in the timeline', () => {
  it('a reply whose thinking and answer share one message id is stored as a thought and a message', async () => {
    const live: SessionEvent[] = [];
    host.bus.on('session.event', (e) => live.push(e));
    const session = await start('reply Let me look. | The answer is 42.');
    await waitFor(() => state(session.id) === 'ready');
    const stored = projectSession(host.repos.events.list(session.id));
    expect(words(stored.items)).toEqual(['turn 0', 'thought: Let me look.', 'message: The answer is 42.']);
    expect(words(projectSession(live.filter((e) => e.sessionId === session.id)).items)).toEqual(words(stored.items));
  });

  it('messages without a message id stay in their own turn, also after the agent restarts', async () => {
    const live: SessionEvent[] = [];
    host.bus.on('session.event', (e) => live.push(e));
    const session = await start('sayanon First reply.');
    await waitFor(() => state(session.id) === 'ready');
    await turn(session.id, 'sayanon Second reply.', 2);
    const expected = ['turn 0', 'message: First reply.', 'turn 1', 'message: Second reply.'];
    expect(words(projectSession(host.repos.events.list(session.id)).items)).toEqual(expected);
    expect(words(projectSession(live.filter((e) => e.sessionId === session.id)).items)).toEqual(expected);

    // A new agent process numbers its messages again; they must not join the ones stored before.
    await host.dispose();
    host = makeHost();
    await host.handlers['sessions.get']({ sessionId: session.id });
    await turn(session.id, 'sayanon Third reply.', 3);
    expect(words(projectSession(host.repos.events.list(session.id)).items)).toEqual([...expected, 'turn 2', 'message: Third reply.']);
  });
});
