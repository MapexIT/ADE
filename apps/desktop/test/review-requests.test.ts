import type { Workspace } from '@ade/contracts';
import { describe, expect, it, vi } from 'vitest';
import { CredentialCache, type Runner } from '../src/host/connectors.ts';
import { FORGET_AFTER_MS, fromPullsQuery, fromSearchItems, GH_CALL_TIMEOUT_MS, latestReviewsFrom, pullOf, PULLS_QUERY, repoOf, reviewOutcome, reviewSummary, ReviewRequestWatch, toInboxItems, type GhPullRequest, type GitHubFetch } from '../src/host/review-requests.ts';

const ws = (id: string): Workspace => ({ id, rootPath: `/repos/${id}`, name: id, createdAt: '', lastOpenedAt: '', remote: null });
const pr = (n: number, repo = 'acme/web'): GhPullRequest => ({ number: n, title: `Change ${n}`, url: `https://github.com/${repo}/pull/${n}`, createdAt: '2026-11-26T10:00:00Z', author: { login: 'octocat' } });
const mine = (n: number, reviews: { login: string; state: string; at: string; by?: 'person' | 'bot' }[], extra: Partial<GhPullRequest> = {}): GhPullRequest => ({
  ...pr(n),
  author: { login: 'me' },
  headRefOid: `sha${n}`,
  latestReviews: reviews.map((r) => ({ author: { login: r.login }, by: r.by ?? 'person', state: r.state, submittedAt: r.at })),
  ...extra,
});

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

interface GhState {
  signedIn?: boolean;
  online?: boolean;
  requested?: Record<string, GhPullRequest[]>;
  mine?: Record<string, GhPullRequest[]>;
  /** Account-wide review requests from `gh search prs`; left out, the search fails and ADE asks per workspace. */
  anywhere?: GhPullRequest[];
  merge?: number;
}

/** A fake gh: auth status, the two searches per workspace and merges. */
const fakeGh = (state: GhState) => {
  const calls: { args: string[]; cwd: string | undefined; token: string | undefined }[] = [];
  const run: Runner = async (_f, args, env, cwd) => {
    calls.push({ args, cwd, token: env.GH_TOKEN });
    if (args[0] === 'auth') return { code: state.signedIn === false ? 1 : 0, stdout: '', stderr: '' };
    if (state.online === false) return { code: 1, stdout: '', stderr: 'offline' };
    if (args[0] === 'search') return state.anywhere ? { code: 0, stdout: JSON.stringify(state.anywhere), stderr: '' } : { code: 1, stdout: '', stderr: 'unknown command' };
    if (args[1] === 'merge') return { code: state.merge ?? 0, stdout: '', stderr: state.merge ? 'Head branch was modified' : '' };
    const search = args[args.indexOf('--search') + 1];
    const table = search === 'author:@me' ? state.mine : state.requested;
    return { code: 0, stdout: JSON.stringify(table?.[cwd ?? ''] ?? []), stderr: '' };
  };
  return { run, calls };
};

const watch = (run: Runner, opts: { workspaces?: Workspace[]; creds?: CredentialCache; settings?: ReturnType<typeof memory> } = {}) => {
  const refreshInbox = vi.fn();
  const notify = vi.fn();
  const audit = vi.fn();
  const settings = opts.settings ?? memory();
  const w = new ReviewRequestWatch({ workspaces: () => opts.workspaces ?? [ws('a'), ws('b')], creds: opts.creds ?? new CredentialCache(), run, gh: 'gh', refreshInbox, notify, settings, audit });
  return { w, refreshInbox, notify, audit };
};

