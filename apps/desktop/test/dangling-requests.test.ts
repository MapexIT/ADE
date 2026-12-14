import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionEventOf } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { projectSession } from '@ade/session-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;

const ID = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const make = () => createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-dangling-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ID });
  host = make();
  host.repos.settings.set('sandbox.byDefault', false);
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
const events = (sessionId: string) => host.repos.events.list(sessionId);
const pending = (sessionId: string) => {
  const list = events(sessionId);
  const decided = new Set(list.flatMap((e) => (e.type === 'permission.decided' ? [e.requestId] : [])));
  return list.find((e): e is SessionEventOf<'permission.requested'> => e.type === 'permission.requested' && !decided.has(e.requestId)) ?? null;
};
const users = (sessionId: string) => events(sessionId).filter((e): e is SessionEventOf<'user.message'> => e.type === 'user.message');

async function start(prompt: string) {
  const ws = await host.handlers['workspace.open']({ path: repo });
  return host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text(prompt), permissionProfile: 'ask', bringChanges: false });
}

describe('AP-02 requests left waiting', () => {
  it('after a restart, approvals and questions of an interrupted session are cancelled with an event', async () => {
    const s = await start('ask npm test\nsay done');
    const req = await waitFor(() => pending(s.id));
    // A form question still waiting when ADE closed (the question desk is not involved, as after a hard exit).
    host.sessions.record(s.id, { type: 'question.asked', requestId: 'left-question', message: 'Which?', questions: [] });
    await host.dispose();

    host = make();
    expect(host.repos.sessions.require(s.id).state).toBe('interrupted');
    const decided = events(s.id).find((e) => e.type === 'permission.decided' && e.requestId === req.requestId);
    expect(decided).toMatchObject({ decision: { outcome: 'cancelled' }, decidedBy: 'system' });
    const withdrawn = events(s.id).find((e) => e.type === 'question.answered' && e.requestId === 'left-question');
    expect(withdrawn).toMatchObject({ outcome: 'cancelled', answeredBy: 'system' });
    // Nothing in the derived timeline still waits.
    const view = projectSession(events(s.id));
    expect(view.pendingPermissions).toEqual([]);
    expect(view.pendingQuestions).toEqual([]);
    expect(view.items.some((i) => (i.kind === 'permission' && i.decision === null) || (i.kind === 'question' && i.outcome === null))).toBe(false);
    // Answering it now is refused, and a second start adds nothing.
    expect(() => host.handlers['sessions.answerPermission']({ sessionId: s.id, requestId: req.requestId, optionId: 'allow-once' })).toThrow();
    const count = events(s.id).length;
    await host.dispose();
    host = make();
    expect(events(s.id).length).toBe(count);
  }, 60_000);

  it('stopping the agent while an approval waits cancels it with an event', async () => {
    const s = await start('ask npm test\nsay done');
    const req = await waitFor(() => pending(s.id));
    await host.sessions.stopAgent(s.id);
    const decided = events(s.id).find((e) => e.type === 'permission.decided' && e.requestId === req.requestId);
    expect(decided).toMatchObject({ decision: { outcome: 'cancelled' }, decidedBy: 'system' });
    expect(projectSession(events(s.id)).pendingPermissions).toEqual([]);
    expect(host.sessions.inbox().some((i) => i.id === req.requestId)).toBe(false);
  }, 60_000);

  it('refuses an answer the agent did not offer, and the request keeps waiting', async () => {
    const s = await start('ask npm test\nsay done');
    const req = await waitFor(() => pending(s.id));
    expect(() => host.handlers['sessions.answerPermission']({ sessionId: s.id, requestId: req.requestId, optionId: 'made-up' })).toThrow(/did not offer/);
    expect(pending(s.id)?.requestId).toBe(req.requestId);
    await host.handlers['sessions.answerPermission']({ sessionId: s.id, requestId: req.requestId, optionId: req.options[0]!.optionId });
    expect(pending(s.id)).toBeNull();
  }, 60_000);

  it('a reject note is queued once, however often the button is pressed', async () => {
    const s = await start('ask npm install\nsay done');
    const req = await waitFor(() => pending(s.id));
    const answer = () => host.handlers['sessions.answerPermission']({ sessionId: s.id, requestId: req.requestId, optionId: 'reject-once', note: 'Use pnpm' });
    await answer();
    expect(() => answer()).toThrow(/no longer waiting/);
    expect(() => answer()).toThrow(/no longer waiting/);
    await waitFor(() => users(s.id).length === 2 && host.repos.sessions.require(s.id).state === 'ready' && !host.sessions.hasActiveTurn(s.id) && host.sessions.queued(s.id).length === 0);
    await new Promise((r) => setTimeout(r, 300));
    expect(users(s.id).filter((e) => e.origin === 'reject-note')).toHaveLength(1);
  }, 60_000);
});
