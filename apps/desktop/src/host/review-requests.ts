import { GITHUB_CHECK_SETTING, readGitHubCheckMinutes, RpcError, type AuditEntry, type GitHubWatchStatus, type NeedsYouItem, type Workspace } from '@ade/contracts';
import type { CredentialCache, Runner } from './connectors.ts';
import { fromPulseQuery, PULSE_QUERY, pulseChanges, type PulseMemory } from './pull-pulse.ts';

/** How often ADE asks GitHub for pull requests that need the user, unless Settings says otherwise (AP-16). */
export const REVIEW_POLL_MS = 3 * 60_000;

/** AP-16: what the last check saw of the user's own pull requests (state and checks), to notice what changed. */
const PULSE_KEY = 'github.pullPulse';

/** Settings keys: what was already notified, and reviews the user dismissed. */
const NOTIFIED_KEY = 'github.notified';
const DISMISSED_KEY = 'github.dismissedReviews';
/** When each notified key and each dismissed review request was last seen in a round (epoch ms), to forget them only after a long absence. */
const NOTIFIED_SEEN_KEY = 'github.notifiedSeen';
const DISMISSED_SEEN_KEY = 'github.dismissedSeen';
/** True once a round ran with the user's own `gh` login: a round with the stored token then may see less, so it forgets nothing. */
const OWN_LOGIN_KEY = 'github.ownLoginUsed';

/** How long a notified pull request or a dismissed review request must be missing from every round before ADE forgets it. */
export const FORGET_AFTER_MS = 24 * 60 * 60_000;
/** The most notified keys and dismissals ADE keeps. */
const REMEMBER_AT_MOST = 500;

/**
 * Which of the `stored` keys to keep, and when each was last seen: a key in this round (`present`) is seen now, one
 * without a time starts its absence now, and with `prune` a key missing for longer than `FORGET_AFTER_MS` goes. One
 * round that misses a pull request (GitHub's search lags, a page was short) therefore forgets nothing. Pure.
 */
export function remembered(stored: readonly string[], present: ReadonlySet<string>, seen: unknown, now: number, prune: boolean): { keep: string[]; seen: Record<string, number> } {
  const times = seen && typeof seen === 'object' && !Array.isArray(seen) ? (seen as Record<string, unknown>) : {};
  const out: Record<string, number> = {};
  const keep = stored.filter((k) => {
    const was = times[k];
    const at = present.has(k) ? now : typeof was === 'number' && Number.isFinite(was) && was <= now ? was : now;
    if (prune && now - at > FORGET_AFTER_MS) return false;
    out[k] = at;
    return true;
  });
  return { keep, seen: out };
}

export interface GhReview {
  author?: { login?: string };
  /** Who wrote it, when GitHub said: `gh pr list` gives a login only, so there it stays unknown. */
  by?: 'person' | 'bot';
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
  /** People whose review is asked for now, also again after an earlier one. */
  reviewRequests?: { login?: string }[];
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
  user?: { login?: string; type?: string } | null;
  state?: string;
  submitted_at?: string | null;
}

/** Person or bot, from GitHub's account type (`User`, `Bot`, `Mannequin`, ...); nothing when it did not say. Pure. */
const writtenBy = (type: string | undefined): Pick<GhReview, 'by'> => (type ? { by: type === 'Bot' ? 'bot' : 'person' } : {});

const isOpinion = (state: string | undefined) => state === 'APPROVED' || state === 'CHANGES_REQUESTED';

/** One review per person: the opinion stands when they only comment after it. Pure. */
function standing(reviews: GhReview[]): GhReview[] {
  const of = new Map<string, GhReview>();
  for (const r of reviews) {
    const login = r.author?.login ?? '';
    const seen = of.get(login);
    if (!seen || (isOpinion(r.state) && !isOpinion(seen.state))) of.set(login, r);
  }
  return [...of.values()];
}

/**
 * The newest submitted review of each reviewer, where a comment does not replace an approval or a request for changes, from a REST `GET /pulls/{n}/reviews` answer, in the shape of gh's
 * `latestReviews`. Pending reviews do not count. Pure.
 */