describe('AP-07: pull requests waiting on your review', () => {
  it('reads owner/repo from a pull request URL', () => {
    expect(repoOf('https://github.com/acme/web/pull/12')).toBe('acme/web');
    expect(repoOf('https://example.com/x')).toBeNull();
  });

  it('turns each pull request into one review item, even when two workspaces share a repository', () => {
    const items = toInboxItems([
      { workspace: ws('a'), requested: [pr(1), { ...pr(2), isDraft: true }], mine: [] },
      { workspace: ws('b'), requested: [pr(1)], mine: [] },
    ]);
    expect(items.map((i) => i.title)).toEqual(['#1 Change 1', '#2 Change 2 (draft)']);
    expect(items[0]).toMatchObject({ kind: 'review', sessionId: '', sessionTitle: 'acme/web by octocat', url: 'https://github.com/acme/web/pull/1' });
  });

  it('asks gh in every workspace, only when signed in', async () => {
    const { run, calls } = fakeGh({ requested: { '/repos/a': [pr(7)] } });
    const { w, refreshInbox } = watch(run);
    await w.poll();
    expect(calls[0]?.args).toEqual(['auth', 'status']);
    expect(calls.filter((c) => c.args.includes('review-requested:@me')).map((c) => c.cwd)).toEqual(['/repos/a', '/repos/b']);
    expect(w.inbox().map((i) => i.title)).toEqual(['#7 Change 7']);
    expect(refreshInbox).toHaveBeenCalledTimes(1);
    await w.poll();
    expect(refreshInbox).toHaveBeenCalledTimes(1);
  });

  it('finds review requests in every repository with one account-wide search, not only open workspaces', async () => {
    const state: GhState = { anywhere: [pr(9, 'other/service'), pr(1)], mine: { '/repos/a': [] } };
    const { run, calls } = fakeGh(state);
    const { w } = watch(run, { workspaces: [ws('a')] });
    await w.poll();
    const search = calls.find((c) => c.args[0] === 'search');
    expect(search?.args).toEqual(['search', 'prs', '--review-requested=@me', '--state=open', '--limit', '100', '--json', 'number,title,url,createdAt,isDraft,author']);
    // No per-workspace request lookups once the search worked; own pull requests are still read per workspace.
    expect(calls.some((c) => c.args.includes('review-requested:@me'))).toBe(false);
    expect(calls.some((c) => c.args.includes('author:@me'))).toBe(true);
    expect(w.inbox().map((i) => [i.title, i.sessionTitle])).toEqual([
      ['#9 Change 9', 'other/service by octocat'],
      ['#1 Change 1', 'acme/web by octocat'],
    ]);
  });

  it('shows account-wide review requests with no workspace open, and notifies the new one', async () => {
    const state: GhState = { anywhere: [pr(1, 'other/service')] };
    const { w, notify } = watch(fakeGh(state).run, { workspaces: [] });
    await w.poll();
    expect(w.inbox()).toHaveLength(1);
    state.anywhere = [pr(1, 'other/service'), pr(2, 'other/service')];
    await w.poll();
    expect(notify).toHaveBeenCalledWith('A pull request needs your review', '#2 Change 2 (other/service by octocat)', 'https://github.com/other/service/pull/2');
  });

  it('shows nothing when the user is signed out, and clears what was there', async () => {
    const state: GhState = { signedIn: true, requested: { '/repos/a': [pr(3)] } };
    const { w } = watch(fakeGh(state).run);
    await w.poll();
    expect(w.inbox()).toHaveLength(1);
    state.signedIn = false;
    await w.poll();
    expect(w.inbox()).toEqual([]);
  });

  it("uses the user's own gh login before a stored token, and keeps items when GitHub cannot be reached", async () => {
    const creds = new CredentialCache();
    creds.set({ github: 'stored' });
    const state: GhState = { online: true, requested: { '/repos/a': [pr(4)] } };
    const { run, calls } = fakeGh(state);
    const { w } = watch(run, { workspaces: [ws('a')], creds });
    await w.poll();
    // A stored token can see less than the user's own login (a fine-grained token sees one owner), so gh signed in wins.
    expect(calls.every((c) => c.token === undefined)).toBe(true);
    expect(w.status()).toMatchObject({ cli: 'ready', via: 'gh', ok: true, found: 1 });
    state.online = false;
    await w.poll();
    expect(w.inbox()).toHaveLength(1);
    expect(w.status()).toMatchObject({ via: 'gh', ok: false, found: 1 });
  });

  it('gives gh the stored token only when gh is not signed in, and says so in its status', async () => {
    const creds = new CredentialCache();
    creds.set({ github: 'stored' });
    const { run, calls } = fakeGh({ signedIn: false, requested: { '/repos/a': [pr(5)] } });
    const onStatus = vi.fn();
    const w = new ReviewRequestWatch({ workspaces: () => [ws('a')], creds, run, gh: 'gh', refreshInbox: vi.fn(), notify: vi.fn(), settings: memory(), audit: vi.fn(), onStatus });
    expect(w.status()).toMatchObject({ cli: 'checking', via: 'none', checkedAt: null, seq: 0 });
    await w.poll();
    expect(calls[0]?.token).toBeUndefined();
    expect(calls.slice(1).every((c) => c.token === 'stored')).toBe(true);
    expect(w.inbox()).toHaveLength(1);
    expect(onStatus).toHaveBeenLastCalledWith(expect.objectContaining({ cli: 'needs-sign-in', via: 'gh-token', ok: true, found: 1 }));
    // Said as soon as the sign-in is known, before the workspaces are read, then again with the result.
    expect(onStatus.mock.calls.map((c) => [c[0].via, c[0].checkedAt === null, c[0].seq])).toEqual([
      ['gh-token', true, 1],
      ['gh-token', false, 2],
    ]);
  });

  it('does nothing without the GitHub CLI', async () => {
    const run = vi.fn<Runner>();
    const w = new ReviewRequestWatch({ workspaces: () => [ws('a')], creds: new CredentialCache(), run, gh: null, refreshInbox: () => undefined, notify: () => undefined, settings: memory(), audit: () => undefined });
    w.start();
    await w.poll();
    expect(run).not.toHaveBeenCalled();
    expect(w.inbox()).toEqual([]);
  });

  it('notifies new review requests, but not on the very first round', async () => {
    const requested: Record<string, GhPullRequest[]> = { '/repos/a': [pr(1)] };
    const settings = memory();
    const first = watch(fakeGh({ requested }).run, { settings });
    await first.w.poll();
    expect(first.notify).not.toHaveBeenCalled();
    requested['/repos/a'] = [pr(1), pr(2)];
    await first.w.poll();
    expect(first.notify).toHaveBeenCalledTimes(1);
    expect(first.notify).toHaveBeenCalledWith('A pull request needs your review', '#2 Change 2 (acme/web by octocat)', 'https://github.com/acme/web/pull/2');
    // A restart remembers what was notified.
    const again = watch(fakeGh({ requested }).run, { settings });
    await again.w.poll();
    expect(again.notify).not.toHaveBeenCalled();
  });
});

