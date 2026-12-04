import { RpcError, type AuditEntry, type GitHubWatchStatus, type NeedsYouItem, type Workspace } from '@ade/contracts';
import type { CredentialCache, Runner } from './connectors.ts';

/** How often ADE asks GitHub for pull requests that need the user. */
export const REVIEW_POLL_MS = 3 * 60_000;

/** Settings keys: what was already notified, and reviews the user dismissed. */
const NOTIFIED_KEY = 'github.notified';
const DISMISSED_KEY = 'github.dismissedReviews';

export interface GhReview {
  author?: { login?: string };
  state?: string;
  submittedAt?: string;
}

export interface GhPullRequest {
  number: number;
  title: string;
  url: string;
  createdAt?: string;
  isDraft?: boolean;
  author?: { login?: string };
  headRefOid?: string;
  reviewDecision?: string | null;
  latestReviews?: GhReview[];
}

export interface Found {
  /** The workspace the pull requests were found in, or null for the account-wide search. */
  workspace: Workspace | null;
  requested: GhPullRequest[];
  mine: GhPullRequest[];
}

/** An HTTP request to the GitHub REST API, used only when `gh` is not installed and a GitHub token is stored. */
export type GitHubFetch = (
  url: string,
  init: { method?: string; headers: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** How many of the user's own open pull requests the token path reads reviews for, newest first (2 requests each at most). */
export const TOKEN_OWN_LIMIT = 30;

interface RestReview {
  user?: { login?: string } | null;
  state?: string;
  submitted_at?: string | null;
}

/**
 * The newest submitted review of each reviewer, from a REST `GET /pulls/{n}/reviews` answer, in the shape of gh's
 * `latestReviews`. Pending reviews do not count. Pure.
 */
export function latestReviewsFrom(body: unknown): GhReview[] {
  const latest = new Map<string, GhReview>();
  for (const r of Array.isArray(body) ? (body as RestReview[]) : []) {
    const login = r.user?.login;
    if (!login || !r.state || r.state === 'PENDING' || !r.submitted_at) continue;
    const seen = latest.get(login);
    if (!seen || (seen.submittedAt ?? '') <= r.submitted_at) latest.set(login, { author: { login }, state: r.state, submittedAt: r.submitted_at });
  }
  return [...latest.values()];
}

/** owner, repo and number from a pull request URL. Pure. */
export function pullOf(url: string): { owner: string; repo: string; number: number } | null {
  const m = /github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(url);
  return m ? { owner: m[1]!, repo: m[2]!, number: Number(m[3]) } : null;
}

/** The GitHub REST API; tests point it at a stand-in. */
export const GITHUB_API = 'https://api.github.com';

interface SearchItem {
  number?: number;
  title?: string;
  html_url?: string;
  created_at?: string;
  draft?: boolean;
  user?: { login?: string } | null;
}

/** Pull requests from a REST `GET /search/issues` answer, in the shape `gh` gives. Pure. */
export function fromSearchItems(body: unknown): GhPullRequest[] {
  const items = (body as { items?: SearchItem[] } | null)?.items ?? [];
  return items
    .filter((i): i is SearchItem & { number: number; html_url: string } => typeof i.number === 'number' && typeof i.html_url === 'string')
    .map((i) => ({
      number: i.number,
      title: i.title ?? '',
      url: i.html_url,
      ...(i.created_at ? { createdAt: i.created_at } : {}),
      isDraft: !!i.draft,
      ...(i.user?.login ? { author: { login: i.user.login } } : {}),
    }));
}

export interface ReviewRequestDeps {
  workspaces: () => Workspace[];
  creds: CredentialCache;
  run: Runner;
  /** The GitHub CLI, or null when it is not installed: then review requests come from the REST API with the stored token. */
  gh: string | null;
  /** For the REST API fallback; without it (or without a stored token) and without `gh`, this watch does nothing. */
  fetch?: GitHubFetch;
  apiBase?: string;
  refreshInbox: () => void;
  /** After each round: the GitHub CLI state and what was used, for the Coding CLIs popover. */
  onStatus?: (status: GitHubWatchStatus) => void;
  /** A desktop (and Telegram) notification; clicking it opens the Needs-you inbox. */
  notify: (title: string, body: string) => void;
  settings: { get<T>(key: string, fallback: T): T; set(key: string, value: unknown): void };
  audit: (entry: Omit<AuditEntry, 'id' | 'ts'>) => void;
}

/** "owner/repo" from a pull request URL, or null. Pure. */
export const repoOf = (url: string): string | null => /github\.com\/([^/]+\/[^/]+)\/pull\/\d+/.exec(url)?.[1] ?? null;

const STATE_WORDS: Record<string, string> = {
  APPROVED: 'Approved',
  CHANGES_REQUESTED: 'Changes requested',
  COMMENTED: 'Commented',
  DISMISSED: 'Review dismissed',
};

/** Reviews by people other than the author, newest first. Pending (unsubmitted) reviews do not count. Pure. */
export function othersReviews(pr: GhPullRequest): GhReview[] {
  const me = pr.author?.login;
  return (pr.latestReviews ?? [])
    .filter((r) => r.state && r.state !== 'PENDING' && r.author?.login !== me)
    .sort((a, b) => (b.submittedAt ?? '').localeCompare(a.submittedAt ?? ''));
}

/** A line saying how the pull request was reviewed: "Approved by alice, bob". Pure. */
export function reviewSummary(pr: GhPullRequest): string {
  const reviews = othersReviews(pr);
  const state = (pr.reviewDecision && STATE_WORDS[pr.reviewDecision]) || STATE_WORDS[reviews[0]?.state ?? ''] || 'Reviewed';
  const who = [...new Set(reviews.map((r) => r.author?.login).filter(Boolean))].join(', ');
  return who ? `${state} by ${who}` : state;
}

/**
 * The inbox items for one round, one per pull request across workspaces. `review`: someone asks the user for a
 * review. `reviewed`: the user's own pull request has a review from someone else, keyed by its latest review so
 * a dismissed one comes back when a new review arrives. Pure.
 */
export function toInboxItems(found: Found[], dismissed: ReadonlySet<string> = new Set()): NeedsYouItem[] {
  const seen = new Map<string, NeedsYouItem>();
  for (const { workspace, requested, mine } of found) {
    const repo = (url: string) => repoOf(url) ?? workspace?.name ?? 'GitHub';
    for (const pr of requested) {
      const id = `review:${pr.url}`;
      if (!pr.url || seen.has(id)) continue;
      const by = pr.author?.login ? ` by ${pr.author.login}` : '';
      seen.set(id, {
        id,
        sessionId: '',
        sessionTitle: `${repo(pr.url)}${by}`,
        kind: 'review',
        title: `#${pr.number} ${pr.title}${pr.isDraft ? ' (draft)' : ''}`,
        url: pr.url,
        createdAt: pr.createdAt ?? new Date().toISOString(),
      });
    }
    for (const pr of mine) {
      const id = `reviewed:${pr.url}`;
      const latest = othersReviews(pr)[0];
      if (!pr.url || !latest || seen.has(id)) continue;
      const reviewKey = `${pr.url}@${latest.submittedAt ?? ''}`;
      if (dismissed.has(reviewKey)) continue;
      seen.set(id, {
        id,
        sessionId: '',
        sessionTitle: `${repo(pr.url)} · ${reviewSummary(pr)}`,
        kind: 'reviewed',
        title: `#${pr.number} ${pr.title}${pr.isDraft ? ' (draft)' : ''}`,
        url: pr.url,
        reviewKey,
        createdAt: latest.submittedAt ?? new Date().toISOString(),
      });
    }
  }
  return [...seen.values()];
}

/** What a notification is keyed by: a review request once, a reviewed pull request once per new review. Pure. */
const notifyKey = (i: NeedsYouItem) => (i.kind === 'reviewed' ? `reviewed:${i.reviewKey}` : i.id);

/**
 * AP-07, AP-08: pull requests that need the user, in the Needs-you inbox. ADE asks `gh` at start-up and every three
 * minutes, with the user's own `gh` login when it is signed in and otherwise the stored GitHub token. Review requests
 * come from one account-wide search (every repository, team requests included); the user's own pull requests, once
 * someone reviewed them, from each workspace folder. New ones notify. Without `gh`, review requests come from the
 * GitHub REST API with the GitHub token stored in Settings, and so do the user's own reviewed pull requests (in any
 * repository, the newest 30) and Squash and merge.
 * Without `gh` and without a token nothing runs. The only write is `squashMerge`, and only when the user presses its button.
 */
export class ReviewRequestWatch {
  private items: NeedsYouItem[] = [];
  /** Where each pull request was found, so `gh` runs in a folder of that repository. */
  private folders = new Map<string, Workspace>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private running: Promise<void> | null = null;
  private disposed = false;

  constructor(private readonly deps: ReviewRequestDeps) {
    this.state = { cli: deps.gh ? 'checking' : 'not-installed', via: 'none', checkedAt: null, ok: false, found: 0, seq: 0 };
  }

  inbox(): NeedsYouItem[] {
    return this.items;
  }

  private state: GitHubWatchStatus;

  status(): GitHubWatchStatus {
    return this.state;
  }

  /** Publishes a change. `checked`: a round ended, so the time and count are new too. */
  private publish(next: Partial<GitHubWatchStatus>, checked: boolean): void {
    this.state = { ...this.state, ...next, ...(checked ? { checkedAt: new Date().toISOString(), found: this.items.length } : {}), seq: this.state.seq + 1 };
    this.deps.onStatus?.(this.state);
  }

  private report(next: Partial<GitHubWatchStatus>): void {
    this.publish(next, true);
  }

  /** True when a round can ask anything: `gh` is installed, or the REST fallback is wired (a token may come later). */
  private get usable(): boolean {
    return !!this.deps.gh || !!this.deps.fetch;
  }

  start(): void {
    if (!this.usable || this.timer) return;
    void this.poll();
    this.timer = setInterval(() => void this.poll(), REVIEW_POLL_MS);
    this.timer.unref?.();
  }

  /** One round over every workspace. A failing workspace (no GitHub remote) is skipped. */
  poll(): Promise<void> {
    if (!this.usable || this.disposed) return Promise.resolve();
    this.running ??= this.round().finally(() => (this.running = null));
    return this.running;
  }

  /**
   * Which login `gh` runs with, settled each round: the user's own `gh` login when it is signed in, otherwise the
   * GitHub token stored in Settings. The user's own login comes first because a stored token may see less (a
   * fine-grained token sees one owner only, and GitHub then answers with an empty list, not an error).
   */
  private ghLogin: 'own' | 'token' = 'own';

  private env() {
    const token = this.ghLogin === 'token' ? this.deps.creds.get('github') : null;
    return { ...process.env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0', ...(token ? { GH_TOKEN: token } : {}) };
  }

  private async list(cwd: string, search: string, fields: string): Promise<GhPullRequest[] | null> {
    const res = await this.deps.run(this.deps.gh!, ['pr', 'list', '--search', search, '--state', 'open', '--limit', '50', '--json', fields], this.env(), cwd);
    if (res.code !== 0) return null;
    return JSON.parse(res.stdout || '[]') as GhPullRequest[];
  }

  /**
   * Review requests across the whole account (every repository, not only open workspaces), including requests to a
   * team the user is in. Null when the search fails (offline, or a `gh` without `search prs`).
   */
  private async requestedAnywhere(): Promise<GhPullRequest[] | null> {
    const res = await this.deps
      .run(this.deps.gh!, ['search', 'prs', '--review-requested=@me', '--state=open', '--limit', '100', '--json', 'number,title,url,createdAt,isDraft,author'], this.env())
      .catch(() => ({ code: 1, stdout: '', stderr: '' }));
    if (res.code !== 0) return null;
    try {
      return JSON.parse(res.stdout || '[]') as GhPullRequest[];
    } catch {
      return null;
    }
  }

  /** The GitHub REST API with the stored token: a JSON request that throws with GitHub's own message on refusal. */
  private api(token: string) {
    const base = this.deps.apiBase ?? GITHUB_API;
    const headers: Record<string, string> = { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'ADE' };
    return async (path: string, send?: { method: string; body: unknown }): Promise<unknown> => {
      const res = await this.deps.fetch!(`${base}${path}`, {
        ...(send ? { method: send.method, body: JSON.stringify(send.body) } : {}),
        headers: send ? { ...headers, 'Content-Type': 'application/json' } : headers,
        signal: AbortSignal.timeout(15_000),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error((body as { message?: string } | null)?.message ?? `GitHub answered ${res.status}`);
      return body;
    };
  }

  /**
   * Without `gh`: both lists from the GitHub REST API with the stored token. The login comes from `GET /user`; review
   * requests from `GET /search/issues` (team requests included); the user's own open pull requests from the same
   * search, then each one's reviews (`GET /pulls/{n}/reviews`) and, once someone else reviewed it, its head
   * (`GET /pulls/{n}`) so a squash merge only merges what was shown. Null when GitHub cannot be reached or refuses.
   */
  private async foundWithToken(token: string): Promise<{ requested: GhPullRequest[]; mine: GhPullRequest[] } | null> {
    const get = this.api(token);
    try {
      const login = ((await get('/user')) as { login?: string } | null)?.login;
      if (!login) return null;
      const search = async (q: string, order = '') => fromSearchItems(await get(`/search/issues?q=${encodeURIComponent(`is:pr is:open archived:false ${q}`)}${order}&per_page=100`));
      const requested = await search(`review-requested:${login}`);
      const authored = (await search(`author:${login}`, '&sort=updated&order=desc')).slice(0, TOKEN_OWN_LIMIT);
      const mine: GhPullRequest[] = [];
      for (const pr of authored) {
        if (this.disposed) return null;
        const at = pullOf(pr.url);
        if (!at) continue;
        const path = `/repos/${at.owner}/${at.repo}/pulls/${at.number}`;
        const withReviews: GhPullRequest = { ...pr, author: { login }, latestReviews: latestReviewsFrom(await get(`${path}/reviews?per_page=100`)) };
        if (othersReviews(withReviews).length) withReviews.headRefOid = ((await get(path)) as { head?: { sha?: string } } | null)?.head?.sha ?? '';
        mine.push(withReviews);
      }
      return { requested, mine };
    } catch {
      return null;
    }
  }

  private async roundWithToken(): Promise<void> {
    const token = this.deps.creds.get('github');
    // No token: nothing to ask with, and whatever was shown goes (as when signing out of `gh`).
    if (!token) {
      this.replace([], false);
      return this.report({ via: 'none', ok: false });
    }
    const found = await this.foundWithToken(token);
    // Offline or refused: keep what was shown rather than flashing it away.
    if (this.disposed) return;
    if (!found) return this.report({ via: 'token', ok: false });
    this.folders = new Map();
    this.heads = new Map(found.mine.map((pr) => [pr.url, pr.headRefOid ?? ''] as const));
    this.replace(toInboxItems([{ workspace: null, ...found }], new Set(this.deps.settings.get<string[]>(DISMISSED_KEY, []))), true);
    this.report({ via: 'token', ok: true });
  }

  private async round(): Promise<void> {
    if (!this.deps.gh) return this.roundWithToken();
    const gh = this.deps.gh;
    // Only for a signed-in user: the user's own `gh` login first, else the stored token. Neither clears the items.
    this.ghLogin = 'own';
    const signedIn = (await this.deps.run(gh, ['auth', 'status'], this.env()).catch(() => ({ code: 1 }))).code === 0;
    const cli = signedIn ? 'ready' : 'needs-sign-in';
    if (!signedIn) {
      if (!this.deps.creds.get('github')) {
        this.replace([], false);
        return this.report({ cli, via: 'none', ok: false });
      }
      this.ghLogin = 'token';
    }
    const via = signedIn ? 'gh' : 'gh-token';
    // Said at once: reading every workspace can take a while, and the GitHub CLI row should not wait for it.
    this.publish({ cli, via }, false);
    const found: Found[] = [];
    // Requests come from one account-wide search, so a review asked in a repository that is not open in ADE still
    // shows. Only when that search fails does ADE fall back to asking in each workspace folder.
    const anywhere = await this.requestedAnywhere();
    if (anywhere) found.push({ workspace: null, requested: anywhere, mine: [] });
    const workspaces = this.deps.workspaces();
    for (const workspace of workspaces) {
      if (this.disposed) return;
      try {
        const requested = anywhere ? [] : await this.list(workspace.rootPath, 'review-requested:@me', 'number,title,url,createdAt,isDraft,author');
        if (!requested) continue;
        const mine = await this.list(workspace.rootPath, 'author:@me', 'number,title,url,createdAt,isDraft,author,headRefOid,reviewDecision,latestReviews');
        if (!mine && !anywhere) continue;
        found.push({ workspace, requested, mine: mine ?? [] });
      } catch {
        // Not a GitHub repository, or the folder is gone.
      }
    }
    // When nothing could be reached (offline, GitHub down), keep what was shown rather than flashing it away.
    if (this.disposed) return;
    if (found.length === 0) return this.report({ cli, via, ok: false });
    this.folders = new Map(found.flatMap((f) => (f.workspace ? [...f.requested, ...f.mine].map((pr) => [pr.url, f.workspace!] as const) : [])));
    this.heads = new Map(found.flatMap((f) => f.mine.map((pr) => [pr.url, pr.headRefOid ?? ''] as const)));
    this.replace(toInboxItems(found, new Set(this.deps.settings.get<string[]>(DISMISSED_KEY, []))), true);
    this.report({ cli, via, ok: true });
  }

  private heads = new Map<string, string>();

  /** Notifies what is new since the last round. The very first round only remembers, so a start-up is quiet. */
  private announce(next: NeedsYouItem[]): void {
    const stored = this.deps.settings.get<string[] | null>(NOTIFIED_KEY, null);
    const keys = next.map(notifyKey);
    if (stored) {
      const known = new Set(stored);
      for (const item of next.filter((i) => !known.has(notifyKey(i)))) {
        if (item.kind === 'review') this.deps.notify('A pull request needs your review', `${item.title} (${item.sessionTitle})`);
        else this.deps.notify('Your pull request was reviewed', `${item.title} (${item.sessionTitle})`);
      }
    }
    this.deps.settings.set(NOTIFIED_KEY, keys);
  }

  private replace(next: NeedsYouItem[], fresh: boolean): void {
    if (this.disposed) return;
    if (fresh) this.announce(next);
    const same = next.length === this.items.length && next.every((n, i) => n.id === this.items[i]?.id && n.title === this.items[i]?.title && n.sessionTitle === this.items[i]?.sessionTitle);
    this.items = next;
    if (!same) this.deps.refreshInbox();
  }

  private drop(url: string): void {
    this.items = this.items.filter((i) => i.url !== url);
    this.deps.refreshInbox();
  }

  /**
   * AP-08: squash and merge one of the user's reviewed pull requests, on the user's explicit action only. It merges
   * the head ADE showed (`--match-head-commit`), so commits pushed after the last round make GitHub refuse.
   */
  async squashMerge(url: string): Promise<void> {
    const item = this.items.find((i) => i.kind === 'reviewed' && i.url === url);
    const token = this.deps.creds.get('github');
    if (!this.deps.gh && !(this.deps.fetch && token)) throw new RpcError('no_gh', 'The GitHub CLI (gh) is not installed and no GitHub token is stored in Settings.');
    if (!item) throw new RpcError('not_found', 'That pull request is no longer waiting on you.');
    const workspace = this.folders.get(url);
    const head = this.heads.get(url);
    if (!this.deps.gh) return this.squashWithToken(url, token!, head);
    const args = ['pr', 'merge', url, '--squash', ...(head ? ['--match-head-commit', head] : [])];
    const res = await this.deps.run(this.deps.gh, args, this.env(), workspace?.rootPath);
    if (res.code !== 0) throw new RpcError('merge_failed', `GitHub did not merge the pull request: ${(res.stderr || res.stdout).trim().slice(0, 1000)}`);
    this.deps.audit({ workspaceId: workspace?.id ?? null, sessionId: null, actor: 'user', action: 'github.pull_request.squash_merged', detail: { url, head: head ?? null } });
    this.drop(url);
  }

  /** AP-08 without `gh`: `PUT /pulls/{n}/merge` (squash) with the head that was shown, so newer commits make GitHub refuse. */
  private async squashWithToken(url: string, token: string, head: string | undefined): Promise<void> {
    const at = pullOf(url);
    if (!at) throw new RpcError('not_found', 'That is not a GitHub pull request address.');
    try {
      await this.api(token)(`/repos/${at.owner}/${at.repo}/pulls/${at.number}/merge`, { method: 'PUT', body: { merge_method: 'squash', ...(head ? { sha: head } : {}) } });
    } catch (err) {
      throw new RpcError('merge_failed', `GitHub did not merge the pull request: ${(err as Error).message.slice(0, 1000)}`);
    }
    this.deps.audit({ workspaceId: null, sessionId: null, actor: 'user', action: 'github.pull_request.squash_merged', detail: { url, head: head ?? null } });
    this.drop(url);
  }

  /** Hides a reviewed pull request until someone reviews it again. */
  dismiss(url: string): void {
    const item = this.items.find((i) => i.kind === 'reviewed' && i.url === url);
    if (!item?.reviewKey) return;
    const dismissed = this.deps.settings.get<string[]>(DISMISSED_KEY, []).filter((k) => !k.startsWith(`${url}@`));
    this.deps.settings.set(DISMISSED_KEY, [...dismissed, item.reviewKey].slice(-200));
    this.drop(url);
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