export function latestReviewsFrom(body: unknown): GhReview[] {
  const latest = new Map<string, GhReview>();
  for (const r of Array.isArray(body) ? (body as RestReview[]) : []) {
    const login = r.user?.login;
    if (!login || !r.state || r.state === 'PENDING' || !r.submitted_at) continue;
    const seen = latest.get(login);
    if (seen && r.state === 'COMMENTED' && isOpinion(seen.state)) continue;
    if (!seen || (seen.submittedAt ?? '') <= r.submitted_at || (isOpinion(r.state) && seen.state === 'COMMENTED')) latest.set(login, { author: { login }, ...writtenBy(r.user?.type), state: r.state, submittedAt: r.submitted_at });
  }
  return [...latest.values()];
}

/** owner, repo and number from a pull request URL. Pure. */
export function pullOf(url: string): { owner: string; repo: string; number: number } | null {
  const m = /github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(url);
  return m ? { owner: m[1]!, repo: m[2]!, number: Number(m[3]) } : null;
}

/** Longest a single `gh` call in a round may take before the round gives up on it (offline, a hung proxy). */
export const GH_CALL_TIMEOUT_MS = 30_000;

/** Settings-list prefix for a review request the user dismissed; kept while the request stands. */
const REQUEST_DISMISSED = 'requested:';

/**
 * Both lists in one GitHub GraphQL query: the user's newest open pull requests in any repository with their head,
 * review decision and latest reviews, and every open pull request asking the user (or the user's team) for a review.
 * Schema: GitHub's GraphQL API (`viewer.pullRequests`, `search(type: ISSUE)`, `PullRequest.latestReviews`,
 * `PullRequest.latestOpinionatedReviews` (approvals and requests for changes that a later comment does not hide),
 * `PullRequest.reviewRequests`, `Actor.__typename`).
 */
export const PULLS_QUERY = `query {
  viewer { login pullRequests(states: OPEN, first: 30, orderBy: {field: UPDATED_AT, direction: DESC}) { nodes {
    number title url createdAt isDraft headRefOid reviewDecision author { login }
    reviewRequests(first: 50) { nodes { requestedReviewer { ... on User { login } } } }
    latestOpinionatedReviews(first: 50) { nodes { author { __typename login } state submittedAt } }
    latestReviews(first: 50) { nodes { author { __typename login } state submittedAt } } } } }
  search(query: "is:pr is:open archived:false review-requested:@me", type: ISSUE, first: 100) { nodes {
    ... on PullRequest { number title url createdAt isDraft author { login } } } }
}`;

interface GqlPull {
  number?: number;
  title?: string;
  url?: string;
  createdAt?: string;
  isDraft?: boolean;
  headRefOid?: string;
  reviewDecision?: string | null;
  author?: { login?: string } | null;
  reviewRequests?: { nodes?: ({ requestedReviewer?: { login?: string } | null } | null)[] } | null;
  latestOpinionatedReviews?: GqlPull['latestReviews'];
  latestReviews?: { nodes?: ({ author?: { __typename?: string; login?: string } | null; state?: string; submittedAt?: string | null } | null)[] } | null;
}

/** The people among the requested reviewers (a team has no login). Pure. */
const askedLogins = (list: ({ login?: string } | null | undefined)[]): { login: string }[] => list.flatMap((r) => (r?.login ? [{ login: r.login }] : []));