describe('AP-08: your pull requests once reviewed', () => {
  it('lists your pull request only after someone else reviewed it, with the decision and reviewers', () => {
    const items = toInboxItems([
      {
        workspace: ws('a'),
        requested: [],
        mine: [
          mine(1, []),
          mine(2, [{ login: 'me', state: 'COMMENTED', at: '2026-11-26T09:00:00Z' }]),
          mine(
            3,
            [
              { login: 'alice', state: 'APPROVED', at: '2026-11-26T09:00:00Z' },
              { login: 'bob', state: 'COMMENTED', at: '2026-11-26T10:00:00Z' },
            ],
            { reviewDecision: 'APPROVED' },
          ),
          mine(4, [{ login: 'carol', state: 'PENDING', at: '' }]),
        ],
      },
    ]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'reviewed', title: '#3 Change 3', sessionTitle: 'acme/web · Approved by alice', outcome: 'approved', reviewKey: 'https://github.com/acme/web/pull/3@2026-11-26T10:00:00Z' });
  });

  it('words the summary from the review when no decision is required', () => {
    expect(reviewSummary(mine(1, [{ login: 'dan', state: 'CHANGES_REQUESTED', at: 'x' }]))).toBe('Changes requested by dan');
  });

  it('notifies a new review, and squash merges the head it saw only on request', async () => {
    const state: GhState = { mine: { '/repos/a': [mine(5, [])] } };
    const { run, calls } = fakeGh(state);
    const { w, notify, audit } = watch(run, { workspaces: [ws('a')] });
    await w.poll();
    expect(w.inbox()).toEqual([]);
    state.mine = { '/repos/a': [mine(5, [{ login: 'alice', state: 'APPROVED', at: '2026-11-26T11:00:00Z' }], { reviewDecision: 'APPROVED' })] };
    await w.poll();
    expect(calls.some((c) => c.args[1] === 'merge')).toBe(false);
    expect(notify).toHaveBeenCalledWith('Your pull request was approved', '#5 Change 5 (acme/web · Approved by alice)');
    await w.squashMerge('https://github.com/acme/web/pull/5');
    const merge = calls.find((c) => c.args[1] === 'merge');
    expect(merge?.args).toEqual(['pr', 'merge', 'https://github.com/acme/web/pull/5', '--squash', '--match-head-commit', 'sha5']);
    expect(merge?.cwd).toBe('/repos/a');
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'github.pull_request.squash_merged', workspaceId: 'a' }));
    expect(w.inbox()).toEqual([]);
  });

  it('reports a refused merge and keeps the item', async () => {
    const { w } = watch(fakeGh({ mine: { '/repos/a': [mine(6, [{ login: 'alice', state: 'APPROVED', at: 't1' }])] }, merge: 1 }).run, { workspaces: [ws('a')] });
    await w.poll();
    await expect(w.squashMerge('https://github.com/acme/web/pull/6')).rejects.toThrow(/Head branch was modified/);
    expect(w.inbox()).toHaveLength(1);
    await expect(w.squashMerge('https://github.com/acme/web/pull/99')).rejects.toThrow(/no longer waiting/);
  });

  it('dismiss hides it until someone reviews again', async () => {
    const state: GhState = { mine: { '/repos/a': [mine(7, [{ login: 'alice', state: 'COMMENTED', at: 't1' }])] } };
    const { w } = watch(fakeGh(state).run, { workspaces: [ws('a')] });
    await w.poll();
    w.dismiss('https://github.com/acme/web/pull/7');
    expect(w.inbox()).toEqual([]);
    await w.poll();
    expect(w.inbox()).toEqual([]);
    state.mine = { '/repos/a': [mine(7, [{ login: 'alice', state: 'APPROVED', at: 't2' }])] };
    await w.poll();
    expect(w.inbox()).toHaveLength(1);
  });
});

