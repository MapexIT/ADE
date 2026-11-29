import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionState } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-scorecard-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo });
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

const state = (id: string): SessionState => host.repos.sessions.require(id).state;
const text = (t: string) => [{ type: 'text' as const, text: t }];

describe('HI-14 scorecard over the host', () => {
  it('folds a landed and a discarded session, counts a reject note, and refreshes after a new event', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const create = (prompt: string, title: string) =>
      host.handlers['sessions.create']({ workspaceId: ws.id, agentId: 'fake', prompt: text(prompt), title, permissionProfile: 'ask', bringChanges: false });

    // Session A edits packages/git and is landed.
    const a = await create('edit packages/git/src/a.txt one', 'Session A');
    await waitFor(() => state(a.id) === 'ready');
    await host.handlers['sessions.land']({ sessionId: a.id, mode: 'apply', files: ['packages/git/src/a.txt'] });

    // Session B asks to run a command, the user rejects it with a note, and it is discarded.
    const b = await create('ask npm test\nedit docs/b.txt two', 'Session B');
    await waitFor(() => state(b.id) === 'waiting-on-user');
    const req = host.repos.events.list(b.id).find((e) => e.type === 'permission.requested');
    if (req?.type !== 'permission.requested') throw new Error('no request');
    const reject = req.options.find((o) => o.kind === 'reject_once')!;
    await host.handlers['sessions.answerPermission']({ sessionId: b.id, requestId: req.requestId, optionId: reject.optionId, note: 'Do not run the tests yet' });
    // The note goes to the agent as the next turn.
    await waitFor(() => state(b.id) === 'ready' && host.repos.events.list(b.id).some((e) => e.type === 'user.message' && e.origin === 'reject-note'));
    await waitFor(() => state(b.id) === 'ready' && host.repos.turns.list(b.id).every((t) => t.endedAt));
    await host.handlers['sessions.discard']({ sessionId: b.id });

    const card = await host.handlers['scorecard.get']({ workspaceId: ws.id, days: 30 });
    expect(card.rows).toHaveLength(1);
    expect(card.rows[0]).toMatchObject({ agentId: 'fake', sessions: 2, landed: { n: 1, of: 2 }, few: true, undone: 0, loops: 0, costSessions: 0 });
    expect(card.rows[0]!.corrections).toBe(0.5);
    // One request over three turns (A: 1, B: 2, the note being the second).
    expect(card.rows[0]!.askedPerTurn).toBeCloseTo(1 / 3);
    const byId = Object.fromEntries(card.sessions.map((s) => [s.title, s]));
    expect(byId['Session A']).toMatchObject({ outcome: 'landed', areas: ['packages/git'], corrections: 0, asked: 0 });
    expect(byId['Session B']).toMatchObject({ outcome: 'discarded', areas: ['docs'], corrections: 1, asked: 1 });
    expect(card.cells).toEqual(
      expect.arrayContaining([
        { agentId: 'fake', area: 'packages/git', landed: { n: 1, of: 1 }, sessionIds: [a.id] },
        { agentId: 'fake', area: 'docs', landed: { n: 0, of: 1 }, sessionIds: [b.id] },
      ]),
    );
    expect(card.steering).toEqual([b.id]);

    // Cached until something is stored; a new session shows at once.
    expect(await host.handlers['scorecard.get']({ workspaceId: ws.id, days: 30 })).toBe(card);
    const c = await create('say hello', 'Session C');
    await waitFor(() => state(c.id) === 'ready');
    const next = await host.handlers['scorecard.get']({ workspaceId: ws.id, days: null });
    expect(next.rows[0]).toMatchObject({ sessions: 3, landed: { n: 1, of: 2 } });
    expect(next.sessions.find((s) => s.id === c.id)?.outcome).toBe('open');

    // Deleted history leaves the scorecard (HI-13).
    await host.handlers['sessions.deleteEnded']({ workspaceId: ws.id, sessionIds: [b.id] });
    const after = await host.handlers['scorecard.get']({ workspaceId: ws.id, days: null });
    expect(after.sessions.map((s) => s.title).sort()).toEqual(['Session A', 'Session C']);
  });
});
