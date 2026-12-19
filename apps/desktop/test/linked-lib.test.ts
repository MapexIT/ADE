import { describe, expect, it } from 'vitest';
import type { LinkedView, Workspace } from '@ade/contracts';
import { linkBlockedReason, linkedChipLabel, linkedDirectoriesText, linkedRepoState, linkOptions } from '../src/renderer/src/lib/linked.ts';

const ws = (id: string, extra: Partial<Workspace> = {}): Workspace => ({ id, name: id, rootPath: `/r/${id}`, createdAt: '', lastOpenedAt: '', remote: null, ...extra });

describe('ST-12 link options', () => {
  const all = [ws('own'), ws('web'), ws('api'), ws('far', { remote: { host: 'box', path: '/srv/far' } }), ws('gone', { missing: true })];

  it('offers local workspaces other than the own and the chosen, pickable first', () => {
    expect(linkOptions(all, 'own', ['web']).map((o) => [o.id, o.reason])).toEqual([
      ['api', null],
      ['far', 'Remote workspaces cannot be linked in this version.'],
      ['gone', 'Its folder is missing.'],
    ]);
    expect(linkOptions(all, 'own', []).find((o) => o.id === 'far')!.rootPath).toBe('box:/srv/far');
  });

  it('says when three are chosen', () => {
    expect(linkOptions([...all, ws('a'), ws('b'), ws('c')], 'own', ['a', 'b', 'c']).find((o) => o.id === 'api')?.reason).toBe('At most 3 linked repositories.');
  });

  it('blocks linking where the host refuses it', () => {
    const base = { mode: 'agent', inPlace: false, remote: false, fenced: false, continued: false };
    expect(linkBlockedReason(base)).toBeNull();
    expect(linkBlockedReason({ ...base, mode: 'compare' })).toMatch(/one agent/);
    expect(linkBlockedReason({ ...base, remote: true })).toMatch(/remote workspace/);
    expect(linkBlockedReason({ ...base, inPlace: true })).toMatch(/your checkout/);
    expect(linkBlockedReason({ ...base, fenced: true })).toMatch(/fence/);
  });
});

describe('ST-12 linked view text', () => {
  const repo = (position: number, name: string, extra: Partial<LinkedView['repos'][number]> = {}) => ({ position, workspaceId: name, name, rootPath: `/r/${name}`, branch: 'agent/x', worktreePath: `/wt/${name}`, landed: null, missing: false, ...extra });
  const view: LinkedView = { repos: [repo(0, 'app'), repo(1, 'api'), repo(2, 'web')], directories: 'prompt' };

  it('labels the chip and says honestly how the agent was told', () => {
    expect(linkedChipLabel(view)).toBe('Linked: api, web');
    expect(linkedDirectoriesText(view)).toBe('Linked folders passed in the prompt, not enforced by the agent');
    expect(linkedDirectoriesText({ ...view, directories: 'agent' })).toBe('Linked folders passed to the agent as extra workspace roots');
    expect(linkedDirectoriesText({ ...view, directories: null })).toBeNull();
  });

  it('names each repository’s state', () => {
    expect(linkedRepoState(repo(1, 'api'))).toBe('Not landed');
    expect(linkedRepoState(repo(1, 'api', { landed: { mode: 'apply', at: '' } }))).toBe('Landed: applied');
    expect(linkedRepoState(repo(1, 'api', { landed: { mode: 'commit', at: '' } }))).toBe('Landed: committed');
    expect(linkedRepoState(repo(1, 'api', { missing: true }))).toBe('Worktree missing');
  });
});