describe('AP-08: what counts as a review', () => {
  const at = '2026-12-16T08:00:00Z';
  const shown = (p: GhPullRequest) => toInboxItems([{ workspace: null, requested: [], mine: [p] }]).map((i) => [i.outcome, i.sessionTitle]);

  it('does not call a pull request reviewed when only a bot commented on it', () => {
    expect(shown(mine(1, [{ login: 'claude', state: 'COMMENTED', at, by: 'bot' }], { reviewDecision: 'REVIEW_REQUIRED' }))).toEqual([]);
    expect(shown(mine(1, [{ login: 'renovate-approve[bot]', state: 'APPROVED', at }]))).toEqual([]);
    expect(reviewSummary(mine(1, [{ login: 'claude', state: 'COMMENTED', at, by: 'bot' }]))).toBe('Not reviewed');
  });

  it("says Commented, not reviewed, for a person's comment, and leaves out a comment of unknown origin", () => {
    expect(shown(mine(2, [{ login: 'alice', state: 'COMMENTED', at }], { reviewDecision: 'REVIEW_REQUIRED' }))).toEqual([['commented', 'acme/web · Commented by alice, not approved yet']]);
    const unknown = mine(2, []);
    unknown.latestReviews = [{ author: { login: 'claude' }, state: 'COMMENTED', submittedAt: at }];
    expect(shown(unknown)).toEqual([]);
  });

  it('keeps an approval that a later comment of the same person follows', () => {
    const review = (state: string, at: string) => ({ user: { login: 'alice', type: 'User' }, state, submitted_at: at });
    expect(latestReviewsFrom([review('APPROVED', '2026-01-01T00:00:00Z'), review('COMMENTED', '2026-01-02T00:00:00Z')]).map((r) => r.state)).toEqual(['APPROVED']);
    expect(latestReviewsFrom([review('APPROVED', '2026-01-01T00:00:00Z'), review('CHANGES_REQUESTED', '2026-01-02T00:00:00Z')]).map((r) => r.state)).toEqual(['CHANGES_REQUESTED']);
    const node = (state: string, submittedAt: string) => ({ author: { __typename: 'User', login: 'alice' }, state, submittedAt });
    const pull = { number: 1, title: 't', url: 'https://github.com/o/r/pull/1', latestReviews: { nodes: [node('COMMENTED', '2026-01-02T00:00:00Z')] }, latestOpinionatedReviews: { nodes: [node('CHANGES_REQUESTED', '2026-01-01T00:00:00Z')] } };
    const mine = fromPullsQuery({ data: { viewer: { login: 'me', pullRequests: { nodes: [pull] } }, search: { nodes: [] } } })!.mine;
    expect(reviewOutcome(mine[0]!)).toBe('changes-requested');
  });

  it('leaves out dismissed reviews and people whose review is asked for again', () => {
    expect(shown(mine(3, [{ login: 'alice', state: 'DISMISSED', at }]))).toEqual([]);
    expect(shown(mine(3, [{ login: 'alice', state: 'CHANGES_REQUESTED', at }], { reviewRequests: [{ login: 'alice' }] }))).toEqual([]);
  });

  it('puts requested changes before approvals, names only who did it, and says when more approvals are needed', () => {
    const both = mine(4, [{ login: 'alice', state: 'APPROVED', at }, { login: 'bob', state: 'CHANGES_REQUESTED', at }]);
    expect(reviewOutcome(both)).toBe('changes-requested');
    expect(reviewSummary(both)).toBe('Changes requested by bob');
    expect(reviewSummary(mine(4, [{ login: 'alice', state: 'APPROVED', at }], { reviewDecision: 'REVIEW_REQUIRED' }))).toBe('Approved by alice, more approvals needed');
  });

  it('tells bots from people in GraphQL and REST answers', () => {
    const node = { number: 5, title: 'x', url: 'https://github.com/acme/web/pull/5', reviewRequests: { nodes: [{ requestedReviewer: { login: 'carol' } }, { requestedReviewer: {} }] }, latestReviews: { nodes: [{ author: { __typename: 'Bot', login: 'claude' }, state: 'COMMENTED', submittedAt: at }, { author: { __typename: 'User', login: 'alice' }, state: 'COMMENTED', submittedAt: at }] } };
    const found = fromPullsQuery({ data: { viewer: { login: 'me', pullRequests: { nodes: [node] } }, search: { nodes: [] } } });
    expect(found?.mine[0]?.latestReviews?.map((r) => r.by)).toEqual(['bot', 'person']);
    expect(found?.mine[0]?.reviewRequests).toEqual([{ login: 'carol' }]);
    expect(latestReviewsFrom([{ user: { login: 'claude[bot]', type: 'Bot' }, state: 'COMMENTED', submitted_at: at }])[0]?.by).toBe('bot');
  });

  it('does not notify or show again when the latest review that counts is older than one already seen', async () => {
    const url = 'https://github.com/acme/web/pull/6';
    const settings = memory();
    settings.set('github.notified', [`reviewed:${url}@2026-12-16T09:00:00Z`]);
    const { w, notify } = watch(fakeGh({ mine: { '/repos/a': [mine(6, [{ login: 'alice', state: 'APPROVED', at }])] }, requested: { '/repos/a': [pr(1)] } }).run, { workspaces: [ws('a')], settings });
    await w.poll();
    expect(w.inbox()).toHaveLength(2);
    // Only the new review request is news.
    expect(notify.mock.calls.map((c) => c[0])).toEqual(['A pull request needs your review']);
  });
});

