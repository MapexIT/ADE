import { describe, expect, it } from 'vitest';
import type { Session, SessionState } from '@ade/contracts';
import {
  assignMark,
  baseSessionName,
  clipName,
  distinctNames,
  liveMarks,
  MARK_COMBOS,
  monogram,
  resolveIdentities,
  sendGuard,
  SEND_GUARD_MS,
  type Mark,
} from '../src/index.ts';

const key = (m: Mark) => `${m.shape}/${m.fill}`;

function session(id: string, over: Partial<Session> = {}): Session {
  return {
    id,
    workspaceId: 'w',
    agentId: 'fake',
    title: 'Fix login',
    state: 'working',
    baseCommit: null,
    branch: `agent/${id}`,
    worktreePath: null,
    permissionProfile: 'ask',
    sandboxState: 'not-sandboxed',
    containment: 'none',
    inPlace: false,
    compareGroup: null,
    benchRunId: null,
    agentSessionId: null,
    workItemRef: null,
    createdAt: `2026-01-01T00:00:0${id.length}Z`,
    endedAt: null,
    ...over,
  };
}

describe('assignMark', () => {
  it('offers 24 different marks', () => {
    expect(new Set(MARK_COMBOS.map(key)).size).toBe(24);
  });

  it('never repeats a shape and fill pair while one is free', () => {
    const taken: Mark[] = [];
    for (let i = 0; i < 24; i++) {
      const m = assignMark(taken, `session-${i}`);
      expect(taken.map(key)).not.toContain(key(m));
      taken.push(m);
    }
    expect(new Set(taken.map(key)).size).toBe(24);
  });

  it('gives the first eight sessions eight different shapes', () => {
    const taken: Mark[] = [];
    for (let i = 0; i < 8; i++) taken.push(assignMark(taken, `s${i}`));
    expect(new Set(taken.map((m) => m.shape)).size).toBe(8);
  });

  it('reuses the least used pair once all are taken', () => {
    const taken = [...MARK_COMBOS, ...MARK_COMBOS.slice(0, 23)];
    expect(key(assignMark(taken, 'x'))).toBe(key(MARK_COMBOS[23]!));
  });

  it('is stable for the same inputs, so a restart gives the same answer', () => {
    const taken = [assignMark([], 'a')];
    expect(assignMark(taken, 'b')).toEqual(assignMark([...taken], 'b'));
  });

  it('only counts live sessions of the same workspace', () => {
    const a = session('a', { identity: { shape: 'star', fill: 'solid', name: null } });
    const b = session('b', { identity: { shape: 'circle', fill: 'solid', name: null }, state: 'landed' });
    const c = session('c', { identity: { shape: 'square', fill: 'solid', name: null }, workspaceId: 'other' });
    expect(liveMarks([a, b, c], 'w').map(key)).toEqual(['star/solid']);
    expect(liveMarks([a, b, c], 'w', 'a')).toEqual([]);
  });
});

describe('monogram', () => {
  it('takes the first letters of the first two words', () => {
    expect(monogram('Fix login redirect')).toBe('FL');
  });
  it('skips a leading work item reference', () => {
    expect(monogram('sc-1234 Fix login')).toBe('FL');
    expect(monogram('#12 add tests')).toBe('AT');
  });
  it('uses two letters of a single word', () => {
    expect(monogram('refactor')).toBe('RE');
  });
  it('handles empty and non-Latin names', () => {
    expect(monogram('')).toBe('S');
    expect(monogram('écrire tests')).toBe('ÉT');
  });
});

describe('session names', () => {
  it('puts the work item first', () => {
    expect(baseSessionName(session('a', { workItemRef: 'sc-1234', title: 'Fix login' }))).toBe('sc-1234 Fix login');
    expect(baseSessionName(session('a', { workItemRef: 'owner/repo#12', title: 'Fix login' }))).toBe('#12 Fix login');
    expect(baseSessionName(session('a', { workItemRef: 'sc-1234', title: 'sc-1234 Fix login' }))).toBe('sc-1234 Fix login');
  });
  it('falls back to the branch when there is no title', () => {
    expect(baseSessionName(session('a', { title: '', branch: 'agent/fix-login-1a2b3c' }))).toBe('fix-login-1a2b3c');
  });
  it('uses the name the user gave', () => {
    expect(baseSessionName(session('a', { identity: { shape: 'star', fill: 'half', name: 'Login work' } }))).toBe('Login work');
  });
  it('clips long names at a word', () => {
    expect(clipName('one two three four five six seven eight nine ten eleven twelve', 20)).toBe('one two three four…');
  });

  it('numbers live sessions that would show the same name, oldest first', () => {
    const names = distinctNames([session('aaa'), session('a'), session('aa')]);
    expect(names.get('a')).toBe('Fix login');
    expect(names.get('aa')).toBe('Fix login (2)');
    expect(names.get('aaa')).toBe('Fix login (3)');
  });

  it('leaves ended sessions out of the numbering', () => {
    const states: SessionState[] = ['landed', 'ready'];
    const names = distinctNames(states.map((state, i) => session('x'.repeat(i + 1), { state })));
    expect([...names.values()]).toEqual(['Fix login', 'Fix login']);
  });

  it('a rename that collides is numbered too, and keeps the mark', () => {
    const a = session('a', { title: 'Login work', identity: { shape: 'star', fill: 'solid', name: null } });
    const b = session('bb', { identity: { shape: 'plus', fill: 'outline', name: 'login work' } });
    const ids = resolveIdentities([a, b]);
    expect(ids.get('bb')).toMatchObject({ name: 'login work (2)', shape: 'plus', fill: 'outline', monogram: 'LW', custom: true });
    expect(ids.get('a')).toMatchObject({ name: 'Login work', custom: false });
  });

  it('gives a session without a stored mark a fixed one', () => {
    const s = session('legacy');
    expect(resolveIdentities([s]).get('legacy')).toEqual(resolveIdentities([s]).get('legacy'));
  });
});

describe('sendGuard', () => {
  const base = { enabled: true, now: 10_000, switchedAt: null, draftSessionId: null, sessionId: 'a' };
  it('sends at once normally', () => {
    expect(sendGuard(base)).toBeNull();
  });
  it('asks within two seconds of a switch', () => {
    expect(sendGuard({ ...base, switchedAt: 10_000 - SEND_GUARD_MS + 1 })).toBe('just-switched');
    expect(sendGuard({ ...base, switchedAt: 10_000 - SEND_GUARD_MS })).toBeNull();
  });
  it('asks when the draft was started in another session, however long ago', () => {
    expect(sendGuard({ ...base, draftSessionId: 'b', switchedAt: 0 })).toBe('draft-from-another-session');
    expect(sendGuard({ ...base, draftSessionId: 'a' })).toBeNull();
  });
  it('never asks when switched off', () => {
    expect(sendGuard({ ...base, enabled: false, draftSessionId: 'b', switchedAt: 9_999 })).toBeNull();
  });
});
