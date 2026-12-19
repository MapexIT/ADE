import { describe, expect, it } from 'vitest';
import type { LandAllRepoCheck, SessionEvent } from '@ade/contracts';
import { landAllSummary, landAllVerdict, landedPositions, leftToLand, linkedPromptNote, linkedReposOf, linkProblem, planLinkedWorktrees, type LinkCandidate, type LinkStart } from '../src/linked.ts';

const ws = (id: string, extra: Partial<LinkCandidate> = {}): LinkCandidate => ({ id, name: id.toUpperCase(), rootPath: `/repos/${id}`, remote: false, ...extra });
const known = new Map([ws('own'), ws('api'), ws('web'), ws('lib'), ws('cli'), ws('far', { remote: true }), ws('gone', { missing: true }), ws('twin', { rootPath: '/repos/api' })].map((w) => [w.id, w]));
const start = (extra: Partial<LinkStart> = {}): LinkStart => ({ primaryId: 'own', primaryRemote: false, inPlace: false, fenced: false, isolated: false, ...extra });

describe('ST-12 linkProblem', () => {
  it('accepts no links and up to three distinct local repositories', () => {
    expect(linkProblem([], known, start())).toBeNull();
    expect(linkProblem([], known, start({ inPlace: true, primaryRemote: true }))).toBeNull();
    expect(linkProblem(['api'], known, start())).toBeNull();
    expect(linkProblem(['api', 'web', 'lib'], known, start())).toBeNull();
  });

  it('refuses more than three, duplicates and the own repository', () => {
    expect(linkProblem(['api', 'web', 'lib', 'cli'], known, start())).toBe('A session can link at most 3 repositories.');
    expect(linkProblem(['api', 'api'], known, start())).toBe('A repository is linked twice.');
    expect(linkProblem(['own'], known, start())).toMatch(/own repository cannot also be linked/);
  });

  it('refuses remote, missing, unknown and same-folder repositories', () => {
    expect(linkProblem(['far'], known, start())).toBe('FAR: Remote workspaces cannot be linked in this version.');
    expect(linkProblem(['gone'], known, start())).toBe('GONE: its folder is missing.');
    expect(linkProblem(['nope'], known, start())).toMatch(/not an open workspace/);
    expect(linkProblem(['api', 'twin'], known, start())).toBe('TWIN is the same folder as another repository of this session.');
  });

  it('refuses sessions that are not a plain worktree session', () => {
    expect(linkProblem(['api'], known, start({ primaryRemote: true }))).toMatch(/remote workspace/);
    expect(linkProblem(['api'], known, start({ inPlace: true }))).toMatch(/in your checkout/);
    expect(linkProblem(['api'], known, start({ isolated: true }))).toMatch(/isolated copy/);
    expect(linkProblem(['api'], known, start({ fenced: true }))).toMatch(/fence covers one repository/);
  });
});

describe('ST-12 planLinkedWorktrees', () => {
  const join = (...p: string[]) => p.join('/');
  it('uses the session branch and each workspace’s worktrees folder, numbered in order', () => {
    const plan = planLinkedWorktrees(
      'agent/fix-login-ab12cd',
      [
        { workspaceId: 'api', name: 'API', rootPath: '/repos/api', baseCommit: 'a1', worktreesDir: '/wt/api-123' },
        { workspaceId: 'web', name: 'WEB', rootPath: '/repos/web', baseCommit: 'b2', worktreesDir: '/wt/web-456' },
      ],
      join,
    );
    expect(plan).toEqual([
      { position: 1, workspaceId: 'api', name: 'API', rootPath: '/repos/api', baseCommit: 'a1', branch: 'agent/fix-login-ab12cd', worktreePath: '/wt/api-123/fix-login-ab12cd' },
      { position: 2, workspaceId: 'web', name: 'WEB', rootPath: '/repos/web', baseCommit: 'b2', branch: 'agent/fix-login-ab12cd', worktreePath: '/wt/web-456/fix-login-ab12cd' },
    ]);
  });

  it('keeps at most three and a branch without the agent/ prefix whole', () => {
    const many = ['a', 'b', 'c', 'd'].map((id) => ({ workspaceId: id, name: id, rootPath: `/r/${id}`, baseCommit: 'x', worktreesDir: `/wt/${id}` }));
    const plan = planLinkedWorktrees('feature', many, join);
    expect(plan).toHaveLength(3);
    expect(plan[2]!.worktreePath).toBe('/wt/c/feature');
  });
});

