import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PermissionProfile, SessionEvent } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;
let workspaceId: string;

const makeHost = () => createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-decide-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo });
  host = makeHost();
  workspaceId = (await host.handlers['workspace.open']({ path: repo })).id;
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
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const start = (prompt: string, permissionProfile: PermissionProfile = 'ask') => host.sessions.create({ workspaceId, agentId: 'fake', prompt: text(prompt), permissionProfile });
const state = (id: string) => host.repos.sessions.require(id).state;
const turns = (id: string) => host.repos.turns.list(id);
const ready = (id: string, n = 1) => waitFor(() => state(id) === 'ready' && turns(id).filter((t) => t.endedAt).length >= n);
const held = async (id: string) => (await host.handlers['sessions.get']({ sessionId: id })).queueHeld;
const sent = (id: string) => host.repos.events.list(id).flatMap((e) => (e.type === 'user.message' ? e.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])) : []));
const requests = (id: string) => host.repos.events.list(id).filter((e): e is Extract<SessionEvent, { type: 'permission.requested' }> => e.type === 'permission.requested');

describe('SR-02: Cancel turn holds the queue', () => {
  it('sends nothing after a cancel until the user sends again, then everything in order', async () => {
    const s = await start('hang');
    await waitFor(() => state(s.id) === 'working' && turns(s.id).length === 1);
    await host.handlers['sessions.queue']({ sessionId: s.id, content: text('say first') });
    await host.handlers['sessions.cancel']({ sessionId: s.id });
    await ready(s.id);
    await pause(300);
    expect(turns(s.id)).toHaveLength(1);
    expect(await held(s.id)).toBe('cancelled');

    await host.handlers['sessions.prompt']({ sessionId: s.id, content: text('say second') });
    await ready(s.id, 3);
    expect(sent(s.id)).toEqual(['hang', 'say first', 'say second']);
    expect(await held(s.id)).toBeNull();
  });

  it('keeps what waits when the turn before it failed, instead of using it up', async () => {
    const s = await start('sleep 400\nfail The usage limit was reached.');
    await waitFor(() => state(s.id) === 'working');
    await host.handlers['sessions.queue']({ sessionId: s.id, content: text('say first') });
    await host.handlers['sessions.queue']({ sessionId: s.id, content: text('say second') });
    await ready(s.id);
    await pause(300);
    expect(turns(s.id)).toHaveLength(1);
    expect(await held(s.id)).toBe('failed');
    await host.handlers['sessions.sendQueued']({ sessionId: s.id });
    await ready(s.id, 3);
    expect(sent(s.id).slice(1)).toEqual(['say first', 'say second']);
  });

  it('a cancel while the session still starts holds its first message', async () => {
    const s = await start('say too soon');
    expect(state(s.id)).toBe('starting');
    await host.handlers['sessions.cancel']({ sessionId: s.id });
    await waitFor(() => state(s.id) === 'ready');
    await pause(300);
    expect(turns(s.id)).toHaveLength(0);
    expect(await held(s.id)).toBe('cancelled');
    await host.handlers['sessions.sendQueued']({ sessionId: s.id });
    await ready(s.id);
    expect(sent(s.id)).toEqual(['say too soon']);
  });

  it('sends what was held when the user presses Send now, and Interrupt and send still goes out at once', async () => {
    const s = await start('hang');
    await waitFor(() => state(s.id) === 'working' && turns(s.id).length === 1);
    await host.handlers['sessions.queue']({ sessionId: s.id, content: text('hang') });
    await host.handlers['sessions.cancel']({ sessionId: s.id });
    await ready(s.id);
    await host.handlers['sessions.sendQueued']({ sessionId: s.id });
    await waitFor(() => state(s.id) === 'working' && turns(s.id).length === 2);
    await host.handlers['sessions.interrupt']({ sessionId: s.id, content: text('say now') });
    await ready(s.id, 3);
    expect(sent(s.id)).toEqual(['hang', 'hang', 'say now']);
  });
});