describe('AP-07, AP-08 without the GitHub CLI: the stored token', () => {
  const item = (n: number, repo = 'acme/web', login = 'octocat') => ({ number: n, title: `Change ${n}`, html_url: `https://github.com/${repo}/pull/${n}`, created_at: '2026-12-01T10:00:00Z', draft: false, user: { login } });
  const review = (login: string, state: string, at: string) => ({ user: { login }, state, submitted_at: at });

  interface Api {
    status?: number;
    requested: ReturnType<typeof item>[];
    mine?: ReturnType<typeof item>[];
    reviews?: Record<number, ReturnType<typeof review>[]>;
    heads?: Record<number, string>;
    merge?: { status: number; message?: string };
  }

  /** A stand-in for the GitHub REST API: /user, the two searches, reviews, a pull request and merge. */
  const api = (state: Api) => {
    const calls: { url: string; method: string; headers: Record<string, string>; body?: unknown }[] = [];
    const fetch: GitHubFetch = async (url, init) => {
      calls.push({ url, method: init.method ?? 'GET', headers: init.headers, ...(init.body ? { body: JSON.parse(init.body) } : {}) });
      const answer = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
      if (state.status) return answer(state.status, { message: 'Bad credentials' });
      const path = url.replace('http://stand-in', '');
      if (path === '/user') return answer(200, { login: 'me' });
      if (path.startsWith('/search/issues')) {
        const q = decodeURIComponent(/q=([^&]*)/.exec(path)![1]!);
        return answer(200, { items: q.includes('author:me') ? (state.mine ?? []) : state.requested });
      }
      const pull = /\/pulls\/(\d+)(\/reviews|\/merge)?/.exec(path);
      const n = Number(pull?.[1]);
      if (pull?.[2] === '/reviews') return answer(200, state.reviews?.[n] ?? []);
      if (pull?.[2] === '/merge') return answer(state.merge?.status ?? 200, { message: state.merge?.message ?? 'Pull Request successfully merged' });
      if (pull) return answer(200, { head: { sha: state.heads?.[n] ?? `sha${n}` } });
      return answer(404, { message: 'Not Found' });
    };
    return { fetch, calls };
  };
  const tokenWatch = (fetch: GitHubFetch, creds: CredentialCache) => {
    const notify = vi.fn();
    const audit = vi.fn();
    const run = vi.fn<Runner>();
    const w = new ReviewRequestWatch({ workspaces: () => [ws('a')], creds, run, gh: null, fetch, apiBase: 'http://stand-in', refreshInbox: () => undefined, notify, settings: memory(), audit });
    return { w, notify, run, audit };
  };
  const withToken = () => {
    const creds = new CredentialCache();
    creds.set({ github: 'stored-token' });
    return creds;
  };

  it('reads pull requests from a search answer, in the shape gh gives', () => {
    expect(fromSearchItems({ items: [item(3), { ...item(4), draft: true }, { title: 'no number' }] })).toEqual([
      { number: 3, title: 'Change 3', url: 'https://github.com/acme/web/pull/3', createdAt: '2026-12-01T10:00:00Z', isDraft: false, author: { login: 'octocat' } },
      { number: 4, title: 'Change 4', url: 'https://github.com/acme/web/pull/4', createdAt: '2026-12-01T10:00:00Z', isDraft: true, author: { login: 'octocat' } },
    ]);
    expect(fromSearchItems(null)).toEqual([]);
  });

  it('keeps the newest submitted review of each reviewer, and reads a pull request address', () => {
    expect(
      latestReviewsFrom([review('alice', 'COMMENTED', 't1'), review('alice', 'APPROVED', 't3'), review('bob', 'CHANGES_REQUESTED', 't2'), review('carol', 'PENDING', 't4'), { state: 'APPROVED' }]),
    ).toEqual([
      { author: { login: 'alice' }, state: 'APPROVED', submittedAt: 't3' },
      { author: { login: 'bob' }, state: 'CHANGES_REQUESTED', submittedAt: 't2' },
    ]);
    expect(latestReviewsFrom({ message: 'Not Found' })).toEqual([]);
    expect(pullOf('https://github.com/acme/web/pull/12')).toEqual({ owner: 'acme', repo: 'web', number: 12 });
    expect(pullOf('https://example.com/x')).toBeNull();
  });

  it('asks the REST API for review requests with the token, and notifies a new one', async () => {
    const state: Api = { requested: [item(1, 'other/service')] };
    const { fetch, calls } = api(state);
    const { w, notify, run } = tokenWatch(fetch, withToken());
    await w.poll();
    expect(run).not.toHaveBeenCalled();
    // GraphQL first (the stand-in refuses it, as a token without GraphQL access would), then the REST calls.
    expect(calls.slice(0, 4).map((c) => c.url)).toEqual([
      'http://stand-in/graphql',
      'http://stand-in/user',
      `http://stand-in/search/issues?q=${encodeURIComponent('is:pr is:open archived:false review-requested:me')}&per_page=100`,
      `http://stand-in/search/issues?q=${encodeURIComponent('is:pr is:open archived:false author:me')}&sort=updated&order=desc&per_page=100`,
    ]);
    expect(calls[0]!.headers.Authorization).toBe('Bearer stored-token');
    expect(calls[0]).toMatchObject({ method: 'POST', body: { query: PULLS_QUERY } });
    expect(w.inbox().map((i) => [i.kind, i.title, i.sessionTitle])).toEqual([['review', '#1 Change 1', 'other/service by octocat']]);
    expect(notify).not.toHaveBeenCalled();
    state.requested = [item(1, 'other/service'), item(2, 'other/service')];
    await w.poll();
    expect(notify).toHaveBeenCalledWith('A pull request needs your review', '#2 Change 2 (other/service by octocat)', 'https://github.com/other/service/pull/2');
  });

  it('lists your pull requests once someone else reviewed them, reading the head only then, and notifies a new review', async () => {
    const state: Api = { requested: [], mine: [item(5, 'acme/web', 'me'), item(6, 'acme/api', 'me')], reviews: { 5: [review('me', 'COMMENTED', 't0')], 6: [] } };
    const { fetch, calls } = api(state);
    const { w, notify } = tokenWatch(fetch, withToken());
    await w.poll();
    // Your own comment is not a review from someone else, so nothing is listed and no head is read.
    expect(w.inbox()).toEqual([]);
    expect(calls.some((c) => /\/pulls\/\d+$/.test(c.url))).toBe(false);
    state.reviews = { 5: [review('me', 'COMMENTED', 't0'), review('alice', 'APPROVED', '2026-12-03T09:00:00Z')], 6: [] };
    await w.poll();
    expect(w.inbox()).toEqual([
      expect.objectContaining({ kind: 'reviewed', title: '#5 Change 5', sessionTitle: 'acme/web · Approved by alice', reviewKey: 'https://github.com/acme/web/pull/5@2026-12-03T09:00:00Z' }),
    ]);
    expect(calls.filter((c) => /\/pulls\/\d+$/.test(c.url)).map((c) => c.url)).toEqual(['http://stand-in/repos/acme/web/pulls/5']);
    expect(notify).toHaveBeenCalledWith('Your pull request was approved', '#5 Change 5 (acme/web · Approved by alice)');
  });

  it('squash merges with the token only on request, pinned to the head it showed', async () => {
    const state: Api = { requested: [], mine: [item(7, 'acme/web', 'me')], reviews: { 7: [review('bob', 'APPROVED', 't1')] }, heads: { 7: 'abc123' } };
    const { fetch, calls } = api(state);
    const { w, audit } = tokenWatch(fetch, withToken());
    await w.poll();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    await w.squashMerge('https://github.com/acme/web/pull/7');
    const merge = calls.find((c) => c.method === 'PUT')!;
    expect(merge.url).toBe('http://stand-in/repos/acme/web/pulls/7/merge');
    expect(merge.body).toEqual({ merge_method: 'squash', sha: 'abc123' });
    expect(merge.headers['Content-Type']).toBe('application/json');
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'github.pull_request.squash_merged', detail: { url: 'https://github.com/acme/web/pull/7', head: 'abc123' } }));
    expect(w.inbox()).toEqual([]);
  });

  it("says GitHub's reason when it refuses a merge, and keeps the item", async () => {
    const state: Api = { requested: [], mine: [item(8, 'acme/web', 'me')], reviews: { 8: [review('bob', 'APPROVED', 't1')] }, merge: { status: 409, message: 'Head branch was modified. Review and try the merge again.' } };
    const { w } = tokenWatch(api(state).fetch, withToken());
    await w.poll();
    await expect(w.squashMerge('https://github.com/acme/web/pull/8')).rejects.toThrow(/Head branch was modified/);
    expect(w.inbox()).toHaveLength(1);
  });

  it('keeps what was shown when GitHub refuses or cannot be reached, and clears it when the token goes', async () => {
    const creds = withToken();
    const state: Api = { requested: [item(5)] };
    const { w } = tokenWatch(api(state).fetch, creds);
    await w.poll();
    expect(w.inbox()).toHaveLength(1);
    state.status = 401;
    await w.poll();
    expect(w.inbox()).toHaveLength(1);
    creds.set({});
    await w.poll();
    expect(w.inbox()).toEqual([]);
  });

  it('asks nothing with neither gh nor a token', async () => {
    const { fetch, calls } = api({ requested: [item(1)] });
    const { w } = tokenWatch(fetch, new CredentialCache());
    await w.poll();
    expect(calls).toEqual([]);
    expect(w.inbox()).toEqual([]);
    await expect(w.squashMerge('https://github.com/acme/web/pull/1')).rejects.toThrow(/no GitHub token/);
  });
});

