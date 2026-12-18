import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_GITHUB_CHECK_MINUTES, GITHUB_CHECK_SETTING, parseSetting, readGitHubCheckMinutes } from '@ade/contracts';
import { CredentialCache, type Runner } from '../src/host/connectors.ts';
import { checksOf, fromPulseQuery, pulseChanges, PULSE_FORGET_MS, PULSE_MEMORY_LIMIT, PULSE_QUERY, type PullPulse, type PulseMemory } from '../src/host/pull-pulse.ts';
import { REVIEW_POLL_MS, ReviewRequestWatch } from '../src/host/review-requests.ts';

const url = (n: number) => `https://github.com/acme/web/pull/${n}`;
const pulse = (n: number, state: PullPulse['state'], checks: PullPulse['checks'] = null): PullPulse => ({ url: url(n), number: n, title: `Change ${n}`, state, checks });

const memory = () => {
  const store = new Map<string, unknown>();
  return {
    get<T>(k: string, fallback: T): T {
      return store.has(k) ? (store.get(k) as T) : fallback;
    },
    set(k: string, v: unknown) {
      store.set(k, v);
    },
  };
};

/** A GraphQL answer to `PULSE_QUERY`. */
const answer = (open: { n: number; checks?: string | null }[], done: { n: number; state: 'MERGED' | 'CLOSED' }[]) => ({
  data: {
    viewer: {
      open: { nodes: open.map((o) => ({ number: o.n, title: `Change ${o.n}`, url: url(o.n), state: 'OPEN', commits: { nodes: [{ commit: { statusCheckRollup: o.checks === null ? null : { state: o.checks ?? 'SUCCESS' } } }] } })) },
      done: { nodes: done.map((d) => ({ number: d.n, title: `Change ${d.n}`, url: url(d.n), state: d.state })) },
    },
  },
});