describe('SR-02: the hold ends with its queue', () => {
  it('removing the held message lets a later question and fresh start go out', async () => {
    const s = await start('hang');
    await waitFor(() => state(s.id) === 'working' && turns(s.id).length === 1);
    const { id } = await host.handlers['sessions.queue']({ sessionId: s.id, content: text('say first') });
    await host.handlers['sessions.cancel']({ sessionId: s.id });
    await ready(s.id);
    expect(await held(s.id)).toBe('cancelled');
    await host.handlers['sessions.unqueue']({ sessionId: s.id, id });
    expect(await held(s.id)).toBeNull();
    // Nothing waits, so the question goes out at once and is answered.
    expect(await host.sessions.ask(s.id, 'say answered', 20_000)).toBe('answered');
    await host.sessions.freshStart(s.id, 'say brief', { sections: [], usedBefore: null, sizeBefore: null });
    await waitFor(() => sent(s.id).includes('say brief') && state(s.id) === 'ready' && turns(s.id).every((t) => t.endedAt));
    expect(sent(s.id)).toEqual(['hang', 'say answered', 'say brief']);
  });
});

describe('PL-02: a follow-up respects the cap', () => {
  it('waits for a free slot and is sent when one is', async () => {
    const a = await start('say hi');
    await ready(a.id);
    await host.handlers['settings.set']({ key: 'concurrencyCap', value: 1 });
    const b = await start('hang');
    await waitFor(() => state(b.id) === 'working');
    await host.handlers['sessions.prompt']({ sessionId: a.id, content: text('say again') });
    await pause(300);
    expect(turns(a.id)).toHaveLength(1);
    expect(await held(a.id)).toBe('slot');
    expect(host.sessions.slots()).toEqual({ cap: 1, live: 1 });

    await host.handlers['sessions.cancel']({ sessionId: b.id });
    await ready(a.id, 2);
    expect(sent(a.id)).toEqual(['say hi', 'say again']);
    expect(await held(a.id)).toBeNull();
  });

  it('gives one free slot to one of the sessions that wait, and one of two messages sent together', async () => {
    const [b, c] = [await start('say b'), await start('say c')];
    await Promise.all([ready(b.id), ready(c.id)]);
    await host.handlers['settings.set']({ key: 'concurrencyCap', value: 1 });
    const a = await start('hang');
    await waitFor(() => state(a.id) === 'working');
    for (const id of [b.id, c.id]) await host.handlers['sessions.prompt']({ sessionId: id, content: text('sleep 200') });
    const d = await start('say d');
    let most = 0;
    const off = host.bus.on('session.changed', () => (most = Math.max(most, host.repos.sessions.inStates(['starting', 'working', 'waiting-on-user']).length)));
    await host.handlers['sessions.cancel']({ sessionId: a.id });
    await Promise.all([ready(b.id, 2), ready(c.id, 2), ready(d.id)]);
    // Two at once, with the slot free.
    await Promise.all([b.id, c.id].map((sessionId) => host.handlers['sessions.prompt']({ sessionId, content: text('sleep 200') })));
    await Promise.all([ready(b.id, 3), ready(c.id, 3)]);
    off();
    expect(most).toBe(1);
  }, 40_000);

  it('still sends a follow-up that waited for a slot when ADE closed, once one is free', async () => {
    const a = await start('say hi');
    await ready(a.id);
    await host.handlers['settings.set']({ key: 'concurrencyCap', value: 1 });
    const b = await start('hang');
    await waitFor(() => state(b.id) === 'working');
    await host.handlers['sessions.prompt']({ sessionId: a.id, content: text('say again') });
    expect(await held(a.id)).toBe('slot');
    await host.dispose();
    host = makeHost();
    // The busy session is interrupted by the restart, so the slot is free and the follow-up goes out.
    await ready(a.id, 2);
    expect(sent(a.id)).toEqual(['say hi', 'say again']);
    expect(state(b.id)).toBe('interrupted');
  });

  it('never runs more than the cap when a session goes on to its next queued message', async () => {
    await host.handlers['settings.set']({ key: 'concurrencyCap', value: 1 });
    const a = await start('sleep 300');
    await waitFor(() => state(a.id) === 'working');
    await host.handlers['sessions.queue']({ sessionId: a.id, content: text('sleep 300') });
    const b = await start('say b');
    expect(state(b.id)).toBe('queued');
    let most = 0;
    const off = host.bus.on('session.changed', () => (most = Math.max(most, host.repos.sessions.inStates(['starting', 'working', 'waiting-on-user']).length)));
    await ready(b.id);
    off();
    expect(most).toBe(1);
    expect(turns(a.id)).toHaveLength(2);
  });
});

