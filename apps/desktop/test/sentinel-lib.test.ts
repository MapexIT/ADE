import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/renderer/src/lib/bridge.ts', () => ({ host: { call: vi.fn(), on: vi.fn(() => () => undefined) } }));
const { listInput, matching, onSentinel, pushBlocked, sentinelAttention, sessionLine, START, stepOf, trailOf } = await import('../src/renderer/src/lib/sentinel.ts');

const github = { ...START, source: 'github' as const };
const session = (state: string, live = true) => ({ id: 's', title: 'S', state, live });
const pull = { headRef: 'f', headSha: 'a', baseRef: 'main', fork: false, ci: 'none' as const, conflict: false };

describe('CO-17 the picker and the cards', () => {
  it('sends to GitHub the merge of a watched pull request and of one a Sentinel session opened', () => {
    const watches = [{ url: 'https://github.com/a/b/pull/1' }] as Parameters<typeof onSentinel>[0]['watches'];
    expect(onSentinel({ watches, pulls: [] }, 'https://github.com/A/b/pull/1/')).toBe(true);
    expect(onSentinel({ watches, pulls: ['https://github.com/a/b/pull/2'] }, 'https://github.com/a/b/pull/2')).toBe(true);
    expect(onSentinel({ watches: null, pulls: [] }, 'https://github.com/a/b/pull/3')).toBe(false);
  });

  it('asks platform, kind, place and item on GitHub, and goes straight to the stories on Shortcut', () => {
    const repo = { ...github, kind: 'pull' as const, place: { id: 'a/b', name: 'a/b' } };
    expect([START, github, { ...github, kind: 'issue' as const }, repo, { ...START, source: 'shortcut' as const }].map(stepOf)).toEqual(['source', 'kind', 'place', 'item', 'item']);
    expect(listInput(repo)).toEqual({ from: 'repo', repo: 'a/b', kind: 'pull' });
    expect(listInput({ ...github, kind: 'project', place: { id: 'P1', name: 'Board' } })).toEqual({ from: 'project', projectId: 'P1' });
    expect(listInput(github)).toBeNull();
    expect(trailOf(repo).map((t) => [t.label, stepOf(t.path)])).toEqual([['GitHub', 'kind'], ['Pull requests', 'place'], ['a/b', 'item']]);
  });
  it('filters by every word', () => {
    expect(matching(['Login page', 'Logout'], 'log page', (x) => x)).toEqual(['Login page']);
  });
  it('counts items that need the user', () => {
    expect(sentinelAttention([{ held: [], problem: null, stopping: null }, { held: [], problem: 'x', stopping: null }, { held: [], problem: null, stopping: { waits: 'changes' } }, { held: [], problem: null, stopping: { waits: null } }])).toBe(2);
    expect(sentinelAttention(null)).toBe(0);
  });
  it('says what the session does and why a push is not possible', () => {
    expect(sessionLine({ session: null, stopping: null })).toContain('No session yet');
    expect(sessionLine({ session: session('landed', false), stopping: null })).toContain('has ended');
    expect(sessionLine({ session: session('working'), stopping: { waits: null } })).toContain('finishes its task, then the session ends');
    expect(sessionLine({ session: session('ready'), stopping: { waits: 'changes' } })).toContain('then end the session');
    expect(pushBlocked({ kind: 'pull', pull, session: session('ready') })).toBeNull();
    expect(pushBlocked({ kind: 'pull', pull: { ...pull, fork: true }, session: session('ready') })).toContain('fork');
    expect(pushBlocked({ kind: 'pull', pull, session: session('working') })).toContain('Wait');
  });
});