/** Both lists from a `PULLS_QUERY` answer, in the shape `gh` gives; null when the answer has errors or no data. Pure. */
export function fromPullsQuery(body: unknown): { requested: GhPullRequest[]; mine: GhPullRequest[] } | null {
  const b = body as { data?: { viewer?: { login?: string; pullRequests?: { nodes?: (GqlPull | null)[] } }; search?: { nodes?: (GqlPull | null)[] } }; errors?: unknown[] } | null;
  if (!b?.data?.viewer || (b.errors && b.errors.length)) return null;
  const pull = (n: GqlPull | null | undefined): GhPullRequest | null =>
    n && typeof n.number === 'number' && typeof n.url === 'string'
      ? { number: n.number, title: n.title ?? '', url: n.url, ...(n.createdAt ? { createdAt: n.createdAt } : {}), isDraft: !!n.isDraft, ...(n.author?.login ? { author: { login: n.author.login } } : {}) }
      : null;
  const requested = (b.data.search?.nodes ?? []).map(pull).filter((p): p is GhPullRequest => !!p);
  const login = b.data.viewer.login;
  const mine = (b.data.viewer.pullRequests?.nodes ?? []).flatMap((n) => {
    const p = pull(n);
    if (!p || !n) return [];
    const latestReviews = standing([...(n.latestOpinionatedReviews?.nodes ?? []), ...(n.latestReviews?.nodes ?? [])].flatMap((r) => (r?.state ? [{ author: { login: r.author?.login ?? '' }, ...writtenBy(r.author?.__typename), state: r.state, ...(r.submittedAt ? { submittedAt: r.submittedAt } : {}) }] : [])));
    return [{ ...p, ...(login ? { author: { login } } : {}), headRefOid: n.headRefOid ?? '', reviewDecision: n.reviewDecision ?? null, latestReviews, reviewRequests: askedLogins((n.reviewRequests?.nodes ?? []).map((r) => r?.requestedReviewer)) }];
  });
  return { requested, mine };
}

/**
 * Pull requests from `gh pr list` or `gh search prs` output: null unless it is a JSON list, and only entries with a
 * number and a URL (a rate-limit or error object, or a stray warning, must not break the round). Pure.
 */
export function pullList(stdout: string): GhPullRequest[] | null {
  let data: unknown;
  try {
    data = JSON.parse(stdout || '[]');
  } catch {
    return null;
  }
  if (!Array.isArray(data)) return null;
  return data.filter((p): p is GhPullRequest => !!p && typeof p === 'object' && typeof (p as GhPullRequest).number === 'number' && typeof (p as GhPullRequest).url === 'string');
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
  /**
   * A desktop (and Telegram) notification; clicking it opens the Needs-you inbox, or the review request `reviewUrl`
   * (AP-14), or with `openUrl` that GitHub page in the browser (AP-16).
   */
  notify: (title: string, body: string, reviewUrl?: string, openUrl?: string) => void;
  settings: { get<T>(key: string, fallback: T): T; set(key: string, value: unknown): void };
  audit: (entry: Omit<AuditEntry, 'id' | 'ts'>) => void;
}

/** "owner/repo" from a pull request URL, or null. Pure. */
export const repoOf = (url: string): string | null => /github\.com\/([^/]+\/[^/]+)\/pull\/\d+/.exec(url)?.[1] ?? null;

type ReviewOutcome = NonNullable<NeedsYouItem['outcome']>;

const OUTCOMES: Record<ReviewOutcome, { state: string; words: string; notice: string }> = {
  'changes-requested': { state: 'CHANGES_REQUESTED', words: 'Changes requested', notice: 'Changes were requested on your pull request' },
  approved: { state: 'APPROVED', words: 'Approved', notice: 'Your pull request was approved' },
  commented: { state: 'COMMENTED', words: 'Commented', notice: 'Someone commented on your pull request' },
};

/**
 * The reviews that stand, newest first: an approval, a request for changes or a comment by a person other than the
 * author. Left out: bots (automatic reviews), reviews GitHub dismissed or that were never submitted, and people whose
 * review is asked for again. A comment counts only when GitHub said a person wrote it. Pure.
 */
export function othersReviews(pr: GhPullRequest): GhReview[] {
  const me = pr.author?.login;
  const askedAgain = new Set((pr.reviewRequests ?? []).map((r) => r.login));
  return (pr.latestReviews ?? [])
    .filter((r) => {
      const login = r.author?.login;
      if (r.by === 'bot' || login?.endsWith('[bot]') || login === me || (login && askedAgain.has(login))) return false;
      return r.state === 'APPROVED' || r.state === 'CHANGES_REQUESTED' || (r.state === 'COMMENTED' && r.by === 'person');
    })
    .sort((a, b) => (b.submittedAt ?? '').localeCompare(a.submittedAt ?? ''));
}