describe('AP-16: changes to your own pull requests', () => {
  it('reads GitHub check states and the query answer, leaving out what GitHub would not give', () => {
    expect([checksOf('SUCCESS'), checksOf('FAILURE'), checksOf('ERROR'), checksOf('PENDING'), checksOf('EXPECTED'), checksOf(undefined)]).toEqual(['pass', 'fail', 'fail', 'running', 'running', null]);
    expect(fromPulseQuery(answer([{ n: 1, checks: 'PENDING' }, { n: 2, checks: null }], [{ n: 3, state: 'MERGED' }]))).toEqual({ pulls: [pulse(1, 'open', 'running'), pulse(2, 'open'), pulse(3, 'merged')], complete: true });
    // Without the finished (or the open) list, the answer is not the whole truth.
    expect(fromPulseQuery({ data: { viewer: { open: { nodes: [] }, done: null } } })).toEqual({ pulls: [], complete: false });
    expect(fromPulseQuery({ errors: [{ message: 'no' }] })).toBeNull();
    expect(fromPulseQuery([])).toBeNull();
  });

  it('says merged, closed, checks failed and checks passed again, and nothing on the first check', () => {
    expect(pulseChanges(null, [pulse(1, 'open', 'fail')]).notices).toEqual([]);
    const before = pulseChanges(null, [pulse(1, 'open', 'running'), pulse(2, 'open', 'pass'), pulse(3, 'open'), pulse(4, 'open', 'fail'), pulse(5, 'open', 'pass')]).memory;
    const { notices, memory: after } = pulseChanges(before, [pulse(1, 'open', 'fail'), pulse(2, 'merged'), pulse(3, 'closed'), pulse(4, 'open', 'pass'), pulse(5, 'open', 'running'), pulse(6, 'merged')]);
    expect(notices.map((n) => [n.title, n.body])).toEqual([
      ['Checks failed on your pull request', '#1 Change 1 (acme/web)'],
      ['Your pull request was merged', '#2 Change 2 (acme/web)'],
      ['Your pull request was closed without merging', '#3 Change 3 (acme/web)'],
      ['Checks passed on your pull request', '#4 Change 4 (acme/web)'],
    ]);
    // Asked again with nothing new: quiet. A finished one that is gone is forgotten; an open one left out is kept.
    expect(pulseChanges(after, [pulse(1, 'open', 'fail'), pulse(2, 'merged')]).notices).toEqual([]);
    expect(Object.keys(pulseChanges(after, [pulse(1, 'open', 'fail')]).memory)).toEqual([url(1), url(4), url(5)]);
  });

  it('still says a merge of an open pull request that fell out of the newest, and forgets it after 30 days or past the limit', () => {
    const t = Date.parse('2026-12-18T12:00:00Z');
    const seen = pulseChanges(null, [pulse(1, 'open', 'pass'), pulse(2, 'open')], t).memory;
    // Pull request 1 is no longer among the newest open ones for a while, then it is merged.
    const between = pulseChanges(seen, [pulse(2, 'open')], t + 60_000).memory;
    expect(pulseChanges(between, [pulse(2, 'open'), pulse(1, 'merged')], t + 120_000).notices.map((n) => n.title)).toEqual(['Your pull request was merged']);
    // Unseen for more than 30 days: forgotten.
    expect(Object.keys(pulseChanges(between, [pulse(2, 'open')], t + PULSE_FORGET_MS + 1).memory)).toEqual([url(2)]);
    // Never more than the limit, the newest seen kept.
    const many: PulseMemory = Object.fromEntries(Array.from({ length: PULSE_MEMORY_LIMIT + 50 }, (_, i) => [url(1000 + i), { state: 'open' as const, checks: null, at: t - i }]));
    const kept = pulseChanges(many, [pulse(1, 'open')], t).memory;
    expect(Object.keys(kept)).toHaveLength(PULSE_MEMORY_LIMIT);
    expect(kept[url(1000)]).toBeDefined();
    expect(kept[url(1000 + PULSE_MEMORY_LIMIT)]).toBeUndefined();
  });

  it('the check period is a whole number of minutes from 1 to 60, 3 by default', () => {
    expect(DEFAULT_GITHUB_CHECK_MINUTES * 60_000).toBe(REVIEW_POLL_MS);
    expect(readGitHubCheckMinutes(undefined)).toBe(3);
    expect(readGitHubCheckMinutes(0)).toBe(3);
    expect(readGitHubCheckMinutes(10)).toBe(10);
    expect(parseSetting(GITHUB_CHECK_SETTING, 61).ok).toBe(false);
    expect(parseSetting(GITHUB_CHECK_SETTING, 2.5).ok).toBe(false);
    expect(parseSetting(GITHUB_CHECK_SETTING, 1).ok).toBe(true);
  });

  it('the watch notifies changes each check, at the period Settings gives, and a new period applies at once', async () => {
    vi.useFakeTimers();
    try {
      let state = answer([{ n: 1, checks: 'PENDING' }], []);
      const pulses: string[] = [];
      const run: Runner = async (_f, args) => {
        if (args[0] === 'auth') return { code: 0, stdout: '', stderr: '' };
        if (args[0] === 'api' && args[3] === `query=${PULSE_QUERY}`) {
          pulses.push('pulse');
          return { code: 0, stdout: JSON.stringify(state), stderr: '' };
        }
        if (args[0] === 'search') return { code: 0, stdout: '[]', stderr: '' };
        return { code: 0, stdout: '[]', stderr: '' };
      };
      const settings = memory();
      settings.set(GITHUB_CHECK_SETTING, 10);
      const notify = vi.fn();
      const w = new ReviewRequestWatch({ workspaces: () => [], creds: new CredentialCache(), run, gh: 'gh', refreshInbox: () => undefined, notify, settings, audit: () => undefined });
      expect(w.every()).toBe(10 * 60_000);
      w.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(pulses).toHaveLength(1);
      expect(notify).not.toHaveBeenCalled();
      state = answer([{ n: 1, checks: 'FAILURE' }], []);
      await vi.advanceTimersByTimeAsync(9 * 60_000);
      expect(pulses).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(pulses).toHaveLength(2);
      expect(notify).toHaveBeenCalledWith('Checks failed on your pull request', '#1 Change 1 (acme/web)', undefined, 'https://github.com/acme/web/pull/1');
      // One minute now: the next check comes a minute after the change.
      settings.set(GITHUB_CHECK_SETTING, 1);
      w.settingsChanged();
      state = answer([], [{ n: 1, state: 'MERGED' }]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(pulses).toHaveLength(3);
      expect(notify).toHaveBeenLastCalledWith('Your pull request was merged', '#1 Change 1 (acme/web)', undefined, 'https://github.com/acme/web/pull/1');
      w.dispose();
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(pulses).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps what it remembers when GitHub leaves out the open or the finished list', async () => {
    const settings = memory();
    let state: unknown = answer([{ n: 1 }], []);
    const run: Runner = async (_f, args) => {
      if (args[0] === 'auth') return { code: 0, stdout: '', stderr: '' };
      if (args[0] === 'api' && args[3] === `query=${PULSE_QUERY}`) return { code: 0, stdout: JSON.stringify(state), stderr: '' };
      return { code: 0, stdout: JSON.stringify({ data: { viewer: { login: 'me', pullRequests: { nodes: [] } }, search: { nodes: [] } } }), stderr: '' };
    };
    const notify = vi.fn();
    const w = new ReviewRequestWatch({ workspaces: () => [], creds: new CredentialCache(), run, gh: 'gh', refreshInbox: () => undefined, notify, settings, audit: () => undefined });
    await w.poll();
    const remembered = settings.get('github.pullPulse', null);
    expect(Object.keys(remembered ?? {})).toEqual([url(1)]);
    state = { data: { viewer: { open: null, done: { nodes: [] } } } };
    await w.poll();
    expect(settings.get('github.pullPulse', null)).toBe(remembered);
    state = answer([], [{ n: 1, state: 'MERGED' }]);
    await w.poll();
    expect(notify).toHaveBeenCalledWith('Your pull request was merged', '#1 Change 1 (acme/web)', undefined, url(1));
  });

  it('saving Settings with the same check period does not push the next check back', async () => {
    vi.useFakeTimers();
    try {
      let rounds = 0;
      const run: Runner = async (_f, args) => {
        if (args[0] === 'auth') rounds++;
        return { code: 1, stdout: '', stderr: 'offline' };
      };
      const settings = memory();
      settings.set(GITHUB_CHECK_SETTING, 5);
      const w = new ReviewRequestWatch({ workspaces: () => [], creds: new CredentialCache(), run, gh: 'gh', refreshInbox: () => undefined, notify: () => undefined, settings, audit: () => undefined });
      w.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(rounds).toBe(1);
      for (let i = 0; i < 4; i++) {
        await vi.advanceTimersByTimeAsync(60_000);
        w.settingsChanged();
      }
      await vi.advanceTimersByTimeAsync(60_000);
      expect(rounds).toBe(2);
      w.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