describe('AP-07, AP-08: one GraphQL query, time limits and remembered dismissals', () => {
  const gqlPull = (n: number, extra: Record<string, unknown> = {}) => ({ number: n, title: `Change ${n}`, url: `https://github.com/acme/web/pull/${n}`, createdAt: '2026-12-01T10:00:00Z', isDraft: false, author: { login: 'octocat' }, ...extra });
  const answer = (requested: unknown[], mine: unknown[] = []) => ({ data: { viewer: { login: 'me', pullRequests: { nodes: mine } }, search: { nodes: requested } } });

  /** A fake gh that answers `gh api graphql` from `state.body`; every other call fails. */
  const graphGh = (state: { body: unknown; signedIn?: boolean }) => {
    const calls: string[][] = [];
    const run: Runner = async (_f, args) => {
      calls.push(args);
      if (args[0] === 'auth') return { code: state.signedIn === false ? 1 : 0, stdout: '', stderr: '' };
      if (args[0] === 'api' && args[1] === 'graphql') return state.body ? { code: 0, stdout: JSON.stringify(state.body), stderr: '' } : { code: 1, stdout: '', stderr: 'offline' };
      return { code: 1, stdout: '', stderr: 'unexpected' };
    };
    return { run, calls };
  };

  it('reads both lists from a GraphQL answer, in the shape gh gives', () => {
    const found = fromPullsQuery(
      answer([gqlPull(1), {}], [gqlPull(5, { headRefOid: 'sha5', reviewDecision: 'APPROVED', latestReviews: { nodes: [{ author: { login: 'alice' }, state: 'APPROVED', submittedAt: 't1' }, null] } })]),
    );
    expect(found?.requested.map((p) => p.number)).toEqual([1]);
    expect(found?.mine[0]).toMatchObject({ number: 5, author: { login: 'me' }, headRefOid: 'sha5', reviewDecision: 'APPROVED', latestReviews: [{ author: { login: 'alice' }, state: 'APPROVED', submittedAt: 't1' }] });
    expect(fromPullsQuery({ errors: [{ message: 'Bad credentials' }] })).toBeNull();
    expect(fromPullsQuery(null)).toBeNull();
  });

  it('asks gh once for both lists, in every repository, without a call per workspace', async () => {
    const state = { body: answer([gqlPull(1)], [gqlPull(5, { headRefOid: 'sha5', latestReviews: { nodes: [{ author: { login: 'alice' }, state: 'APPROVED', submittedAt: 't1' }] } })]) };
    const { run, calls } = graphGh(state);
    const w = new ReviewRequestWatch({ workspaces: () => [ws('a'), ws('b')], creds: new CredentialCache(), run, gh: 'gh', refreshInbox: vi.fn(), notify: vi.fn(), settings: memory(), audit: vi.fn() });
    await w.poll();
    // The second GraphQL call is AP-16's check of the user's own pull requests.
    expect(calls.map((c) => c.slice(0, 2).join(' '))).toEqual(['auth status', 'api graphql', 'api graphql']);
    expect(calls[1]).toEqual(['api', 'graphql', '-f', `query=${PULLS_QUERY}`]);
    expect(w.inbox().map((i) => [i.kind, i.title])).toEqual([
      ['review', '#1 Change 1'],
      ['reviewed', '#5 Change 5'],
    ]);
    expect(w.status()).toMatchObject({ via: 'gh', ok: true, found: 2 });
  });

  it('does not notify again after a round that could not look everywhere', async () => {
    const whole = answer([], [gqlPull(5, { headRefOid: 'sha5', latestReviews: { nodes: [{ author: { __typename: 'User', login: 'alice' }, state: 'APPROVED', submittedAt: 't1' }] } })]);
    const state: { body: unknown } = { body: whole };
    const { run } = graphGh(state);
    const notify = vi.fn();
    const w = new ReviewRequestWatch({ workspaces: () => [ws('a')], creds: new CredentialCache(), run, gh: 'gh', refreshInbox: vi.fn(), notify, settings: memory(), audit: vi.fn() });
    await w.poll();
    state.body = { errors: [{ message: 'Something went wrong' }] };
    await w.poll();
    state.body = whole;
    await w.poll();
    expect(w.inbox()).toHaveLength(1);
    expect(notify).not.toHaveBeenCalled();
  });

  it('gives up on a gh call that hangs, and keeps the watch going', async () => {
    vi.useFakeTimers();
    try {
      const run: Runner = (_f, args) => (args[0] === 'auth' ? Promise.resolve({ code: 0, stdout: '', stderr: '' }) : new Promise(() => undefined));
      const w = new ReviewRequestWatch({ workspaces: () => [ws('a')], creds: new CredentialCache(), run, gh: 'gh', refreshInbox: vi.fn(), notify: vi.fn(), settings: memory(), audit: vi.fn() });
      const round = w.poll();
      // GraphQL, then the search, then the workspace's list: each gives up after the limit.
      await vi.advanceTimersByTimeAsync(GH_CALL_TIMEOUT_MS * 3 + 10);
      await round;
      expect(w.status()).toMatchObject({ via: 'gh', ok: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it('remembers a dismissed review request across restarts while it stands, and shows it again once asked anew', async () => {
    const settings = memory();
    const state = { body: answer([gqlPull(1), gqlPull(2)]) as unknown };
    const make = () => new ReviewRequestWatch({ workspaces: () => [], creds: new CredentialCache(), run: graphGh(state as { body: unknown }).run, gh: 'gh', refreshInbox: vi.fn(), notify: vi.fn(), settings, audit: vi.fn() });
    const w = make();
    await w.poll();
    w.dismiss('https://github.com/acme/web/pull/1');
    expect(w.inbox().map((i) => i.title)).toEqual(['#2 Change 2']);
    // A restart: a new watch with the same settings still hides it.
    const again = make();
    await again.poll();
    expect(again.inbox().map((i) => i.title)).toEqual(['#2 Change 2']);
    // Missing from one round, then back: still hidden, as one round is not the whole truth.
    state.body = answer([gqlPull(2)]);
    await again.poll();
    state.body = answer([gqlPull(1), gqlPull(2)]);
    await again.poll();
    expect(again.inbox().map((i) => i.title)).toEqual(['#2 Change 2']);
    // Withdrawn for more than a day, then asked again: it shows again.
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now');
    try {
      state.body = answer([gqlPull(2)]);
      clock.mockReturnValue(now + 60_000);
      await again.poll();
      clock.mockReturnValue(now + FORGET_AFTER_MS + 120_000);
      await again.poll();
      state.body = answer([gqlPull(1), gqlPull(2)]);
      await again.poll();
      expect(again.inbox().map((i) => i.title)).toEqual(['#1 Change 1', '#2 Change 2']);
    } finally {
      clock.mockRestore();
    }
  });

  it('does not notify a review request again when one round missed it, and forgets it only after a day away', async () => {
    const settings = memory();
    const state = { body: answer([gqlPull(1)]) as unknown };
    const notify = vi.fn();
    const w = new ReviewRequestWatch({ workspaces: () => [], creds: new CredentialCache(), run: graphGh(state as { body: unknown }).run, gh: 'gh', refreshInbox: vi.fn(), notify, settings, audit: vi.fn() });
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      await w.poll();
      state.body = answer([]);
      await w.poll();
      state.body = answer([gqlPull(1)]);
      await w.poll();
      expect(notify).not.toHaveBeenCalled();
      // Gone for more than a day, then asked again: that is news.
      state.body = answer([]);
      await w.poll();
      clock.mockReturnValue(now + FORGET_AFTER_MS + 60_000);
      await w.poll();
      state.body = answer([gqlPull(1)]);
      await w.poll();
      expect(notify).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
    }
  });

  it('forgets nothing after a round with the stored token while the own gh login is the usual one', async () => {
    const settings = memory();
    const state = { body: answer([gqlPull(1)]) as unknown, signedIn: true };
    const creds = new CredentialCache();
    creds.set({ github: 'tok' });
    const notify = vi.fn();
    const w = new ReviewRequestWatch({ workspaces: () => [], creds, run: graphGh(state as { body: unknown; signedIn: boolean }).run, gh: 'gh', refreshInbox: vi.fn(), notify, settings, audit: vi.fn() });
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      await w.poll();
      w.dismiss('https://github.com/acme/web/pull/1');
      // Signed out of gh: the token sees nothing (a fine-grained token for another owner), for days.
      state.signedIn = false;
      state.body = answer([]);
      await w.poll();
      clock.mockReturnValue(now + 3 * FORGET_AFTER_MS);
      await w.poll();
      state.signedIn = true;
      state.body = answer([gqlPull(1)]);
      await w.poll();
      expect(w.inbox()).toEqual([]);
      expect(notify).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });

  it('keeps a dismissed request hidden when GitHub cannot be reached', async () => {
    const settings = memory();
    const state = { body: answer([gqlPull(1)]) as unknown };
    const w = new ReviewRequestWatch({ workspaces: () => [], creds: new CredentialCache(), run: graphGh(state as { body: unknown }).run, gh: 'gh', refreshInbox: vi.fn(), notify: vi.fn(), settings, audit: vi.fn() });
    await w.poll();
    w.dismiss('https://github.com/acme/web/pull/1');
    state.body = null;
    await w.poll();
    state.body = answer([gqlPull(1)]);
    await w.poll();
    expect(w.inbox()).toEqual([]);
  });
});

describe('AP-07, AP-08: a hostile gh and a token that changes mid-check', () => {
  it('falls back to each workspace when the account-wide search prints JSON that is not a list', async () => {
    const run: Runner = async (_f, args, _env, cwd) => {
      if (args[0] === 'auth') return { code: 0, stdout: '', stderr: '' };
      if (args[0] === 'api') return { code: 1, stdout: '', stderr: 'offline' };
      if (args[0] === 'search') return { code: 0, stdout: '{"message":"API rate limit exceeded"}', stderr: '' };
      const search = args[args.indexOf('--search') + 1];
      return { code: 0, stdout: search === 'author:@me' ? (cwd === '/repos/b' ? '{"oops":true}' : '[]') : JSON.stringify(cwd === '/repos/a' ? [pr(3)] : []), stderr: '' };
    };
    const { w } = watch(run);
    await expect(w.poll()).resolves.toBeUndefined();
    expect(w.inbox().map((i) => i.url)).toEqual(['https://github.com/acme/web/pull/3']);
    expect(w.status().ok).toBe(true);
  });

  it('refuses to squash merge when it never saw the head, rather than merging whatever is there', async () => {
    const answer = { data: { viewer: { login: 'me', pullRequests: { nodes: [{ number: 4, title: 'Mine', url: 'https://github.com/acme/web/pull/4', latestReviews: { nodes: [{ author: { login: 'bob' }, state: 'APPROVED', submittedAt: '2026-12-01T10:00:00Z' }] } }] } }, search: { nodes: [] } } };
    const calls: string[][] = [];
    const run: Runner = async (_f, args) => {
      calls.push(args);
      if (args[0] === 'auth') return { code: 0, stdout: '', stderr: '' };
      if (args[0] === 'api') return { code: 0, stdout: JSON.stringify(answer), stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    };
    const { w } = watch(run);
    await w.poll();
    expect(w.inbox()).toHaveLength(1);
    await expect(w.squashMerge('https://github.com/acme/web/pull/4')).rejects.toThrow(/which commit/);
    expect(calls.some((a) => a[1] === 'merge')).toBe(false);
  });

  it('never calls gh or GitHub on a token change while the watch is off (tests, no GitHub)', async () => {
    const creds = new CredentialCache();
    creds.set({ github: 'stored-token' });
    const run = vi.fn<Runner>(async () => ({ code: 0, stdout: '', stderr: '' }));
    const fetch = vi.fn<GitHubFetch>();
    const w = new ReviewRequestWatch({ workspaces: () => [], creds, run, gh: 'gh', fetch, apiBase: 'http://stand-in', refreshInbox: () => undefined, notify: vi.fn(), settings: memory(), audit: vi.fn() });
    creds.set({ github: 'other-token' });
    w.credentialsChanged();
    await new Promise((r) => setTimeout(r, 50));
    expect(run).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    w.dispose();
  });

  it('does not show what a check found with a token that was removed while it ran, and checks again at once', async () => {
    const creds = new CredentialCache();
    creds.set({ github: 'stored-token' });
    let release: (() => void) | null = null;
    const fetch: GitHubFetch = async (url, init) => {
      const answer = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
      if (url.endsWith('/graphql')) {
        // The token is removed while this request is on its way.
        await new Promise<void>((r) => (release = r));
        void init;
        return answer(200, { data: { viewer: { login: 'me', pullRequests: { nodes: [] } }, search: { nodes: [{ number: 9, title: 'Secret repo', url: 'https://github.com/acme/private/pull/9' }] } } });
      }
      return answer(404, { message: 'Not Found' });
    };
    const w = new ReviewRequestWatch({ workspaces: () => [], creds, run: vi.fn<Runner>(), gh: null, fetch, apiBase: 'http://stand-in', refreshInbox: () => undefined, notify: vi.fn(), settings: memory(), audit: vi.fn() });
    const first = w.poll();
    await vi.waitFor(() => expect(release).not.toBeNull());
    creds.set({});
    w.credentialsChanged();
    release!();
    await first;
    await vi.waitFor(() => expect(w.status().via).toBe('none'));
    expect(w.inbox()).toEqual([]);
  });
});