describe('AP-01: Read-only wins over an allow rule', () => {
  const rule = (decision: 'allow' | 'deny') => host.handlers['rules.save']({ workspaceId, rules: [{ id: 'all', decision, kind: 'any', pattern: '*' }] });
  const decided = (id: string) => host.repos.events.list(id).flatMap((e) => (e.type === 'permission.decided' ? [e.decidedBy] : []));

  it('refuses a command that a rule would allow, and still follows a deny rule', async () => {
    await rule('allow');
    const s = await start('ask npm test', 'read-only');
    await ready(s.id);
    expect(decided(s.id)).toEqual(['profile:read-only']);
    const asks = await start('ask npm test', 'ask');
    await ready(asks.id);
    expect(decided(asks.id)).toEqual(['rule:all']);
    await rule('deny');
    const denied = await start('ask npm test', 'read-only');
    await ready(denied.id);
    expect(decided(denied.id)).toEqual(['rule:all']);
  });
});

describe('CN-12: approving a plan with full access asks first', () => {
  it('refuses the answer until it is confirmed, then shows the session as full access', async () => {
    const s = await start('planask # Plan\\n\\n1. Do it.');
    await waitFor(() => state(s.id) === 'waiting-on-user');
    const [request] = requests(s.id);
    const answer = { sessionId: s.id, requestId: request!.requestId, optionId: 'exit-plan-bypass' };
    await expect((async () => host.handlers['sessions.answerPermission'](answer))()).rejects.toMatchObject({ code: 'full_access_unconfirmed' });
    expect(state(s.id)).toBe('waiting-on-user');
    expect(host.repos.sessions.require(s.id).permissionProfile).toBe('ask');

    await host.handlers['sessions.answerPermission']({ ...answer, fullAccess: true });
    await ready(s.id);
    expect(host.repos.sessions.require(s.id).permissionProfile).toBe('autonomous');
  });

  it('leaves the other ways of approving as they were', async () => {
    const s = await start('planask # Plan\\n\\n1. Do it.');
    await waitFor(() => state(s.id) === 'waiting-on-user');
    await host.handlers['sessions.answerPermission']({ sessionId: s.id, requestId: requests(s.id)[0]!.requestId, optionId: 'exit-plan-default' });
    await ready(s.id);
    expect(host.repos.sessions.require(s.id).permissionProfile).toBe('ask');
  });
});

describe('rule 7: a secret in a command is not kept', () => {
  it('is masked in the approval, the audit log, the history and the database file', async () => {
    const value = 'hunter22-made-up';
    const command = `deploy --token ${value}`;
    const s = await start('say hi');
    await ready(s.id);
    const before = host.repos.events.list(s.id).length;
    host.sessions.record(s.id, { type: 'command.started', terminalId: 't', command, cwd: repo });
    host.sessions.record(s.id, { type: 'permission.requested', requestId: 'r', toolCallId: 'c', title: command, kind: 'execute', detail: command, options: [{ optionId: 'yes', name: `Always allow ${command}`, kind: 'allow_always' }] });
    await host.handlers['history.record']({ workspaceId, sessionId: s.id, command, cwd: repo, exitCode: 0, output: `using --token ${value}\nAPI_TOKEN=${value}` });
    host.repos.audit.append({ workspaceId, sessionId: s.id, actor: 'user', action: 'x', detail: { command } });
    host.repos.runs.record({ runConfigId: null, sessionId: s.id, worktreePath: repo, command: ['deploy', '--token', value], startedAt: '2026-01-01T00:00:00.000Z', endedAt: null, exitCode: 0, output: '' }, workspaceId);

    const kept = 'deploy --token [redacted]';
    expect(host.repos.events.list(s.id).slice(before)).toMatchObject([{ command: kept }, { title: kept, detail: kept, options: [{ optionId: 'yes', name: `Always allow ${kept}` }] }]);
    expect((await host.handlers['history.search']({ workspaceId, query: 'deploy' })).commands.map((h) => h.command)).toContain(kept);
    const folder = join(root, 'userData');
    await host.dispose();
    const leaks = readdirSync(folder).filter((n) => n.startsWith('ade.db') && readFileSync(join(folder, n), 'latin1').includes(value));
    host = makeHost();
    expect(leaks).toEqual([]);
  });

  it('leaves rules to match the command as the agent asked for it', async () => {
    await host.handlers['rules.save']({ workspaceId, rules: [{ id: 'deploy', decision: 'allow', kind: 'execute', pattern: 'deploy --token hunter22' }] });
    const s = await start('ask deploy --token hunter22');
    await ready(s.id);
    expect(requests(s.id)[0]).toMatchObject({ detail: 'deploy --token [redacted]' });
    expect(host.repos.events.list(s.id)).toContainEqual(expect.objectContaining({ type: 'permission.decided', decidedBy: 'rule:deploy' }));
  });
});
