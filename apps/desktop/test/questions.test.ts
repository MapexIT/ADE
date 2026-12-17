import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { checkedAnswers } from '../src/host/questions.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;

const ID = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-questions-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ID });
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

const text = (t: string) => [{ type: 'text' as const, text: t }];
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ended = (id: string, turns: number) => host.repos.turns.list(id).filter((t) => t.endedAt).length >= turns && host.repos.sessions.require(id).state === 'ready';
/** Waits for the turns to end and gives the turn receipt time to arrive. */
const settle = async (id: string, turns = 1) => {
  await waitFor(() => ended(id, turns));
  await pause(400);
};

async function start(prompt: string) {
  const ws = await host.handlers['workspace.open']({ path: repo });
  const s = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text(prompt), permissionProfile: 'ask', bringChanges: false });
  return { ws, s };
}
const state = (id: string) => host.repos.sessions.require(id).state;

const said = (id: string) =>
  host.repos.events
    .list(id)
    .filter((e) => e.type === 'agent.message')
    .map((e) => (e.type === 'agent.message' ? e.text : ''))
    .join(' ');
const asked = (id: string) => host.repos.events.list(id).filter((e) => e.type === 'question.asked');
const answered = (id: string) => host.repos.events.list(id).filter((e) => e.type === 'question.answered');

describe('AP-10 questions from the agent', () => {
  it('waits for the user, who answers; the agent gets the chosen option', async () => {
    const { s } = await start('form Which database? | Postgres | SQLite');
    await waitFor(() => state(s.id) === 'waiting-on-user' && asked(s.id).length === 1);
    const q = asked(s.id)[0]!;
    if (q.type !== 'question.asked') throw new Error('expected a question');
    expect(q.questions).toEqual([{ id: 'question_0', header: 'Q1', text: 'Which database?', multiSelect: false, options: [{ value: 'Postgres', label: 'Postgres', description: null }, { value: 'SQLite', label: 'SQLite', description: null }] }]);
    await expect(Promise.resolve().then(() => host.handlers['sessions.answerQuestion']({ sessionId: s.id, requestId: q.requestId, answers: { question_0: 'MySQL' }, skip: false }))).rejects.toMatchObject({ code: 'invalid_answer' });
    await host.handlers['sessions.answerQuestion']({ sessionId: s.id, requestId: q.requestId, answers: { question_0: 'SQLite' }, skip: false });
    await settle(s.id);
    expect(said(s.id)).toContain('You answered SQLite.');
    expect(answered(s.id)).toMatchObject([{ outcome: 'answered', answers: { question_0: 'SQLite' }, answeredBy: 'user' }]);
  });

  it('can be skipped, and the agent is told so', async () => {
    const { s } = await start('form Go on? | Yes | No');
    await waitFor(() => asked(s.id).length === 1);
    const q = asked(s.id)[0]!;
    await host.handlers['sessions.answerQuestion']({ sessionId: s.id, requestId: (q as { requestId: string }).requestId, answers: {}, skip: true });
    await settle(s.id);
    expect(said(s.id)).toContain('You skipped the question.');
    expect(answered(s.id)).toMatchObject([{ outcome: 'skipped', answeredBy: 'user' }]);
  });

  it('a cancelled turn withdraws the question', async () => {
    const { s } = await start('form Go on? | Yes | No');
    await waitFor(() => asked(s.id).length === 1);
    await host.handlers['sessions.cancel']({ sessionId: s.id });
    await waitFor(() => answered(s.id).length === 1);
    expect(answered(s.id)).toMatchObject([{ outcome: 'cancelled' }]);
    await waitFor(() => state(s.id) === 'ready');
  });
});