describe('ST-12 events', () => {
  const base = { sessionId: 's', seq: 0, ts: '2026-12-01T10:00:00.000Z' };
  const repo = { position: 1, workspaceId: 'api', name: 'API', rootPath: '/r/api', baseCommit: 'a', branch: 'agent/x', worktreePath: '/wt/x' };
  const events: SessionEvent[] = [
    { ...base, seq: 1, type: 'links.set', repos: [repo] },
    { ...base, seq: 2, ts: '2026-12-01T11:00:00.000Z', type: 'link.landed', position: 1, name: 'API', mode: 'commit', files: ['a.ts'], how: null, commit: 'c1' },
    { ...base, seq: 3, ts: '2026-12-01T12:00:00.000Z', type: 'link.landed', position: 1, name: 'API', mode: 'apply', files: ['a.ts'], how: 'clean', commit: null },
  ];
  it('reads the linked repositories and the first landing of each', () => {
    expect(linkedReposOf(events)).toEqual([repo]);
    expect(linkedReposOf([])).toEqual([]);
    expect(landedPositions(events)).toEqual(new Map([[1, { mode: 'commit', at: '2026-12-01T11:00:00.000Z', commit: 'c1' }]]));
  });

  it('leaves only repositories with changes that have not landed', () => {
    expect(leftToLand([{ position: 0, files: 2, landed: true }, { position: 1, files: 0, landed: false }, { position: 2, files: 3, landed: false }])).toEqual([2]);
    expect(leftToLand([{ position: 0, files: 2, landed: true }])).toEqual([]);
  });
});

describe('ST-12 land all', () => {
  const check = (position: number, name: string, extra: Partial<LandAllRepoCheck> = {}): LandAllRepoCheck => ({ position, name, files: 2, alreadyLanded: false, problem: null, ...extra });

  it('goes ahead only when every repository left to land passes', () => {
    const v = landAllVerdict([check(0, 'app'), check(1, 'api', { files: 1 }), check(2, 'docs', { files: 0, problem: 'The checkout has uncommitted changes.' }), check(3, 'lib', { alreadyLanded: true, problem: 'x' })]);
    expect(v.ok).toBe(true);
    expect(v.summary).toBe('Every check passed. 3 files in 2 repositories (app and api) will land.');
    expect(landAllVerdict([check(1, 'api', { files: 1 })]).summary).toBe('Every check passed. 1 file in api will land.');
  });

  it('names every blocked repository and its reason', () => {
    const v = landAllVerdict([check(0, 'app'), check(1, 'api', { problem: 'The checkout has uncommitted changes.' }), check(2, 'web', { problem: 'Conflicts in src/a.ts' })]);
    expect(v.ok).toBe(false);
    expect(v.summary).toBe('Nothing lands: api (The checkout has uncommitted changes); web (Conflicts in src/a.ts).');
  });

  it('says when nothing is left', () => {
    const v = landAllVerdict([check(0, 'app', { alreadyLanded: true }), check(1, 'api', { files: 0 })]);
    expect(v).toMatchObject({ ok: false, summary: 'Nothing is left to land in any repository.' });
  });

  it('summarises what landed and what did not', () => {
    expect(landAllSummary([{ position: 0, name: 'app' }, { position: 1, name: 'api' }], [])).toBe('Landed app and api.');
    expect(landAllSummary([{ position: 0, name: 'app' }], [{ position: 1, name: 'api', reason: 'Git refused the patch.' }, { position: 2, name: 'web', reason: 'Not tried after api failed.' }])).toBe(
      'Landed app. Not landed: api (Git refused the patch); web (Not tried after api failed).',
    );
    expect(landAllSummary([], [{ position: 0, name: 'app', reason: 'Busy' }])).toBe('Nothing landed. Not landed: app (Busy).');
    expect(landAllSummary([], [])).toBe('Nothing landed.');
  });
});

describe('ST-12 linkedPromptNote', () => {
  it('names each folder and the own repository', () => {
    expect(linkedPromptNote('/wt/app/x', [{ name: 'api', worktreePath: '/wt/api/x' }])).toBe(
      'This session also works in linked repositories. Each is a Git worktree on the same branch as this one; read and change files there as the task needs:\n- api: /wt/api/x\nYour own repository is /wt/app/x.',
    );
  });
});
