import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AcceptanceView } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { runFile, type Runner } from '../src/host/connectors.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;
let gh: string[][];

const ID = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const NODE = `"${process.execPath}"`;
const ISSUE = {
  number: 5,
  title: 'Sign in',
  body: '## Story\nSign in with email.\n\n## Acceptance criteria\n- Logs in with email\n- Shows an error on a wrong password\n- Locks after five tries\n',
  state: 'OPEN',
  url: 'https://github.com/example/demo/issues/5',
};

/** The stand-in gh: answers `issue view` with the issue above; never the real gh or the network. */
const fakeGh: Runner = async (file, args, env, cwd) => {
  if (file === 'git') return runFile(file, args, env, cwd);
  gh.push(args);
  if (args[0] === 'issue' && args[1] === 'view' && args[2] === '5') return { code: 0, stdout: JSON.stringify(ISSUE), stderr: '' };
  if (args[0] === 'search') return { code: 0, stdout: '[]', stderr: '' };
  return { code: 1, stdout: '', stderr: 'not found' };
};

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-acceptance-'));
  repo = join(root, 'repo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  writeFileSync(join(repo, 'src', 'app.mjs'), 'export const a = 1;\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ID });
  gh = [];
  host = createHost({
    userData: join(root, 'userData'),
    node: { command: process.execPath, args: [] },
    nodeEnv: {},
    fakeAgentEntry: FAKE_AGENT_ENTRY,
    github: { gh: 'gh', run: fakeGh },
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
const ended = (id: string, turns: number) => host.repos.turns.list(id).filter((t) => t.endedAt).length >= turns && host.repos.sessions.require(id).state === 'ready';
const evidence = (id: string) => host.repos.events.list(id).filter((e) => e.type === 'acceptance.evidence');
const statuses = (v: AcceptanceView) => v.criteria.map((c) => c.status);

const TEST_FILE = "import test from 'node:test';\\ntest('logs in', () => {});\\n";
const BLOCK = 'say Done.\\n\\n```ade-evidence\\n1. test: login.test.mjs :: logs in\\n2. code: src/missing.ts:1-3\\n3. not done: needs the lockout design\\n```';

async function start(prompt: string, workItemRef?: string) {
  const ws = await host.handlers['workspace.open']({ path: repo });
  const session = await host.handlers['sessions.create']({
    workspaceId: ws.id,
    agentId: 'fake',
    prompt: text(prompt),
    permissionProfile: 'ask',
    bringChanges: false,
    ...(workItemRef ? { workItemRef } : {}),
  });
  return { ws, session };
}

describe('RV-24 acceptance evidence with the fake agent', () => {
  it('reads criteria from the work item, checks each citation, follows later changes and records open criteria at landing', async () => {
    const { ws, session } = await start(`edit login.test.mjs ${TEST_FILE}\nrun ${NODE} --test login.test.mjs\n${BLOCK}`, 'example/demo#5');
    await waitFor(() => evidence(session.id).length >= 1 && ended(session.id, 1));
    expect(gh.some((a) => a.join(' ') === 'issue view 5 --repo example/demo --json number,title,body,state,url')).toBe(true);

    const first = await host.handlers['acceptance.get']({ sessionId: session.id });
    expect(first.source).toBe('work-item');
    expect(first.criteria.map((c) => c.text)).toEqual(['Logs in with email', 'Shows an error on a wrong password', 'Locks after five tries']);
    expect(statuses(first)).toEqual(['shown', 'broken', 'not-done']);
    expect(first.criteria[0]!.target).toMatchObject({ path: 'login.test.mjs', line: 2 });
    expect(first.criteria[1]!.detail).toBe('Citation broken: src/missing.ts not found');
    expect(first.criteria[2]!.detail).toBe('Agent says not done: needs the lockout design.');
    expect(first).toMatchObject({ shown: 1, evidence: 'found', evidenceTurn: 0, citedTests: 1 });

    // A later turn changes a covered file: Shown moves to out of date.
    await host.handlers['sessions.prompt']({ sessionId: session.id, content: text('edit src/app.mjs export const a = 2;\\n\nsay Changed it.') });
    await waitFor(() => ended(session.id, 2));
    expect(statuses(await host.handlers['acceptance.get']({ sessionId: session.id }))).toEqual(['stale', 'broken', 'not-done']);

    // Run cited tests: only the cited test, through the matching run configuration, with a name filter.
    host.repos.runs.saveUser({ workspaceId: ws.id, name: 'Tests', command: [process.execPath, '--test'], cwd: repo });
    const ran = await host.handlers['acceptance.runCited']({ sessionId: session.id });
    expect(ran.notes).toEqual(['Tests: ran 1 cited test with a name filter; passed.']);
    expect(statuses(ran.view)).toEqual(['shown', 'broken', 'not-done']);
    const last = host.repos.runs.history(ws.id)[0]!;
    expect(last.command).toEqual([process.execPath, '--test', '--test-name-pattern=logs in', 'login.test.mjs']);

    // The user's own tick, then landing: never blocked, the open criteria go into the audit entry.
    const ticked = await host.handlers['acceptance.check']({ sessionId: session.id, number: 3, on: true, note: 'Agreed to do it later' });
    expect(ticked.criteria[2]).toMatchObject({ status: 'checked', underlying: 'not-done', note: 'Agreed to do it later' });
    await host.handlers['sessions.land']({ sessionId: session.id, mode: 'apply', files: ['login.test.mjs', 'src/app.mjs'] });
    const audit = host.repos.audit.forSession(session.id, 'session.land.apply');
    expect(audit[0]!.detail.acceptance).toEqual(['Criterion 2 (Citation broken): Shows an error on a wrong password']);
  }, 90_000);

  it('reads criteria from the first prompt, says when a reply to Ask for proof has no block, and takes typed criteria', async () => {
    const { session } = await start('say Hi.\nAcceptance criteria:\n1. greets the user\n2. says goodbye');
    await waitFor(() => ended(session.id, 1) && host.repos.events.list(session.id).some((e) => e.type === 'acceptance.set'));
    const before = await host.handlers['acceptance.get']({ sessionId: session.id });
    expect(before).toMatchObject({ source: 'prompt', evidence: 'none', shown: 0 });
    expect(before.criteria.map((c) => c.text)).toEqual(['greets the user', 'says goodbye']);

    await host.handlers['sessions.prompt']({ sessionId: session.id, content: text('Reply with an ade-evidence block.\nsay I did everything.') });
    await waitFor(() => evidence(session.id).length >= 1);
    const missing = await host.handlers['acceptance.get']({ sessionId: session.id });
    expect(missing.evidence).toBe('missing');
    expect(missing.criteria[0]!.detail).toBe('No answer: no evidence block found in the last reply.');

    const typed = await host.handlers['acceptance.set']({ sessionId: session.id, criteria: ['- greets the user', 'waves'] });
    expect(typed).toMatchObject({ source: 'typed' });
    expect(typed.criteria.map((c) => c.text)).toEqual(['greets the user', 'waves']);
  }, 60_000);
});