describe('AP-11 Auto Answers', () => {
  it('answers with the recommended option at once, every time, so the turn keeps going', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const s = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text('say Starting.'), permissionProfile: 'ask', bringChanges: false });
    await settle(s.id);
    await host.handlers['sessions.setAutoAnswers']({ sessionId: s.id, enabled: true });
    await host.handlers['sessions.prompt']({ sessionId: s.id, content: text('form Which approach? | Rewrite | Patch it (Recommended)\nforms Tests? | Unit | Both ; Docs? | Yes | No\nsay Done.') });
    await settle(s.id, 2);
    expect(said(s.id)).toContain('You answered Patch it (Recommended).');
    expect(said(s.id)).toContain('You answered Unit and Yes.');
    expect(answered(s.id).map((e) => (e as { answeredBy: string }).answeredBy)).toEqual(['auto-answers', 'auto-answers']);
    // It never waited for the user.
    const states = host.repos.events.list(s.id).filter((e) => e.type === 'session.state_changed').map((e) => (e as { to: string }).to);
    expect(states).not.toContain('waiting-on-user');
    expect(host.repos.events.list(s.id).filter((e) => e.type === 'auto_answers.changed')).toMatchObject([{ enabled: true }]);
  });

  it('switched on while a question waits, answers it and the session goes back to work', async () => {
    const { s } = await start('form Which one? | First | Second (Recommended)\nsay After.');
    await waitFor(() => state(s.id) === 'waiting-on-user');
    await host.handlers['sessions.setAutoAnswers']({ sessionId: s.id, enabled: true });
    await settle(s.id);
    expect(said(s.id)).toContain('You answered Second (Recommended).');
    // Off again: the next question waits.
    await host.handlers['sessions.setAutoAnswers']({ sessionId: s.id, enabled: false });
    await host.handlers['sessions.prompt']({ sessionId: s.id, content: text('form Again? | Yes | No') });
    await waitFor(() => state(s.id) === 'waiting-on-user');
    expect(answered(s.id)).toHaveLength(1);
  });
});

describe('answers are checked against the options asked', () => {
  const questions = [
    { id: 'a', header: null, text: 'One?', multiSelect: false, options: [{ value: 'x', label: 'x', description: null }, { value: 'y', label: 'y', description: null }] },
    { id: 'b', header: null, text: 'Many?', multiSelect: true, options: [{ value: 'p', label: 'p', description: null }, { value: 'q', label: 'q', description: null }] },
  ];
  it('keeps valid answers and drops ones to questions never asked', () => {
    expect(checkedAnswers(questions, { a: 'y', b: ['p', 'q'], c: 'z' })).toEqual({ a: 'y', b: ['p', 'q'] });
    expect(checkedAnswers(questions, { b: 'q' })).toEqual({ b: ['q'] });
  });
  it('refuses a value not offered, or several for a single choice', () => {
    expect(() => checkedAnswers(questions, { a: 'z' })).toThrow(/not one of the answers/);
    expect(() => checkedAnswers(questions, { a: ['x', 'y'] })).toThrow(/takes one answer/);
  });
});

describe('AP-12 Needs you: dismiss all', () => {
  it('dismisses what does not wait for an answer, keeps a waiting question, and brings back an item that changed', async () => {
    let title = 'An agent may be going round in circles';
    let since = '2026-12-01T10:00:00.000Z';
    host.sessions.inboxSources.push(() => [{ id: 'loop:x', sessionId: 'x', sessionTitle: 'Loop task', kind: 'loop', title, createdAt: since }]);
    const { s } = await start('form Which one? | A | B');
    await waitFor(() => host.sessions.inbox().some((i) => i.kind === 'question'));
    expect(host.sessions.inbox().map((i) => i.kind).sort()).toEqual(['loop', 'question']);
    expect(host.handlers['inbox.dismissAll']({})).toEqual({ dismissed: 1 });
    expect(host.sessions.inbox().map((i) => `${i.kind}:${i.sessionId}`)).toEqual([`question:${s.id}`]);
    title = 'ADE stopped a looping turn';
    expect(host.sessions.inbox().map((i) => i.kind).sort()).toEqual(['loop', 'question']);
    // The same trouble at another time, in the same words, is new.
    host.handlers['inbox.dismissAll']({});
    expect(host.sessions.inbox().map((i) => i.kind)).toEqual(['question']);
    since = '2026-12-04T10:00:00.000Z';
    expect(host.sessions.inbox().map((i) => i.kind).sort()).toEqual(['loop', 'question']);
  });
});
