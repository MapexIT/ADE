import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;

const ID = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-budget-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  writeFileSync(join(repo, 'style.css'), 'a {\n  color: red;\n}\n');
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

/** Handlers that throw at once still reject a promise. */
const later = <T,>(fn: () => T) => Promise.resolve().then(fn);
const text = (t: string) => [{ type: 'text' as const, text: t }];
const lines = (n: number, word = 'line') => Array.from({ length: n }, (_, i) => `${word} ${i}`).join('\\n');
const state = (id: string) => host.repos.sessions.require(id).state;
const ready = (id: string) => waitFor(() => state(id) === 'ready' && host.repos.turns.list(id).some((t) => t.endedAt));

async function start(prompt: string) {
  const ws = await host.handlers['workspace.open']({ path: repo });
  const s = await host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text(prompt), permissionProfile: 'ask', bringChanges: false });
  return { ws, s };
}

describe('PL-21 review budget', () => {
  it('measures the unreviewed lines of finished sessions: lockfiles and whitespace are skimmed, reviewed files left out', async () => {
    // 60 lines to read, a 200-line lockfile and a whitespace-only change to skim.
    const { ws, s } = await start(`edit src/a.ts ${lines(60)}\nedit pnpm-lock.yaml ${lines(200, 'dep')}\nedit style.css a {\\n    color: red;\\n}\\n\nsay done`);
    await ready(s.id);
    const view = await host.handlers['reviewBudget.get']({ workspaceId: ws.id });
    expect(view.sessions).toHaveLength(1);
    expect(view.sessions[0]).toMatchObject({ sessionId: s.id, lines: 60, skimLines: 202, files: 3 });
    // (60 + 202 / 20) / 8 = 8.76, rounded up.
    expect(view.minutesWaiting).toBe(9);
    expect(view.state).toBe('within');
    expect(view.settings).toEqual({ mode: 'warn', minutes: 60 });
    expect(view.next).toMatchObject({ sessionId: s.id, reason: 'largest-share' });
    expect(view.rate).toEqual({ linesPerMinute: 8, samples: 0, learnt: false });

    const progress = await host.handlers['sessions.reviewProgress']({ sessionId: s.id });
    const a = progress.files.find((f) => f.path === 'src/a.ts')!;
    await host.handlers['sessions.markReviewed']({ sessionId: s.id, files: [{ path: a.path, fingerprint: a.fingerprint }] });
    // The Review screen reports reading time as the user works, which tells the meter that marks may have changed.
    await host.handlers['reviewBudget.reading']({ sessionId: s.id, seconds: 0, start: false });
    const after = await host.handlers['reviewBudget.get']({ workspaceId: ws.id });
    expect(after.sessions[0]).toMatchObject({ lines: 0, skimLines: 202, files: 2 });
    expect(after.minutesWaiting).toBe(2);
  });

  it('learns the reading rate from time on Review and lines marked reviewed', async () => {
    const { ws, s } = await start(`edit src/a.ts ${lines(60)}\nsay done`);
    await ready(s.id);
    await host.handlers['reviewBudget.reading']({ sessionId: s.id, seconds: 0, start: true });
    const progress = await host.handlers['sessions.reviewProgress']({ sessionId: s.id });
    await host.handlers['sessions.markReviewed']({ sessionId: s.id, files: progress.files.map((f) => ({ path: f.path, fingerprint: f.fingerprint })) });
    await host.handlers['reviewBudget.reading']({ sessionId: s.id, seconds: 120, start: false });
    const view = await host.handlers['reviewBudget.get']({ workspaceId: ws.id });
    // 60 lines in 2 minutes.
    expect(view.rate).toEqual({ linesPerMinute: 30, samples: 1, learnt: true });
  });

  it('Hold makes new sessions wait; Start anyway is audited; follow-ups and other starts are never held; landing frees the rest', async () => {
    await host.handlers['settings.set']({ key: 'reviewBudget', value: { mode: 'hold', minutes: 5 } });
    const { ws, s: a } = await start(`edit src/a.ts ${lines(60)}\nsay done`);
    await ready(a.id);

    const { s: b } = await start('say second');
    expect(b.state).toBe('queued');
    const view = await host.handlers['reviewBudget.get']({ workspaceId: ws.id });
    expect(view.state).toBe('over');
    expect(view.held).toEqual([b.id]);
    const reason = host.repos.events.listOfTypes(b.id, ['session.state_changed'])[0];
    expect(reason).toMatchObject({ to: 'queued', reason: 'Held by the review budget: 8 of 5 min of review waiting' });

    // Start anyway: recorded in the audit log, and the session starts.
    await host.handlers['reviewBudget.startAnyway']({ sessionId: b.id });
    expect(host.repos.audit.list(ws.id).some((e) => e.action === 'reviewBudget.startAnyway' && e.sessionId === b.id)).toBe(true);
    await ready(b.id);
    await expect(later(() => host.handlers['reviewBudget.startAnyway']({ sessionId: b.id }))).rejects.toMatchObject({ code: 'not_held' });

    // A start that is not a new session the user asked for (a workflow step, Sentinel) is never held.
    const direct = await host.sessions.create({ workspaceId: ws.id, agentId: 'fake', prompt: text('say step'), permissionProfile: 'ask', bringChanges: false });
    expect(direct.state).toBe('starting');
    await ready(direct.id);

    const { s: c } = await start('say third');
    expect(c.state).toBe('queued');
    // A follow-up in an existing session is never held.
    await host.handlers['sessions.prompt']({ sessionId: b.id, content: text('say again') });
    await waitFor(() => host.repos.turns.list(b.id).filter((t) => t.endedAt).length === 2);

    // Discarding the session that held the review frees the held one.
    await host.handlers['sessions.discard']({ sessionId: a.id });
    await waitFor(() => state(c.id) !== 'queued');
    expect((await host.handlers['reviewBudget.get']({ workspaceId: ws.id })).held).toEqual([]);
  });

  it('Warn and Off never hold', async () => {
    await host.handlers['settings.set']({ key: 'reviewBudget', value: { mode: 'warn', minutes: 5 } });
    const { ws, s: a } = await start(`edit src/a.ts ${lines(60)}\nsay done`);
    await ready(a.id);
    const { s: b } = await start('say second');
    expect(b.state).toBe('starting');
    expect((await host.handlers['reviewBudget.get']({ workspaceId: ws.id })).state).toBe('over');
    await host.handlers['settings.set']({ key: 'reviewBudget', value: { mode: 'off', minutes: 5 } });
    await expect(later(() => host.handlers['settings.set']({ key: 'reviewBudget', value: { mode: 'hold', minutes: 2 } }))).rejects.toMatchObject({ code: 'invalid_payload' });
    await expect(later(() => host.handlers['settings.set']({ key: 'reviewBudget.rate', value: { linesPerMinute: 1000, samples: 1 } }))).rejects.toMatchObject({ code: 'invalid' });
    await ready(b.id);
    expect((await host.handlers['reviewBudget.get']({ workspaceId: ws.id })).state).toBe('off');
  });
});