/** What the standing reviews add up to: changes requested before approved before commented; null with none. Pure. */
export function reviewOutcome(pr: GhPullRequest): ReviewOutcome | null {
  const states = new Set(othersReviews(pr).map((r) => r.state));
  return (Object.keys(OUTCOMES) as ReviewOutcome[]).find((o) => states.has(OUTCOMES[o].state)) ?? null;
}

/** A line saying how the pull request was reviewed, naming only who did that: "Approved by alice". Pure. */
export function reviewSummary(pr: GhPullRequest): string {
  const outcome = reviewOutcome(pr);
  if (!outcome) return 'Not reviewed';
  const { state, words } = OUTCOMES[outcome];
  const who = [...new Set(othersReviews(pr).flatMap((r) => (r.state === state && r.author?.login ? [r.author.login] : [])))].join(', ');
  // GitHub still wants a review: too few approvals, or not from a code owner.
  const more = pr.reviewDecision === 'REVIEW_REQUIRED' && outcome !== 'changes-requested' ? (outcome === 'approved' ? ', more approvals needed' : ', not approved yet') : '';
  return `${words}${who ? ` by ${who}` : ''}${more}`;
}

/**
 * The inbox items for one round, one per pull request across workspaces. `review`: someone asks the user for a
 * review. `reviewed`: the user's own pull request has a standing review from another person (`othersReviews`), keyed by
 * the latest one so a dismissed item comes back when a new review arrives. Pure.
 */
export function toInboxItems(found: Found[], dismissed: ReadonlySet<string> = new Set()): NeedsYouItem[] {
  const seen = new Map<string, NeedsYouItem>();
  for (const { workspace, requested, mine } of found) {
    const repo = (url: string) => repoOf(url) ?? workspace?.name ?? 'GitHub';
    for (const pr of requested) {
      const id = `review:${pr.url}`;
      if (!pr.url || seen.has(id) || dismissed.has(`${REQUEST_DISMISSED}${pr.url}`)) continue;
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
      const outcome = reviewOutcome(pr);
      if (!pr.url || !latest || !outcome || seen.has(id)) continue;
      const reviewKey = `${pr.url}@${latest.submittedAt ?? ''}`;
      if (coveredBy(dismissed, reviewKey)) continue;
      seen.set(id, {
        id,
        sessionId: '',
        sessionTitle: `${repo(pr.url)} · ${reviewSummary(pr)}`,
        kind: 'reviewed',
        title: `#${pr.number} ${pr.title}${pr.isDraft ? ' (draft)' : ''}`,
        url: pr.url,
        reviewKey,
        outcome,
        createdAt: latest.submittedAt ?? new Date().toISOString(),
      });
    }
  }
  return [...seen.values()];
}

/**
 * True when `known` holds this "url@time" key or one of the same pull request with a later time: the latest review that
 * counts can go back in time (a later one was dismissed, or came from a bot), which is not news. Pure.
 */
