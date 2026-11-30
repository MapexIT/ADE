import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionEvent, SessionEventOf } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { BRIEF_INTRO } from '@ade/session-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;

const ID = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-context-'));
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

describe('WA-13 context gauge with the fake agent', () => {
  it('measures each turn, warns once and reports one compaction', async () => {
    const notes: string[] = [];
    host.bus.on('notify', (n) => notes.push(n.title));
    const s = await start('usage 50000 200000');
    await waitFor(() => endedTurns(s.id) === 1 && state(s.id) === 'ready');
    await turn(s.id, 'usage 170000 200000');
    await turn(s.id, 'usage 40000 200000');
    await waitFor(() => ofType(s.id, 'context.measured').length >= 3);

    const measured = ofType(s.id, 'context.measured');
    expect(measured.map((m) => m.used)).toEqual(expect.arrayContaining([50_000, 170_000, 40_000]));
    expect(measured.every((m) => m.size === 200_000 && m.turnId)).toBe(true);
    expect(ofType(s.id, 'context.warned')).toHaveLength(1);
    expect(ofType(s.id, 'context.warned')[0]).toMatchObject({ percent: 85, used: 170_000 });
    expect(ofType(s.id, 'context.compacted')).toHaveLength(1);
    expect(ofType(s.id, 'context.compacted')[0]).toMatchObject({ before: 170_000, after: 40_000, size: 200_000 });
    // The turn end stores the context numbers, and the header's usage keeps them apart from token counts.
    expect(ofType(s.id, 'turn.ended').at(-1)?.usage).toMatchObject({ contextUsed: 40_000, contextSize: 200_000, inputTokens: null });
    // Desktop notifications for "nearly full" are off unless switched on; no inbox item either.
    expect(notes).not.toContain('A session is nearly out of context');
    expect((await host.handlers['inbox.list']({})).some((i) => i.sessionId === s.id)).toBe(false);

    const view = await host.handlers['context.get']({ sessionId: s.id });
    expect(view).toMatchObject({ reported: true, used: 40_000, size: 200_000, percent: 20, nearlyFull: false });
    expect(view.perTurn.map((t) => t.used)).toEqual([50_000, 170_000, 40_000]);
    expect(view.forecastTurns).toBeNull(); // not growing

    const seq = view.compactions[0]!.seq;
    await host.handlers['context.dismissCompaction']({ sessionId: s.id, seq });
    expect((await host.handlers['context.get']({ sessionId: s.id })).compactions[0]!.dismissed).toBe(true);
  });

  it('sends a desktop notification when switched on, and lists nearly full sessions', async () => {
    await host.handlers['settings.set']({ key: 'context', value: { warnAt: 60, notify: true } });
    const notes: string[] = [];
    host.bus.on('notify', (n) => notes.push(n.title));
    const s = await start('usage 130000 200000');
    await waitFor(() => ofType(s.id, 'context.warned').length === 1 && state(s.id) === 'ready');
    expect(notes.filter((t) => t === 'A session is nearly out of context')).toHaveLength(1);
    const list = await host.handlers['context.nearlyFull']({ workspaceId: s.workspaceId });
    expect(list).toEqual([{ sessionId: s.id, percent: 65 }]);
  });

  it('says not reported for an agent that sends no usage', async () => {
    const s = await start('say Hello.');
    await waitFor(() => endedTurns(s.id) === 1 && state(s.id) === 'ready');
    const view = await host.handlers['context.get']({ sessionId: s.id });
    expect(view).toMatchObject({ reported: false, percent: null, used: null });
    expect(ofType(s.id, 'context.measured')).toHaveLength(0);
  });

  it('starts a fresh conversation in the same worktree and sends the brief as a user message', async () => {
    const s = await start('edit notes.md First notes\nusage 170000 200000\nsay Wrote the notes.');
    await waitFor(() => endedTurns(s.id) === 1 && state(s.id) === 'ready');
    const before = host.repos.sessions.get(s.id)!;
    const preview = await host.handlers['context.briefPreview']({ sessionId: s.id, sections: ['first-prompt', 'changed-files', 'last-message'] });
    expect(preview.text.startsWith(BRIEF_INTRO)).toBe(true);
    expect(preview.text).toContain('- notes.md (+1 -0)');
    expect(preview.text).toContain('> Wrote the notes.');
    expect(preview.available).toEqual(expect.arrayContaining(['first-prompt', 'changed-files', 'last-message']));
    expect(preview.estimatedTokens).toBe(Math.ceil(preview.text.length / 4));

    const brief = `${preview.text}\nusage 4000 200000`;
    await host.handlers['context.freshStart']({ sessionId: s.id, text: brief, sections: ['first-prompt', 'changed-files', 'last-message'] });
    await waitFor(() => endedTurns(s.id) === 2 && state(s.id) === 'ready');

    const after = host.repos.sessions.get(s.id)!;
    expect(after.agentSessionId).toBeTruthy();
    expect(after.agentSessionId).not.toBe(before.agentSessionId);
    expect(after.worktreePath).toBe(before.worktreePath);
    expect(after.branch).toBe(before.branch);
    expect(after.agentId).toBe('fake');

    const fresh = ofType(s.id, 'context.fresh_start');
    expect(fresh).toHaveLength(1);
    expect(fresh[0]).toMatchObject({ fromAgentSessionId: before.agentSessionId, toAgentSessionId: after.agentSessionId, usedBefore: 170_000, sizeBefore: 200_000, briefChars: brief.length });
    const sent = ofType(s.id, 'user.message').at(-1)!;
    expect(sent.origin).toBe('fresh-start');
    expect(sent.content).toEqual(text(brief));
    // Checkpoints carry on: the new conversation's turn is the session's second.
    expect(ofType(s.id, 'turn.started').map((t) => t.index)).toEqual([0, 1]);
    expect(ofType(s.id, 'checkpoint.created').length).toBe(4);
    // The fill after the fresh start is not a compaction, and the earlier warning is not repeated.
    await waitFor(() => ofType(s.id, 'context.measured').some((m) => m.used === 4_000));
    const view = await host.handlers['context.get']({ sessionId: s.id });
    expect(view).toMatchObject({ used: 4_000, percent: 2, freshStarts: 1 });
    expect(ofType(s.id, 'context.compacted')).toHaveLength(0);
    expect(host.repos.audit.list(s.workspaceId).some((a) => a.action === 'session.fresh_start')).toBe(true);
  });

  it('is refused while the agent is working', async () => {
    const s = await start('hang');
    await waitFor(() => state(s.id) === 'working');
    await expect(host.handlers['context.freshStart']({ sessionId: s.id, text: 'Carry on.', sections: [] })).rejects.toMatchObject({ code: 'busy' });
    await host.handlers['sessions.cancel']({ sessionId: s.id });
  });

  it('builds a reminder from the corrections in this session', async () => {
    const s = await start('say Starting.');
    await waitFor(() => endedTurns(s.id) === 1 && state(s.id) === 'ready');
    const before = endedTurns(s.id);
    await host.handlers['sessions.interrupt']({ sessionId: s.id, content: text('Never edit the lockfile') });
    await waitFor(() => endedTurns(s.id) > before && state(s.id) === 'ready');
    const { text: reminder } = await host.handlers['context.reminderPreview']({ sessionId: s.id });
    expect(reminder).toContain('- Never edit the lockfile');
    expect(reminder).not.toContain('Starting');
  });
});
