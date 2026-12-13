import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PermissionRequestInfo } from '@ade/acp-client';
import type { NeedsYouItem, SessionEvent, SessionState } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { projectSession } from '@ade/session-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { profilePolicy } from '../src/host/permission-policy.ts';
import { removeTemp } from './cleanup.ts';

const PLAN_OPTIONS: PermissionRequestInfo['options'] = [
  { optionId: 'exit-plan-auto', name: 'Yes, and use auto mode', kind: 'allow_always' },
  { optionId: 'exit-plan-default', name: 'Yes, manually approve edits', kind: 'allow_once' },
  { optionId: 'reject', name: 'No, keep planning', kind: 'reject_once' },
];
const planRequest: PermissionRequestInfo = { requestId: 'r', toolCallId: 't', title: 'Approve Plan', kind: 'switch_mode', detail: '# Plan\n\n1. Do it.', options: PLAN_OPTIONS };

describe('AP-13: no profile answers a plan review', () => {
  it('leaves it to the user in every profile', () => {
    for (const profile of ['ask', 'read-only', 'auto-edit', 'autonomous'] as const) expect(profilePolicy.autoAnswer(profile, planRequest)).toBeNull();
  });

  it('still answers a switch_mode request that carries no plan, as before', () => {
    expect(profilePolicy.autoAnswer('autonomous', { ...planRequest, detail: null })).toMatchObject({ decidedBy: 'profile:autonomous' });
  });
});

let root: string;
let repo: string;
let host: Host;
const ID = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const makeHost = () => createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-plan-'));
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

const state = (id: string): SessionState => host.repos.sessions.require(id).state;
const text = (t: string) => [{ type: 'text' as const, text: t }];
const requests = (id: string) => host.repos.events.list(id).filter((e): e is Extract<SessionEvent, { type: 'permission.requested' }> => e.type === 'permission.requested');

describe('AP-13: plan review with the fake agent', () => {
  it('is never answered by full access or an allow-everything rule; comments decline it with one note; a new proposal is version 2', async () => {
    let inbox: NeedsYouItem[] = [];
    host.bus.on('inbox.changed', (i) => (inbox = i));
    const ws = await host.handlers['workspace.open']({ path: repo });
    await host.handlers['rules.save']({ workspaceId: ws.id, rules: [{ id: 'all', decision: 'allow', kind: 'any', pattern: '*' }] });
    const session = await host.handlers['sessions.create']({
      workspaceId: ws.id,
      agentId: 'fake',
      prompt: text('planask # Plan\\n\\n1. Add a cache to the loader.\\n2. Write tests.'),
      permissionProfile: 'autonomous',
      bringChanges: false,
      hostSandbox: false,
      fullAccess: true,
    });
    await waitFor(() => state(session.id) === 'waiting-on-user');
    const [first] = requests(session.id);
    expect(first).toMatchObject({ kind: 'switch_mode', title: 'Approve Plan', detail: '# Plan\n\n1. Add a cache to the loader.\n2. Write tests.' });
    expect(inbox.find((i) => i.id === first!.requestId)?.title).toBe('Plan to review');

    const plan = first!.detail!;
    const quote = 'Add a cache';
    await host.handlers['sessions.sendPlanComments']({
      sessionId: session.id,
      requestId: first!.requestId,
      comments: [
        { quote: 'Write tests.', start: plan.indexOf('Write tests.'), end: plan.indexOf('Write tests.') + 12, text: 'Which tests?' },
        { quote, start: plan.indexOf(quote), end: plan.indexOf(quote) + quote.length, text: 'Use an LRU cache.' },
      ],
    });
    // The note is the next prompt; the fake agent echoes it.
    await waitFor(() => host.repos.turns.list(session.id).length === 2 && state(session.id) === 'ready');
    const events = host.repos.events.list(session.id);
    const commented = events.find((e) => e.type === 'plan_review.commented');
    expect(commented).toMatchObject({ requestId: first!.requestId, version: 1 });
    expect(commented?.type === 'plan_review.commented' && commented.comments.map((c) => c.text)).toEqual(['Use an LRU cache.', 'Which tests?']);
    const decided = events.find((e) => e.type === 'permission.decided');
    expect(decided).toMatchObject({ decision: { outcome: 'selected', optionId: 'reject' }, decidedBy: 'user' });
    const view = projectSession(events);
    const echo = view.items.filter((i) => i.kind === 'agent-message').at(-1);
    expect(echo?.kind === 'agent-message' && echo.text).toContain('Plan feedback received:');
    expect(echo?.kind === 'agent-message' && echo.text).toContain('> Add a cache\nUse an LRU cache.\n\n> Write tests.\nWhich tests?');

    await host.handlers['sessions.prompt']({ sessionId: session.id, content: text('planask # Plan\\n\\n1. Add an LRU cache to the loader.\\n2. Write tests.') });
    await waitFor(() => requests(session.id).length === 2 && state(session.id) === 'waiting-on-user');
    const second = requests(session.id)[1]!;
    await expect((async () => host.handlers['sessions.sendPlanComments']({ sessionId: session.id, requestId: first!.requestId, comments: [{ quote: '', start: 0, end: 0, text: 'x' }] }))()).rejects.toMatchObject({ code: 'not_pending' });
    await host.handlers['sessions.answerPermission']({ sessionId: session.id, requestId: second.requestId, optionId: 'exit-plan-default' });
    await waitFor(() => state(session.id) === 'ready');

    await host.dispose();
    host = makeHost();
    const after = projectSession((await host.handlers['sessions.get']({ sessionId: session.id })).events);
    expect(after.planReviews.versions.map((v) => [v.version, v.state])).toEqual([
      [1, 'commented'],
      [2, 'approved'],
    ]);
    expect(after.planReviews.versions[1]).toMatchObject({ optionId: 'exit-plan-default', decidedBy: 'user' });
  }, 60_000);

  it('refuses comments on a request that is not a plan', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const session = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text('ask npm test'), permissionProfile: 'ask', bringChanges: false });
    await waitFor(() => state(session.id) === 'waiting-on-user');
    const [req] = requests(session.id);
    await expect((async () => host.handlers['sessions.sendPlanComments']({ sessionId: session.id, requestId: req!.requestId, comments: [{ quote: '', start: 0, end: 0, text: 'x' }] }))()).rejects.toMatchObject({ code: 'not_a_plan' });
  });
});
