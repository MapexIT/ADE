import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LandedBlame, SessionEventOf } from '@ade/contracts';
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
  root = mkdtempSync(join(tmpdir(), 'ade-landed-blame-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  await git(['config', 'core.autocrlf', 'false'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  writeFileSync(join(repo, 'a.txt'), 'first line from before\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ID });
  host = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
});

afterEach(async () => {
  await host.dispose();
  removeTemp(root);
});

function waitFor<T>(check: () => T | undefined | null | false, timeoutMs = 45_000): Promise<T> {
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
const pending = (sessionId: string) => {
  const list = host.repos.events.list(sessionId);
  const decided = new Set(list.flatMap((e) => (e.type === 'permission.decided' ? [e.requestId] : [])));
  return list.find((e): e is SessionEventOf<'permission.requested'> => e.type === 'permission.requested' && !decided.has(e.requestId)) ?? null;
};

async function session(workspaceId: string, script: string) {
  const s = await host.handlers['sessions.create']({ workspaceId, agentId: 'fake', prompt: text(script), permissionProfile: 'ask', bringChanges: false });
  await waitFor(() => ended(s.id, 1));
  return s;
}

/** Each line as `match:session title:turn:prompt start`, or `match` alone. */
function show(b: LandedBlame): string[] {
  return b.lines.map((l) => {
    if (l.landing === null) return `${l.line} ${l.match}`;
    const landing = b.landings[l.landing]!;
    const o = l.origin === null ? null : landing.origins[l.origin]!;
    return `${l.line} ${l.match}:${landing.sessionTitle}:${o ? o.turnIndex : 'unknown'}:${o?.prompt?.split(' ')[0] ?? '-'}`;
  });
}

const blame = (workspaceId: string, path: string) => host.handlers['landings.blame']({ workspaceId, path });

describe('RV-28 blame after landing, with a real repository and the fake agent', () => {
  it('ties checkout lines to landings by commit, patch-id and line content, and never writes into the repository', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });

    // Session one: two turns, the second after an approval; landed as a commit on the session branch.
    const one = await session(ws.id, 'edit a.txt first line from before\\nalpha from turn one\\n');
    await host.handlers['sessions.prompt']({ sessionId: one.id, content: text('ask npm test\nedit a.txt first line from before\\nalpha from turn one\\nbeta from turn two\\n') });
    const req = await waitFor(() => pending(one.id));
    await host.handlers['sessions.answerPermission']({ sessionId: one.id, requestId: req.requestId, optionId: 'allow-once' });
    await waitFor(() => ended(one.id, 2));
    const branch = host.repos.sessions.require(one.id).branch!;
    await host.handlers['sessions.land']({ sessionId: one.id, mode: 'commit', files: ['a.txt'], message: 'Session one' });
    const kept = host.repos.landingBlame.forWorkspace(ws.id);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ mode: 'commit', sessionId: one.id, agentId: 'fake' });
    expect(kept[0]!.patchId).toMatch(/^[0-9a-f]{40}$/);
    expect(kept[0]!.commits).toContain(kept[0]!.commit);

    // The user moves main on, then cherry-picks the landing commit: a new commit with the same patch.
    writeFileSync(join(repo, 'README.md'), '# Demo\nmore\n');
    await git(['commit', '-q', '-am', 'mine'], { cwd: repo, env: ID });
    await git(['cherry-pick', branch], { cwd: repo, env: ID });
    const picked = await blame(ws.id, 'a.txt');
    const title = picked.landings[0]?.sessionTitle ?? '';
    expect(show(picked)).toEqual(['1 none', `2 patch-id:${title}:0:edit`, `3 patch-id:${title}:1:ask`]);
    const beta = picked.landings[0]!.origins[picked.lines[2]!.origin!]!;
    expect(beta.approval).toBe('Earlier in the turn: Run npm test: Allow once, by you');
    expect(beta.focusKey).toMatch(/^tool:/);
    expect(picked.landings[0]!.sessionKept).toBe(true);

    // Merged as it is (no fast-forward), the landing commit itself is blamed: matched by commit.
    await git(['reset', '-q', '--hard', 'HEAD~1'], { cwd: repo });
    await git(['merge', '-q', '--no-ff', '-m', 'merge', branch], { cwd: repo, env: ID });
    expect(show(await blame(ws.id, 'a.txt'))).toEqual(['1 none', `2 commit:${title}:0:edit`, `3 commit:${title}:1:ask`]);

    // Session two lands as uncommitted changes: matched by content until the user commits it, with a line of their own.
    const two = await session(ws.id, 'edit b.txt gamma from session two\\n}\\n');
    await host.handlers['sessions.land']({ sessionId: two.id, mode: 'apply', files: ['b.txt'] });
    expect(host.repos.landingBlame.forWorkspace(ws.id)[0]).toMatchObject({ mode: 'apply', commit: null, commits: [] });
    const open = await blame(ws.id, 'b.txt');
    const title2 = open.landings[0]?.sessionTitle ?? '';
    expect(show(open)).toEqual([`1 line-content:${title2}:0:edit`, `2 line-content:${title2}:0:edit`]);
    expect(open.lines[0]!.hash).toMatch(/^0+$/);
    writeFileSync(join(repo, 'b.txt'), 'gamma from session two\n}\nmy own line\n');
    await git(['add', 'b.txt'], { cwd: repo });
    await git(['commit', '-q', '-m', 'take b'], { cwd: repo, env: ID });
    expect(show(await blame(ws.id, 'b.txt'))).toEqual([`1 line-content:${title2}:0:edit`, `2 line-content:${title2}:0:edit`, '3 none']);

    // Committed alone, the applied landing is found by its patch-id.
    await git(['reset', '-q', '--hard', 'HEAD~1'], { cwd: repo });
    writeFileSync(join(repo, 'b.txt'), 'gamma from session two\n}\n');
    await git(['add', 'b.txt'], { cwd: repo });
    await git(['commit', '-q', '-m', 'take b alone'], { cwd: repo, env: ID });
    expect(show(await blame(ws.id, 'b.txt'))).toEqual([`1 patch-id:${title2}:0:edit`, `2 patch-id:${title2}:0:edit`]);

    // A file no session touched, and an unknown file.
    expect(show(await blame(ws.id, 'README.md'))).toEqual(['1 none', '2 none']);
    await expect(blame(ws.id, 'nope.txt')).rejects.toThrow(/Git cannot show who wrote nope.txt/);

    // Delete history keeps the landing for blame, without its prompts and approvals.
    host.repos.sessions.deleteEnded(ws.id, [one.id]);
    const after = await blame(ws.id, 'a.txt');
    expect(after.landings[0]).toMatchObject({ sessionKept: false });
    expect(after.landings[0]!.origins.every((o) => o.prompt === null && o.approval === null && o.focusKey === null)).toBe(true);
    expect(show(after)[1]).toMatch(/^2 commit:/);

    // Nothing ADE keeps for blame is in the repository: no notes, and no ref beyond RV-22's landing refs.
    expect((await git(['notes', 'list'], { cwd: repo, okCodes: [1] })).trim()).toBe('');
    const refs = (await git(['for-each-ref', '--format=%(refname)', 'refs/'], { cwd: repo })).split('\n').filter(Boolean);
    expect(refs.filter((r) => r.startsWith('refs/notes/'))).toEqual([]);
  }, 120_000);
});