function coveredBy(known: ReadonlySet<string>, key: string): boolean {
  if (known.has(key)) return true;
  const at = key.lastIndexOf('@');
  if (at < 0) return false;
  const url = key.slice(0, at + 1);
  for (const k of known) if (k.startsWith(url) && k > key) return true;
  return false;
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
  private timer: ReturnType<typeof setTimeout> | null = null;
  private started = false;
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

  /** False after a round with the stored token while the user's own `gh` login is the usual one: that round may see less. */
  private canForget(): boolean {
    return !(this.deps.gh && this.ghLogin === 'token' && this.deps.settings.get<boolean>(OWN_LOGIN_KEY, false) === true);
  }

  start(): void {
    if (!this.usable || this.started) return;
    this.started = true;
    void this.poll();
    this.schedule();
  }

  /** AP-16: the time between checks, from Settings (General), in milliseconds. */
  every(): number {
    return readGitHubCheckMinutes(this.deps.settings.get(GITHUB_CHECK_SETTING, null)) * 60_000;
  }

  /** The period the running timer was set with, so saving other settings does not push the next check back. */
  private period: number | null = null;

  /** The next check, one period from now; a new period applies at once. */
  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.period = null;
    if (this.disposed || !this.started) return;
    const period = this.every();
    this.period = period;
    this.timer = setTimeout(() => {
      void this.poll();
      this.schedule();
    }, period);
    this.timer.unref?.();
  }

  /** AP-16: a setting was saved: only a new check period makes the next check one new period from now. */
  settingsChanged(): void {
    if (this.timer && this.period === this.every()) return;
    this.schedule();
  }

  /** One round over every workspace. A failing workspace (no GitHub remote) is skipped. */
  poll(): Promise<void> {
    if (!this.usable || this.disposed) return Promise.resolve();
    this.running ??= this.round()
      .then(() => this.pulse(this.generation))
      .finally(() => (this.running = null));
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

  /** A `gh` call for a round: gives up after `GH_CALL_TIMEOUT_MS` (exit 124) so one hung call cannot stall the watch. */
  private gh(args: string[], cwd?: string): Promise<{ code: number; stdout: string; stderr: string }> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
      timer = setTimeout(() => resolve({ code: 124, stdout: '', stderr: 'timed out' }), GH_CALL_TIMEOUT_MS);
      timer.unref?.();
    });
    const call = this.deps.run(this.deps.gh!, args, this.env(), cwd).catch(() => ({ code: 1, stdout: '', stderr: '' }));
    return Promise.race([call, timeout]).finally(() => clearTimeout(timer));
  }

  /** Both lists with one `gh api graphql` call; null when it fails, and the round falls back to the searches. */
  private async foundWithGraphql(): Promise<{ requested: GhPullRequest[]; mine: GhPullRequest[] } | null> {
    const res = await this.gh(['api', 'graphql', '-f', `query=${PULLS_QUERY}`]);
    if (res.code !== 0) return null;
    try {
      return fromPullsQuery(JSON.parse(res.stdout || 'null'));
    } catch {
      return null;
    }
  }

  private async list(cwd: string, search: string, fields: string): Promise<GhPullRequest[] | null> {
    const res = await this.gh(['pr', 'list', '--search', search, '--state', 'open', '--limit', '50', '--json', fields], cwd);
    if (res.code !== 0) return null;
    return pullList(res.stdout);
  }

  /**
   * Review requests across the whole account (every repository, not only open workspaces), including requests to a
   * team the user is in. Null when the search fails (offline, or a `gh` without `search prs`).
   */
  private async requestedAnywhere(): Promise<GhPullRequest[] | null> {
    const res = await this.gh(['search', 'prs', '--review-requested=@me', '--state=open', '--limit', '100', '--json', 'number,title,url,createdAt,isDraft,author']);
    if (res.code !== 0) return null;
    return pullList(res.stdout);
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
    // One GraphQL request when the token may use it; otherwise the REST calls below.
    const quick = await get('/graphql', { method: 'POST', body: { query: PULLS_QUERY } })
      .then(fromPullsQuery)
      .catch(() => null);
    if (quick) return quick;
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
        if (othersReviews(withReviews).length) {
          const now = (await get(path)) as { head?: { sha?: string }; requested_reviewers?: { login?: string }[] } | null;
          withReviews.headRefOid = now?.head?.sha ?? '';
          withReviews.reviewRequests = askedLogins(now?.requested_reviewers ?? []);
        }
        mine.push(withReviews);
      }
      return { requested, mine };
    } catch {
      return null;
    }
  }

  private async roundWithToken(generation: number): Promise<void> {
    const token = this.deps.creds.get('github');
    // No token: nothing to ask with, and whatever was shown goes (as when signing out of `gh`).
    if (!token) {
      this.requestedUrls = new Set();
      this.replace([], false);
      return this.report({ via: 'none', ok: false });
    }
    const found = await this.foundWithToken(token);
    // Offline or refused: keep what was shown rather than flashing it away. The token changed meanwhile: the next round decides.
    if (this.disposed || generation !== this.generation) return;
    if (!found) return this.report({ via: 'token', ok: false });
    this.show([{ workspace: null, ...found }], true);
    this.report({ via: 'token', ok: true });
  }

  private async round(): Promise<void> {
    const generation = this.generation;
    if (!this.deps.gh) return this.roundWithToken(generation);
    // Only for a signed-in user: the user's own `gh` login first, else the stored token. Neither clears the items.
    this.ghLogin = 'own';
    const signedIn = (await this.gh(['auth', 'status'])).code === 0;
    const cli = signedIn ? 'ready' : 'needs-sign-in';
    if (signedIn && this.deps.settings.get<boolean>(OWN_LOGIN_KEY, false) !== true) this.deps.settings.set(OWN_LOGIN_KEY, true);
    if (!signedIn) {
      if (!this.deps.creds.get('github')) {
        this.requestedUrls = new Set();
        this.replace([], false);
        return this.report({ cli, via: 'none', ok: false });
      }
      this.ghLogin = 'token';
    }
    const via = signedIn ? 'gh' : 'gh-token';
    // Said at once, so the GitHub CLI row does not wait for the lists.
    this.publish({ cli, via }, false);
    // Both lists in one GraphQL call (every repository); the searches below only when that fails.
    const quick = await this.foundWithGraphql();
    if (this.disposed || generation !== this.generation) return;
    if (quick) {
      this.show([{ workspace: null, ...quick }], true);
      return this.report({ cli, via, ok: true });
    }
    const found: Found[] = [];
    // Requests come from one account-wide search, so a review asked in a repository that is not open in ADE still
    // shows. Only when that search fails does ADE fall back to asking in each workspace folder.
    const anywhere = await this.requestedAnywhere();
    if (anywhere) found.push({ workspace: null, requested: anywhere, mine: [] });
    // Every workspace at once, each call time-limited, so one slow repository does not hold up the rest.
    const perWorkspace = await Promise.all(
      this.deps.workspaces().map(async (workspace): Promise<Found | null> => {
        const requested = anywhere ? [] : await this.list(workspace.rootPath, 'review-requested:@me', 'number,title,url,createdAt,isDraft,author').catch(() => null);
        if (!requested) return null;
        const mine = await this.list(workspace.rootPath, 'author:@me', 'number,title,url,createdAt,isDraft,author,headRefOid,reviewDecision,latestReviews,reviewRequests').catch(() => null);
        if (!mine && !anywhere) return null;
        return { workspace, requested, mine: mine ?? [] };
      }),
    );
    found.push(...perWorkspace.filter((f): f is Found => !!f));
    // When nothing could be reached (offline, GitHub down), keep what was shown rather than flashing it away.
    if (this.disposed || generation !== this.generation) return;
    if (found.length === 0) return this.report({ cli, via, ok: false });
    this.show(found, !!anywhere, false);
    this.report({ cli, via, ok: true });
  }

  /**
   * Shows a round's lists. `complete`: the review requests came from an account-wide source, so a dismissed request
   * that has not been asked for `FORGET_AFTER_MS` (withdrawn, merged, closed) is forgotten, and a later request shows
   * again. One round that misses it forgets nothing.
   */
  private show(found: Found[], complete: boolean, everywhere = true): void {
    if (complete) {
      const asked = new Set(found.flatMap((f) => f.requested.map((pr) => `${REQUEST_DISMISSED}${pr.url}`)));
      const kept = this.deps.settings.get<string[]>(DISMISSED_KEY, []);
      const requests = kept.filter((k) => k.startsWith(REQUEST_DISMISSED));
      const { keep, seen } = remembered(requests, asked, this.deps.settings.get<unknown>(DISMISSED_SEEN_KEY, {}), Date.now(), this.canForget());
      const still = new Set(keep);
      const next = kept.filter((k) => !k.startsWith(REQUEST_DISMISSED) || still.has(k));
      if (next.length !== kept.length) this.deps.settings.set(DISMISSED_KEY, next);
      this.deps.settings.set(DISMISSED_SEEN_KEY, seen);
    }
    this.requestedUrls = new Set(found.flatMap((f) => f.requested.map((pr) => pr.url)));
    this.folders = new Map(found.flatMap((f) => (f.workspace ? [...f.requested, ...f.mine].map((pr) => [pr.url, f.workspace!] as const) : [])));
    this.heads = new Map(found.flatMap((f) => f.mine.map((pr) => [pr.url, pr.headRefOid ?? ''] as const)));
    this.replace(toInboxItems(found, new Set(this.deps.settings.get<string[]>(DISMISSED_KEY, []))), true, everywhere);
  }

  private heads = new Map<string, string>();
  /** AP-14: every pull request the last round found asking for the user's review, dismissed ones too; null before a round ended. */
  private requestedUrls: Set<string> | null = null;

  /**
   * AP-16: after a round that reached GitHub, what changed on the user's own pull requests since the last check
   * (merged, closed, checks failed or passed again), as notifications. Its own query, so a failure here changes nothing
   * else; the first check only remembers.
   */
  private async pulse(generation: number): Promise<void> {
    if (this.disposed || !this.state.ok) return;
    let body: unknown = null;
    if (this.deps.gh) {
      // `gh api` exits non-zero when GitHub leaves a field out, yet still prints what it could read.
      const res = await this.gh(['api', 'graphql', '-f', `query=${PULSE_QUERY}`]);
      try {
        body = JSON.parse(res.stdout || 'null');
      } catch {
        body = null;
      }
    } else {
      const token = this.deps.creds.get('github');
      if (!token || !this.deps.fetch) return;
      body = await this.api(token)('/graphql', { method: 'POST', body: { query: PULSE_QUERY } }).catch(() => null);
    }
    const now = fromPulseQuery(body);
    // Without the open or the finished list the answer cannot say what changed: the memory stays as it was.
    if (!now?.complete || this.disposed || generation !== this.generation) return;
    const { notices, memory } = pulseChanges(this.deps.settings.get<PulseMemory | null>(PULSE_KEY, null), now.pulls);
    this.deps.settings.set(PULSE_KEY, memory);
    for (const n of notices) this.deps.notify(n.title, n.body, undefined, n.url);
  }

  /** Notifies what is new since the last round. The very first round only remembers, so a start-up is quiet. */
  private announce(next: NeedsYouItem[], everywhere: boolean): void {
    const stored = this.deps.settings.get<string[] | null>(NOTIFIED_KEY, null);
    const present = new Set(next.map(notifyKey));
    // Missing from one round is not gone: a key is forgotten only after a day without it, and never after a round that
    // could not look everywhere or that ran with a login that may see less. The ones seen now go last, so the cap keeps them.
    const { keep, seen } = remembered([...(stored ?? []).filter((k) => !present.has(k)), ...present], present, this.deps.settings.get<unknown>(NOTIFIED_SEEN_KEY, {}), Date.now(), everywhere && this.canForget());
    const keys = keep.slice(-REMEMBER_AT_MOST);
    this.deps.settings.set(NOTIFIED_SEEN_KEY, Object.fromEntries(keys.map((k) => [k, seen[k]!])));
    if (stored) {
      const known = new Set(stored);
      for (const item of next.filter((i) => !coveredBy(known, notifyKey(i)))) {
        if (item.kind === 'review') this.deps.notify('A pull request needs your review', `${item.title} (${item.sessionTitle})`, item.url);
        else this.deps.notify(OUTCOMES[item.outcome ?? 'commented'].notice, `${item.title} (${item.sessionTitle})`);
      }
    }
    this.deps.settings.set(NOTIFIED_KEY, keys);
  }

  private replace(next: NeedsYouItem[], fresh: boolean, everywhere = true): void {
    if (this.disposed) return;
    if (fresh) this.announce(next, everywhere);
    const same = next.length === this.items.length && next.every((n, i) => n.id === this.items[i]?.id && n.outcome === this.items[i]?.outcome && n.title === this.items[i]?.title && n.sessionTitle === this.items[i]?.sessionTitle);
    this.items = next;
    if (!same) this.deps.refreshInbox();
  }

  /**
   * AP-14: true while this pull request waits for the user's review, also when the user dismissed it from Needs you;
   * null before the first round ended, when ADE does not know yet.
   */
  asksFor(url: string): boolean | null {
    if (this.requestedUrls === null) return null;
    return this.requestedUrls.has(url) || this.items.some((i) => i.kind === 'review' && i.url === url);
  }

  /** AP-14: a GitHub REST `GET`, with the login this watch uses: the user's own `gh`, or the stored token. */
  async read(path: string): Promise<unknown> {
    if (this.deps.gh) {
      const res = await this.gh(['api', path.replace(/^\//, '')]);
      if (res.code !== 0) throw new RpcError('github_failed', `GitHub did not answer: ${(res.stderr || res.stdout).trim().slice(0, 500) || 'no reason given'}`);
      try {
        return JSON.parse(res.stdout);
      } catch {
        throw new RpcError('github_failed', 'GitHub sent an answer ADE cannot read.');
      }
    }
    const token = this.deps.creds.get('github');
    if (!this.deps.fetch || !token) throw new RpcError('no_gh', 'The GitHub CLI (gh) is not installed and no GitHub token is stored in Settings.');
    try {
      return await this.api(token)(path);
    } catch (err) {
      throw new RpcError('github_failed', `GitHub did not answer: ${(err as Error).message.slice(0, 500)}`);
    }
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
    // Without the head that was shown, GitHub could merge commits the user never saw: refuse instead.
    if (!head) throw new RpcError('stale', 'ADE does not know which commit this pull request is at. Check again, then merge.');
    if (!this.deps.gh) return this.squashWithToken(url, token!, head);
    const args = ['pr', 'merge', url, '--squash', '--match-head-commit', head];
    const res = await this.deps.run(this.deps.gh, args, this.env(), workspace?.rootPath);
    if (res.code !== 0) throw new RpcError('merge_failed', `GitHub did not merge the pull request: ${(res.stderr || res.stdout).trim().slice(0, 1000)}`);
    this.deps.audit({ workspaceId: workspace?.id ?? null, sessionId: null, actor: 'user', action: 'github.pull_request.squash_merged', detail: { url, head } });
    this.drop(url);
  }

  /** AP-08 without `gh`: `PUT /pulls/{n}/merge` (squash) with the head that was shown, so newer commits make GitHub refuse. */
  private async squashWithToken(url: string, token: string, head: string): Promise<void> {
    const at = pullOf(url);
    if (!at) throw new RpcError('not_found', 'That is not a GitHub pull request address.');
    try {
      await this.api(token)(`/repos/${at.owner}/${at.repo}/pulls/${at.number}/merge`, { method: 'PUT', body: { merge_method: 'squash', sha: head } });
    } catch (err) {
      throw new RpcError('merge_failed', `GitHub did not merge the pull request: ${(err as Error).message.slice(0, 1000)}`);
    }
    this.deps.audit({ workspaceId: null, sessionId: null, actor: 'user', action: 'github.pull_request.squash_merged', detail: { url, head } });
    this.drop(url);
  }

  /**
   * Dismisses a pull request in Needs you, remembered across restarts: a reviewed one until someone reviews it again,
   * a review request while it stands (asked again after it was withdrawn, it shows again).
   */
  dismiss(url: string): void {
    const item = this.items.find((i) => (i.kind === 'reviewed' || i.kind === 'review') && i.url === url);
    if (!item) return;
    const key = item.kind === 'review' ? `${REQUEST_DISMISSED}${url}` : item.reviewKey;
    if (!key) return;
    const dismissed = this.deps.settings.get<string[]>(DISMISSED_KEY, []).filter((k) => k !== key && !k.startsWith(`${url}@`));
    this.deps.settings.set(DISMISSED_KEY, [...dismissed, key].slice(-500));
    this.drop(url);
  }

  /** Bumped when the stored tokens change, so a round that started with the old token does not show its result. */
  private generation = 0;

  /**
   * The stored GitHub token was saved or removed: a round already under way (which may have used the old token) is
   * not shown, and a new round runs as soon as it ends, so removing the token clears its items at once.
   */
  credentialsChanged(): void {
    this.generation++;
    // Only a started watch checks again: with the watch off (tests, or no GitHub at all) nothing may call gh.
    if (!this.usable || this.disposed || !this.started) return;
    const after = this.running ?? Promise.resolve();
    void after.catch(() => undefined).then(() => this.poll()).catch(() => undefined);
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
