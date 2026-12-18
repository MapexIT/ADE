import { existsSync } from 'node:fs';
import {
  PR_LIMITS,
  RpcError,
  type PrBoard,
  type PrBringInResult,
  type PrBucket,
  type PrCheck,
  type PrChecksPreview,
  type PrCommentsPreview,
  type PrMergeMethod,
  type PrMergePreview,
  type PrOnBase,
  type PrProblem,
  type PrRemoteCommits,
  type PrRow,
  type PrSendResult,
  type PrState,
  type Session,
} from '@ade/contracts';
import { git, snapshot } from '@ade/git';
import {
  givenTitle,
  addToLedger,
  checkKey,
  checksPrompt,
  commentsPrompt,
  isTerminal,
  nextStep,
  selectChecks,
  selectComments,
  withSent,
  type CommentSource,
  type SentCheck,
  type SentComment,
} from '@ade/session-core';
import type { CredentialCache, Runner } from './connectors.ts';
import type { Database } from './db.ts';
import type { PullRequestRecord } from './pull-requests.ts';
import type { Repositories } from './repositories.ts';
import type { SessionService } from './session-service.ts';

/** Fields of one pull request, from `gh pr list` and `gh pr view` (checked against gh 2.101.0, docs/DECISIONS.md). */
export const PR_FIELDS =
  'number,url,title,state,isDraft,headRefName,headRefOid,baseRefName,mergeable,mergeStateStatus,reviewDecision,statusCheckRollup,latestReviews,createdAt,updatedAt,mergedAt,closedAt';
/** At most this many pull requests that were not in the list are looked up one by one per refresh. */
const VIEW_LIMIT = 20;
/** A refresh that takes longer keeps the last snapshot. */
const REFRESH_TIMEOUT_MS = 20_000;
/** How long the base branch's latest run of a workflow is reused. */
const BASE_CACHE_MS = 10 * 60_000;
const LOG_TAIL = PR_LIMITS.log;

export interface GhRollup {
  __typename?: string;
  name?: string;
  workflowName?: string;
  status?: string;
  conclusion?: string;
  detailsUrl?: string;
  context?: string;
  state?: string;
  targetUrl?: string;
}

export interface GhPr {
  number?: number;
  url?: string;
  title?: string;
  state?: string;
  isDraft?: boolean;
  headRefName?: string;
  headRefOid?: string;
  baseRefName?: string;
  mergeable?: string;
  mergeStateStatus?: string;
  reviewDecision?: string | null;
  statusCheckRollup?: GhRollup[] | null;
  latestReviews?: { author?: { login?: string }; state?: string; submittedAt?: string }[] | null;
  createdAt?: string;
  mergedAt?: string | null;
  closedAt?: string | null;
}

/** A check run's or commit status's bucket, the way `gh pr checks` sorts them. Pure. */
export function bucketOf(r: GhRollup): PrBucket {
  if (r.__typename === 'StatusContext' || (r.context !== undefined && r.name === undefined)) {
    const s = (r.state ?? '').toUpperCase();
    if (s === 'SUCCESS') return 'pass';
    if (s === 'FAILURE' || s === 'ERROR') return 'fail';
    return 'pending';
  }
  if ((r.status ?? '').toUpperCase() !== 'COMPLETED') return 'pending';
  const c = (r.conclusion ?? '').toUpperCase();
  if (c === 'SUCCESS') return 'pass';
  if (c === 'SKIPPED' || c === 'NEUTRAL') return 'skipping';
  if (c === 'CANCELLED') return 'cancel';
  if (['FAILURE', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE', 'ERROR'].includes(c)) return 'fail';
  return 'pending';
}

export type RawCheck = Pick<PrCheck, 'name' | 'workflow' | 'bucket' | 'link'>;

/** The checks of `statusCheckRollup`, one per workflow and name (a re-run replaces the earlier run). Pure. */
export function rollupChecks(rollup: readonly GhRollup[] | null | undefined): RawCheck[] {
  const byKey = new Map<string, RawCheck>();
  for (const r of rollup ?? []) {
    const status = r.__typename === 'StatusContext' || (r.context !== undefined && r.name === undefined);
    const check: RawCheck = {
      name: (status ? r.context : r.name) ?? '',
      workflow: status ? '' : (r.workflowName ?? ''),
      bucket: bucketOf(r),
      link: (status ? r.targetUrl : r.detailsUrl) ?? '',
    };
    byKey.delete(checkKey(check));
    byKey.set(checkKey(check), check);
  }
  return [...byKey.values()].slice(0, PR_LIMITS.checks);
}

/** Why `gh` could not list pull requests, from its exit code and message (docs/DECISIONS.md, RV-19). Pure. */
export function classifyGhFailure(code: number, stderr: string): PrProblem {
  if (code === 4) return 'signed_out';
  if (/HTTP 401|Bad credentials|gh auth login|not logged in/i.test(stderr)) return 'signed_out';
  if (/none of the git remotes|no git remotes|not a git repository|could not determine|unknown host/i.test(stderr)) return 'not_github';
  return 'offline';
}

const PROBLEM_TEXT: Record<PrProblem, string> = {
  no_gh: 'The GitHub CLI (gh) is not installed, so ADE cannot read your pull requests.',
  signed_out: 'The GitHub CLI is not signed in. Sign in with gh auth login, then check again.',
  not_github: "This repository's origin is not on GitHub, so it has no pull requests ADE can read.",
  offline: 'Could not reach GitHub.',
};

/** The words GitHub uses for its states, as the page's states. Pure. */
export function prState(pr: Pick<GhPr, 'state' | 'isDraft'>): PrState {
  const s = (pr.state ?? '').toUpperCase();
  if (s === 'MERGED') return 'merged';
  if (s === 'CLOSED') return 'closed';
  return pr.isDraft ? 'draft' : 'open';
}

/** Who approved or asked for changes: each person's latest review, oldest first. Pure. */
export function reviewers(pr: Pick<GhPr, 'latestReviews' | 'reviewDecision'>): string[] {
  const wanted = pr.reviewDecision === 'CHANGES_REQUESTED' ? 'CHANGES_REQUESTED' : 'APPROVED';
  return [...new Set((pr.latestReviews ?? []).filter((r) => r.state === wanted && r.author?.login).map((r) => r.author!.login!))].slice(0, 50);
}

/** "owner", "repo" and the number from a pull request URL. Pure. */
export function prRef(url: string): { owner: string; repo: string; number: number } | null {
  const m = /github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(url);
  return m ? { owner: m[1]!, repo: m[2]!, number: Number(m[3]) } : null;
}

const REVIEW_QUERY = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      reviews(last: 50) { nodes { id body state viewerDidAuthor author { __typename login } } }
      comments(last: 100) { nodes { id body viewerDidAuthor author { __typename login } } }
      reviewThreads(first: 100) {
        nodes {
          isResolved
          isOutdated
          path
          line
          comments(first: 50) { nodes { id body viewerDidAuthor path line originalLine author { __typename login } } }
        }
      }
    }
  }
}`;

interface GqlAuthor {
  __typename?: string;
  login?: string;
}
interface GqlComment {
  id?: string;
  body?: string;
  state?: string;
  viewerDidAuthor?: boolean;
  author?: GqlAuthor | null;
  path?: string | null;
  line?: number | null;
  originalLine?: number | null;
}
interface GqlThread {
  isResolved?: boolean;
  isOutdated?: boolean;
  path?: string | null;
  line?: number | null;
  comments?: { nodes?: GqlComment[] };
}
export interface GqlReviewData {
  data?: {
    repository?: {
      pullRequest?: {
        reviews?: { nodes?: GqlComment[] };
        comments?: { nodes?: GqlComment[] };
        reviewThreads?: { nodes?: GqlThread[] };
      } | null;
    } | null;
  };
}

/** Review summaries, conversation comments and line comments from the GraphQL answer. Pure. */
export function commentSources(answer: GqlReviewData): CommentSource[] {
  const pr = answer.data?.repository?.pullRequest;
  if (!pr) return [];
  const who = (c: GqlComment) => ({ author: c.author?.login ?? 'someone', bot: c.author?.__typename === 'Bot' || /\[bot\]$/.test(c.author?.login ?? ''), mine: !!c.viewerDidAuthor });
  const out: CommentSource[] = [];
  for (const r of pr.reviews?.nodes ?? []) {
    if (!r.id || r.state === 'PENDING') continue;
    out.push({ githubId: r.id, kind: 'review', ...who(r), body: r.body ?? '', path: null, line: null, outdated: false, state: r.state ?? null, resolved: false });
  }
  for (const c of pr.comments?.nodes ?? []) {
    if (!c.id) continue;
    out.push({ githubId: c.id, kind: 'conversation', ...who(c), body: c.body ?? '', path: null, line: null, outdated: false, state: null, resolved: false });
  }
  for (const t of pr.reviewThreads?.nodes ?? []) {
    for (const c of t.comments?.nodes ?? []) {
      if (!c.id) continue;
      out.push({
        githubId: c.id,
        kind: 'line',
        ...who(c),
        body: c.body ?? '',
        path: c.path ?? t.path ?? null,
        line: c.line ?? c.originalLine ?? t.line ?? null,
        outdated: !!t.isOutdated,
        state: null,
        resolved: !!t.isResolved,
      });
    }
  }
  return out;
}

/** What a refresh learned about one pull request; the session's title, state and the next step are added on read. */
type Facts = Omit<PrRow, 'sessionTitle' | 'agentId' | 'sessionState' | 'next'> & { notChecked?: boolean };

interface TrackingRow {
  sessionId: string;
  workspaceId: string;
  url: string;
  pushedHead: string | null;
  sentComments: SentComment[];
  sentChecks: SentCheck[];
  snapshot: Facts | null;
  checkedAt: string | null;
}

interface RawTracking {
  session_id: string;
  workspace_id: string;
  url: string;
  pushed_head: string | null;
  sent_comments_json: string;
  sent_checks_json: string;
  snapshot_json: string | null;
  checked_at: string | null;
}

const parse = <T>(text: string | null, fallback: T): T => {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
};

/** Repository for `pull_request_tracking` (migration 13). */
export class PullRequestTracking {
  constructor(private readonly db: Database) {}

  private map = (r: RawTracking): TrackingRow => ({
    sessionId: r.session_id,
    workspaceId: r.workspace_id,
    url: r.url,
    pushedHead: r.pushed_head,
    sentComments: parse<SentComment[]>(r.sent_comments_json, []),
    sentChecks: parse<SentCheck[]>(r.sent_checks_json, []),
    snapshot: parse<Facts | null>(r.snapshot_json, null),
    checkedAt: r.checked_at,
  });

  get(sessionId: string): TrackingRow | null {
    const r = this.db.get<RawTracking>('SELECT * FROM pull_request_tracking WHERE session_id = ?', sessionId);
    return r ? this.map(r) : null;
  }

  forWorkspace(workspaceId: string): TrackingRow[] {
    return this.db.all<RawTracking>('SELECT * FROM pull_request_tracking WHERE workspace_id = ?', workspaceId).map(this.map);
  }

  /** The row for a session, created with `pushedHead` when it does not exist yet; `created` says which. */
  ensure(sessionId: string, workspaceId: string, url: string, pushedHead: string | null): { row: TrackingRow; created: boolean } {
    const created =
      this.db.run('INSERT OR IGNORE INTO pull_request_tracking (session_id, workspace_id, url, pushed_head) VALUES (?, ?, ?, ?)', sessionId, workspaceId, url, pushedHead).changes > 0;
    return { row: this.get(sessionId)!, created };
  }

  setPushedHead(sessionId: string, workspaceId: string, url: string, head: string): void {
    this.db.run(
      `INSERT INTO pull_request_tracking (session_id, workspace_id, url, pushed_head) VALUES (?, ?, ?, ?)
       ON CONFLICT(session_id) DO UPDATE SET pushed_head = excluded.pushed_head, url = excluded.url`,
      sessionId,
      workspaceId,
      url,
      head,
    );
  }

  setSentComments(sessionId: string, sent: SentComment[]): void {
    this.db.run('UPDATE pull_request_tracking SET sent_comments_json = ? WHERE session_id = ?', JSON.stringify(sent), sessionId);
  }

  setSentChecks(sessionId: string, sent: SentCheck[]): void {
    this.db.run('UPDATE pull_request_tracking SET sent_checks_json = ? WHERE session_id = ?', JSON.stringify(sent), sessionId);
  }

  setSnapshot(sessionId: string, facts: Facts, checkedAt: string | null): void {
    this.db.run('UPDATE pull_request_tracking SET snapshot_json = ?, checked_at = ? WHERE session_id = ?', JSON.stringify(facts), checkedAt, sessionId);
  }
}

export interface PullRequestBoardDeps {
  db: Database;
  repos: Repositories;
  sessions: Pick<SessionService, 'record' | 'prompt' | 'hasActiveTurn' | 'queued'>;
  creds: CredentialCache;
  run: Runner;
  gh: string | null;
  /** The `pullRequests` settings key: which session has which pull request (RV-12). */
  records: () => Record<string, PullRequestRecord>;
  /** PL-08: the session this one started on top of. */
  onTopOf: (sessionId: string) => string | null;
  /** RV-16: open receipt items, one line each. */
  receiptItems: (sessionId: string) => string[];
  /** RV-18: unseen sensitive changes, one line each. */
  sensitiveWarnings: (sessionId: string) => Promise<string[]>;
  /** RV-24: acceptance criteria not shown, one line each. */
  acceptanceWarnings?: (sessionId: string) => Promise<string[]>;
  /** CO-05: lands a session whose pull request GitHub merged. */
  landMerged: (sessionId: string) => Promise<void>;
  /** Publishes `pullRequests.changed`. */
  emit: (workspaceId: string) => void;
  now?: () => number;
  timeoutMs?: number;
}

interface Status {
  problem: PrProblem | null;
  problemText: string | null;
  checkedAt: string | null;
}

const NUL_SPLIT = (out: string) => out.split('\0').filter(Boolean);

/**
 * RV-19: the Pull requests page. Reads the user's pull requests through their own `gh` (one list call per refresh),
 * works out drift from the commit ADE pushed with Git in the session worktree, compares failing checks with the base
 * branch's latest run, and keeps a ledger of the comments and checks that already went to the agent. Sending,
 * bringing commits in, marking ready and merging happen only in their own calls, which the user makes with a press.
 */
export class PullRequestBoard {
  readonly tracking: PullRequestTracking;
  private readonly status = new Map<string, Status>();
  private readonly running = new Map<string, Promise<void>>();
  private readonly baseRuns = new Map<string, { at: number; result: PrOnBase }>();

  constructor(private readonly deps: PullRequestBoardDeps) {
    this.tracking = new PullRequestTracking(deps.db);
  }

  private now() {
    return this.deps.now?.() ?? Date.now();
  }

  private env() {
    const token = this.deps.creds.get('github');
    return { ...process.env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0', ...(token ? { GH_TOKEN: token } : {}) };
  }

  private gh(args: string[], cwd: string) {
    if (!this.deps.gh) throw new RpcError('no_gh', PROBLEM_TEXT.no_gh);
    return this.deps.run(this.deps.gh, args, this.env(), cwd);
  }

  private async ghJson<T>(args: string[], cwd: string, okCodes: number[] = [0]): Promise<T> {
    const res = await this.gh(args, cwd);
    if (!okCodes.includes(res.code)) {
      const problem = classifyGhFailure(res.code, res.stderr);
      throw new RpcError(problem === 'offline' ? 'gh_failed' : problem, `${problem === 'offline' ? 'gh could not reach GitHub' : PROBLEM_TEXT[problem]}: ${(res.stderr || res.stdout).trim().slice(0, 600)}`);
    }
    try {
      return JSON.parse(res.stdout || 'null') as T;
    } catch {
      throw new RpcError('gh_failed', 'gh answered with something ADE could not read.');
    }
  }

  /** Records the commit ADE pushed (RV-12 open and push). */
  trackPushed(sessionId: string, workspaceId: string, url: string, head: string): void {
    this.tracking.setPushedHead(sessionId, workspaceId, url, head);
  }

  // ---- The board ----

  async board(workspaceId: string, refresh: boolean): Promise<PrBoard> {
    if (refresh) await this.refresh(workspaceId);
    return this.view(workspaceId);
  }

  private entries(workspaceId: string): { session: Session; record: PullRequestRecord }[] {
    return Object.entries(this.deps.records()).flatMap(([sessionId, record]) => {
      const session = this.deps.repos.sessions.get(sessionId);
      return session && session.workspaceId === workspaceId ? [{ session, record }] : [];
    });
  }

  private view(workspaceId: string): PrBoard {
    const now = this.now();
    const rows: PrRow[] = [];
    for (const { session, record } of this.entries(workspaceId)) {
      const t = this.tracking.get(session.id);
      const facts: Facts = t?.snapshot ?? {
        sessionId: session.id,
        url: record.url,
        number: record.number,
        title: record.number ? `Pull request #${record.number}` : 'Pull request',
        branch: record.branch,
        base: '',
        state: 'open',
        review: { decision: null, by: [], waitingSince: record.openedAt },
        checks: [],
        pushedHead: t?.pushedHead ?? null,
        remoteHead: null,
        ahead: 0,
        diverged: false,
        unpushedFiles: 0,
        behindBase: 0,
        conflicts: false,
        newComments: 0,
        stackedOn: null,
        finishedAt: null,
        note: null,
        checkedAt: null,
        notChecked: true,
      };
      const agentWorking = this.deps.sessions.hasActiveTurn(session.id) || session.state === 'working' || session.state === 'starting';
      const { notChecked, ...row } = facts;
      rows.push({
        ...row,
        sessionTitle: givenTitle(session),
        agentId: session.agentId,
        sessionState: session.state,
        next: nextStep({ ...row, base: row.base || 'the base', sessionState: session.state, agentWorking, ...(notChecked ? { notChecked } : {}) }, now),
      });
    }
    rows.sort((a, b) => (b.number ?? 0) - (a.number ?? 0));
    const st = this.status.get(workspaceId);
    const stored = this.tracking
      .forWorkspace(workspaceId)
      .map((t) => t.checkedAt)
      .filter((x): x is string => !!x)
      .sort()
      .at(-1);
    return { rows: rows.slice(0, PR_LIMITS.rows), checkedAt: st?.checkedAt ?? stored ?? null, problem: st?.problem ?? null, problemText: st?.problemText ?? null };
  }

  /** One refresh per workspace at a time; a second caller waits for the running one. */
  refresh(workspaceId: string): Promise<void> {
    let run = this.running.get(workspaceId);
    if (!run) {
      run = this.refreshNow(workspaceId).finally(() => this.running.delete(workspaceId));
      this.running.set(workspaceId, run);
    }
    return run;
  }

  private async refreshNow(workspaceId: string): Promise<void> {
    const prev = this.status.get(workspaceId);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), this.deps.timeoutMs ?? REFRESH_TIMEOUT_MS);
    });
    const result = await Promise.race([this.collect(workspaceId).catch((err: Error) => ({ problem: 'offline' as const, detail: err.message })), timeout]);
    clearTimeout(timer);
    if (result === 'timeout') {
      this.status.set(workspaceId, { problem: 'offline', problemText: 'GitHub did not answer within 20 seconds.', checkedAt: prev?.checkedAt ?? null });
      this.deps.emit(workspaceId);
      return;
    }
    if ('problem' in result) {
      // Offline or signed out: the last snapshot stays, with when it was taken.
      this.status.set(workspaceId, { problem: result.problem, problemText: PROBLEM_TEXT[result.problem], checkedAt: prev?.checkedAt ?? null });
      this.deps.emit(workspaceId);
      return;
    }
    const checkedAt = new Date(this.now()).toISOString();
    for (const [sessionId, facts] of result.facts) this.tracking.setSnapshot(sessionId, { ...facts, checkedAt: facts.notChecked ? (facts.checkedAt ?? null) : checkedAt }, checkedAt);
    this.status.set(workspaceId, { problem: null, problemText: null, checkedAt });
    // CO-05: a merged pull request lands its session, as the five-minute poll does.
    for (const [sessionId, facts] of result.facts) {
      const s = this.deps.repos.sessions.get(sessionId);
      if (facts.state === 'merged' && s && !isTerminal(s.state)) await this.deps.landMerged(sessionId).catch(() => undefined);
    }
    this.deps.emit(workspaceId);
  }

  private async collect(workspaceId: string): Promise<{ problem: PrProblem } | { facts: Map<string, Facts> }> {
    if (!this.deps.gh) return { problem: 'no_gh' };
    const workspace = this.deps.repos.workspaces.get(workspaceId);
    if (!workspace) throw new RpcError('not_found', 'Unknown workspace');
    const root = workspace.rootPath;
    const list = await this.gh(['pr', 'list', '--state', 'all', '--author', '@me', '--limit', '100', '--json', PR_FIELDS], root);
    if (list.code !== 0) return { problem: classifyGhFailure(list.code, list.stderr) };
    const byUrl = new Map<string, GhPr>();
    for (const pr of parse<GhPr[]>(list.stdout, [])) if (pr.url) byUrl.set(pr.url, pr);
    const entries = this.entries(workspaceId);
    const numbers = new Map(entries.map((e) => [e.session.id, byUrl.get(e.record.url)?.number ?? e.record.number] as const));
    const facts = new Map<string, Facts>();
    const fetchedBases = new Map<string, boolean>();
    let lookups = 0;
    for (const { session, record } of entries) {
      let pr = byUrl.get(record.url);
      if (!pr) {
        if (lookups >= VIEW_LIMIT) {
          const old = this.tracking.get(session.id)?.snapshot;
          if (!old) continue;
          facts.set(session.id, { ...old, notChecked: true });
          continue;
        }
        lookups++;
        const res = await this.gh(['pr', 'view', record.url, '--json', PR_FIELDS], root);
        if (res.code !== 0) continue;
        pr = parse<GhPr | null>(res.stdout, null) ?? undefined;
        if (!pr) continue;
      }
      const lower = this.deps.onTopOf(session.id);
      facts.set(session.id, await this.factsFor(session, record, pr, root, fetchedBases, lower ? (numbers.get(lower) ?? null) : null));
    }
    return { facts };
  }

  private async factsFor(session: Session, record: PullRequestRecord, pr: GhPr, root: string, fetchedBases: Map<string, boolean>, stackedOn: number | null): Promise<Facts> {
    const remoteHead = pr.headRefOid || null;
    const { row: t, created } = this.tracking.ensure(session.id, session.workspaceId, record.url, remoteHead);
    const state = prState(pr);
    const base = pr.baseRefName ?? '';
    const open = state === 'open' || state === 'draft';
    const checks = withSent(open ? await this.attribute(root, base, rollupChecks(pr.statusCheckRollup)) : rollupChecks(pr.statusCheckRollup).map((c) => ({ ...c, onBase: 'unknown' as const })), t.sentChecks, remoteHead);
    let local = { ahead: 0, diverged: false, unpushedFiles: 0 };
    let behindBase = 0;
    const live = open && !isTerminal(session.state) && !!session.worktreePath && existsSync(session.worktreePath);
    if (live) {
      local = await this.localFacts(session.worktreePath!, record.branch, remoteHead, t.pushedHead).catch(() => local);
      behindBase = await this.behind(root, base, remoteHead, fetchedBases).catch(() => 0);
    }
    let newComments = 0;
    if (open) {
      const sources = await this.commentSources(record.url, root).catch(() => null);
      newComments = sources ? selectComments(sources, new Set(t.sentComments.map((c) => c.id))).filter((c) => c.ticked).length : (t.snapshot?.newComments ?? 0);
    }
    return {
      sessionId: session.id,
      url: record.url,
      number: pr.number ?? record.number,
      title: (pr.title ?? '').slice(0, 500),
      branch: pr.headRefName ?? record.branch,
      base,
      state,
      review: { decision: pr.reviewDecision || null, by: reviewers(pr), waitingSince: pr.createdAt ?? record.openedAt },
      checks,
      pushedHead: t.pushedHead,
      remoteHead,
      ...local,
      behindBase,
      conflicts: pr.mergeable === 'CONFLICTING',
      newComments,
      stackedOn,
      finishedAt: pr.mergedAt || pr.closedAt || null,
      note: created ? 'Tracking from now' : null,
      checkedAt: null,
    };
  }

  // ---- Git in the session worktree (argument arrays only) ----

  private async hasCommit(cwd: string, sha: string): Promise<boolean> {
    try {
      await git(['cat-file', '-e', `${sha}^{commit}`], { cwd });
      return true;
    } catch {
      return false;
    }
  }

  /** Fetches one branch of `origin` into its remote-tracking ref. */
  private async fetchBranch(cwd: string, branch: string): Promise<boolean> {
    try {
      await git(['fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`], { cwd });
      return true;
    } catch {
      return false;
    }
  }

  /** Makes sure GitHub's head is in the object database, fetching the branch once when it is not. */
  private async ensureCommit(cwd: string, branch: string, sha: string): Promise<boolean> {
    if (await this.hasCommit(cwd, sha)) return true;
    await this.fetchBranch(cwd, branch);
    return this.hasCommit(cwd, sha);
  }

  /** Files with uncommitted changes in the worktree, untracked ones included (ignored ones left out). */
  private async dirtyFiles(cwd: string): Promise<string[]> {
    const tracked = NUL_SPLIT(await git(['diff', '--name-only', '-z', 'HEAD'], { cwd }));
    const untracked = NUL_SPLIT(await git(['ls-files', '--others', '--exclude-standard', '-z'], { cwd }));
    return [...new Set([...tracked, ...untracked])];
  }

  private async leftRight(cwd: string, head: string, remote: string): Promise<{ localOnly: number; ahead: number }> {
    const [l = '0', r = '0'] = (await git(['rev-list', '--left-right', '--count', `${head}...${remote}`], { cwd })).trim().split(/\s+/);
    return { localOnly: Number(l) || 0, ahead: Number(r) || 0 };
  }

  /**
   * Drift between GitHub and the worktree: commits on GitHub the worktree lacks, both sides moved, and the files in
   * the worktree that are not on GitHub (uncommitted changes and local commits).
   */
  private async localFacts(cwd: string, branch: string, remoteHead: string | null, pushedHead: string | null) {
    const head = (await git(['rev-parse', 'HEAD'], { cwd })).trim();
    let ahead = 0;
    let localOnly = 0;
    let reference: string | null = null;
    if (remoteHead && remoteHead !== head && (await this.ensureCommit(cwd, branch, remoteHead))) {
      ({ ahead, localOnly } = await this.leftRight(cwd, head, remoteHead));
      reference = remoteHead;
    } else if (remoteHead === head) {
      reference = head;
    } else if (pushedHead && (await this.hasCommit(cwd, pushedHead))) {
      reference = pushedHead;
      localOnly = Number((await git(['rev-list', '--count', `${pushedHead}..${head}`], { cwd })).trim()) || 0;
    }
    const files = new Set(await this.dirtyFiles(cwd));
    if (reference && localOnly > 0) for (const f of NUL_SPLIT(await git(['diff', '--name-only', '-z', `${reference}...${head}`], { cwd }))) files.add(f);
    return { ahead, diverged: ahead > 0 && localOnly > 0, unpushedFiles: files.size };
  }

  /** Commits the base branch on GitHub has that the pull request's head lacks. The base is fetched once per refresh. */
  private async behind(root: string, base: string, remoteHead: string | null, fetched: Map<string, boolean>): Promise<number> {
    if (!base || !remoteHead) return 0;
    if (!fetched.has(base)) fetched.set(base, await this.fetchBranch(root, base));
    if (!fetched.get(base) || !(await this.hasCommit(root, remoteHead))) return 0;
    return Number((await git(['rev-list', '--count', `${remoteHead}..refs/remotes/origin/${base}`], { cwd: root })).trim()) || 0;
  }

  // ---- GitHub reads ----

  /** Each failing check against the latest completed run of the same workflow on the base (cached 10 minutes). */
  private async attribute(root: string, base: string, checks: RawCheck[]): Promise<(RawCheck & { onBase: PrOnBase })[]> {
    const out: (RawCheck & { onBase: PrOnBase })[] = [];
    for (const c of checks) {
      if (!c.workflow) {
        out.push({ ...c, onBase: 'not-compared' });
        continue;
      }
      if (c.bucket !== 'fail' || !base) {
        out.push({ ...c, onBase: 'unknown' });
        continue;
      }
      const key = `${root}\0${base}\0${c.workflow}`;
      const hit = this.baseRuns.get(key);
      if (hit && this.now() - hit.at < BASE_CACHE_MS) {
        out.push({ ...c, onBase: hit.result });
        continue;
      }
      const res = await this.gh(['run', 'list', '--branch', base, '--workflow', c.workflow, '--status', 'completed', '--limit', '1', '--json', 'conclusion,headSha,url'], root).catch(() => null);
      let result: PrOnBase = 'unknown';
      if (res?.code === 0) {
        const run = parse<{ conclusion?: string }[]>(res.stdout, [])[0];
        const conclusion = (run?.conclusion ?? '').toLowerCase();
        result = ['failure', 'timed_out', 'startup_failure'].includes(conclusion) ? 'fails' : conclusion === 'success' ? 'passes' : 'unknown';
        this.baseRuns.set(key, { at: this.now(), result });
      }
      out.push({ ...c, onBase: result });
    }
    return out;
  }

  /** Reviews, conversation comments and line comments with their thread's resolution, in one GraphQL call. */
  private async commentSources(url: string, cwd: string): Promise<CommentSource[]> {
    const ref = prRef(url);
    if (!ref) return [];
    const answer = await this.ghJson<GqlReviewData>(['api', 'graphql', '-f', `query=${REVIEW_QUERY}`, '-F', `owner=${ref.owner}`, '-F', `repo=${ref.repo}`, '-F', `number=${ref.number}`], cwd);
    return commentSources(answer ?? {});
  }

  /** The end of a failed GitHub Actions job's log, or an empty string. */
  private async failedLog(link: string, cwd: string): Promise<string> {
    const job = /\/job\/(\d+)/.exec(link)?.[1];
    if (!job) return '';
    const res = await this.gh(['run', 'view', '--job', job, '--log-failed'], cwd).catch(() => null);
    return res ? (res.code === 0 ? res.stdout : res.stderr).slice(-LOG_TAIL) : '';
  }

  private record(sessionId: string): { session: Session; record: PullRequestRecord; root: string; cwd: string } {
    const session = this.deps.repos.sessions.get(sessionId);
    const record = this.deps.records()[sessionId];
    if (!session || !record) throw new RpcError('no_pull_request', 'This session has no pull request.');
    const root = this.deps.repos.workspaces.get(session.workspaceId)?.rootPath;
    if (!root) throw new RpcError('not_found', 'Unknown workspace');
    const cwd = session.worktreePath && existsSync(session.worktreePath) ? session.worktreePath : root;
    return { session, record, root, cwd };
  }

  private live(sessionId: string) {
    const r = this.record(sessionId);
    if (isTerminal(r.session.state) || !r.session.worktreePath || !existsSync(r.session.worktreePath)) throw new RpcError('session_ended', 'This session has ended.');
    return { ...r, worktree: r.session.worktreePath };
  }

  /** The turn (1-based) a prompt sent now will run in: after the turns so far and the queued messages. */
  private nextTurn(sessionId: string): number {
    return this.deps.repos.turns.list(sessionId).length + this.deps.sessions.queued(sessionId).length + 1;
  }

  /** Updates the stored snapshot after an action, so the page is right before the next refresh. */
  private patch(sessionId: string, change: (f: Facts) => Facts): void {
    const t = this.tracking.get(sessionId);
    if (t?.snapshot) this.tracking.setSnapshot(sessionId, change(t.snapshot), t.checkedAt);
  }

  // ---- Send to the agent ----

  async checksPreview(sessionId: string): Promise<PrChecksPreview> {
    const { session, record, root, cwd } = this.record(sessionId);
    const pr = await this.ghJson<GhPr>(['pr', 'view', record.url, '--json', 'headRefOid,baseRefName,statusCheckRollup'], cwd);
    const head = pr.headRefOid ?? '';
    const base = pr.baseRefName ?? '';
    const { row: t } = this.tracking.ensure(sessionId, session.workspaceId, record.url, head || null);
    const checks = selectChecks(withSent(await this.attribute(root, base, rollupChecks(pr.statusCheckRollup)), t.sentChecks, head));
    const withLogs = [];
    for (const c of checks) withLogs.push({ ...c, log: await this.failedLog(c.link, cwd) });
    return { sessionId, url: record.url, base, head, checks: withLogs, prompt: checksPrompt(record.url, base || 'the base', withLogs.filter((c) => c.ticked)) };
  }

  async sendChecks(sessionId: string, head: string, names: string[], prompt: string): Promise<PrSendResult> {
    const { session, record } = this.live(sessionId);
    const pr = await this.ghJson<GhPr>(['pr', 'view', record.url, '--json', 'headRefOid,statusCheckRollup'], session.worktreePath!);
    // Checks of an older head are never sent.
    if (!pr.headRefOid || pr.headRefOid !== head) throw new RpcError('stale', 'GitHub has newer commits on this pull request. Open the preview again.');
    const failing = new Set(rollupChecks(pr.statusCheckRollup).filter((c) => c.bucket === 'fail').map(checkKey));
    const chosen = [...new Set(names)].filter((n) => failing.has(n));
    if (!chosen.length) throw new RpcError('stale', 'None of those checks fail on the current head any more.');
    const turn = this.nextTurn(sessionId);
    await this.deps.sessions.prompt(sessionId, [{ type: 'text', text: prompt }], 'review-comment');
    const { row: t } = this.tracking.ensure(sessionId, session.workspaceId, record.url, head);
    this.tracking.setSentChecks(
      sessionId,
      addToLedger(
        t.sentChecks,
        chosen.map((key) => ({ key, head, turn })),
        (a, b) => a.key === b.key && a.head === b.head,
      ),
    );
    this.patch(sessionId, (f) => ({ ...f, checks: f.remoteHead === head ? f.checks.map((c) => (chosen.includes(checkKey(c)) ? { ...c, sentInTurn: turn } : c)) : f.checks }));
    this.deps.repos.audit.append({ workspaceId: session.workspaceId, sessionId, actor: 'user', action: 'session.pull_request.sent_checks', detail: { url: record.url, head, checks: chosen, turn } });
    this.deps.emit(session.workspaceId);
    return { count: chosen.length, turn };
  }

  async commentsPreview(sessionId: string): Promise<PrCommentsPreview> {
    const { session, record, cwd } = this.record(sessionId);
    const sources = await this.commentSources(record.url, cwd);
    const { row: t } = this.tracking.ensure(sessionId, session.workspaceId, record.url, null);
    const comments = selectComments(sources, new Set(t.sentComments.map((c) => c.id))).slice(0, PR_LIMITS.comments);
    return { sessionId, url: record.url, comments, prompt: commentsPrompt(record.url, comments.filter((c) => c.ticked)) };
  }

  async sendComments(sessionId: string, ids: string[], prompt: string): Promise<PrSendResult> {
    const { session, record, worktree } = this.live(sessionId);
    const { row: t } = this.tracking.ensure(sessionId, session.workspaceId, record.url, null);
    const available = new Set(selectComments(await this.commentSources(record.url, worktree), new Set(t.sentComments.map((c) => c.id))).map((c) => c.id));
    const chosen = [...new Set(ids)].filter((id) => available.has(id));
    if (!chosen.length) throw new RpcError('stale', 'Those comments were changed, resolved or already sent. Open the preview again.');
    const turn = this.nextTurn(sessionId);
    await this.deps.sessions.prompt(sessionId, [{ type: 'text', text: prompt }], 'review-comment');
    this.tracking.setSentComments(
      sessionId,
      addToLedger(
        t.sentComments,
        chosen.map((id) => ({ id, turn })),
        (a, b) => a.id === b.id,
      ),
    );
    this.patch(sessionId, (f) => ({ ...f, newComments: Math.max(0, f.newComments - chosen.length) }));
    this.deps.repos.audit.append({ workspaceId: session.workspaceId, sessionId, actor: 'user', action: 'session.pull_request.sent_comments', detail: { url: record.url, comments: chosen, turn } });
    this.deps.emit(session.workspaceId);
    return { count: chosen.length, turn };
  }

  /** CO-06 from Review: every comment the preview would tick, with the default prompt. */
  async sendDefaultComments(sessionId: string): Promise<{ count: number }> {
    const preview = await this.commentsPreview(sessionId);
    const ids = preview.comments.filter((c) => c.ticked).map((c) => c.id);
    if (!ids.length) return { count: 0 };
    return { count: (await this.sendComments(sessionId, ids, preview.prompt)).count };
  }

  /** CO-07 from Review: every check the preview would tick, with the default prompt. */
  async sendDefaultChecks(sessionId: string): Promise<{ count: number }> {
    const preview = await this.checksPreview(sessionId);
    const names = preview.checks.filter((c) => c.ticked).map((c) => c.key);
    if (!names.length || !preview.head) return { count: 0 };
    return { count: (await this.sendChecks(sessionId, preview.head, names, preview.prompt)).count };
  }

  // ---- Bring into the worktree ----

  async remoteCommits(sessionId: string): Promise<PrRemoteCommits> {
    const { record, worktree } = this.live(sessionId);
    const pr = await this.ghJson<GhPr>(['pr', 'view', record.url, '--json', 'headRefOid,headRefName'], worktree);
    const remote = pr.headRefOid || null;
    const head = (await git(['rev-parse', 'HEAD'], { cwd: worktree })).trim();
    const none = { head: remote, commits: [], files: [], blocked: [], diverged: false };
    if (!remote || remote === head) return none;
    if (!(await this.ensureCommit(worktree, pr.headRefName || record.branch, remote))) throw new RpcError('fetch_failed', 'ADE could not fetch the pull request branch from origin.');
    const { localOnly } = await this.leftRight(worktree, head, remote);
    const log = await git(['log', '--format=%H%x1f%an%x1f%s%x1f%aI%x1e', '-n', String(PR_LIMITS.commits), `${head}..${remote}`], { cwd: worktree });
    const commits = log
      .split('\x1e')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const [sha = '', author = '', subject = '', time = ''] = l.split('\x1f');
        return { sha, author: author.slice(0, 200), bot: /\[bot\]$|-bot$|^github-actions/i.test(author), subject: subject.slice(0, 500), time };
      });
    const files = NUL_SPLIT(await git(['diff', '--name-only', '-z', `${head}...${remote}`], { cwd: worktree })).slice(0, PR_LIMITS.files);
    const dirty = new Set(await this.dirtyFiles(worktree));
    return { head: remote, commits, files, blocked: files.filter((f) => dirty.has(f)), diverged: localOnly > 0 };
  }

  /**
   * Takes a checkpoint, then fast-forwards the worktree to GitHub's head. Changes nothing when uncommitted changes
   * overlap the incoming files (and says which), and never moves a branch that diverged.
   */
  async bringIn(sessionId: string): Promise<PrBringInResult> {
    const { session, record, worktree } = this.live(sessionId);
    if (this.deps.sessions.hasActiveTurn(sessionId)) throw new RpcError('busy', 'Wait for the turn to finish first.');
    const rc = await this.remoteCommits(sessionId);
    if (!rc.head || !rc.commits.length) throw new RpcError('nothing_new', 'There is nothing new on GitHub.');
    if (rc.diverged) throw new RpcError('diverged', 'GitHub and the worktree have diverged, so ADE will not fast-forward. Ask the agent to merge instead.');
    if (rc.blocked.length) return { ok: false, blocked: rc.blocked, checkpoint: null, head: null };
    const before = (await git(['rev-parse', 'HEAD'], { cwd: worktree })).trim();
    const checkpoint = await snapshot(worktree, `refs/ade/pull-requests/${sessionId}/before-bring-in`, 'ADE before bringing in GitHub commits', session.inPlace);
    await git(['merge', '--ff-only', '--quiet', rc.head], { cwd: worktree });
    this.tracking.setPushedHead(sessionId, session.workspaceId, record.url, rc.head);
    this.patch(sessionId, (f) => ({ ...f, ahead: 0, diverged: false, pushedHead: rc.head, remoteHead: rc.head }));
    const n = rc.commits.length;
    this.deps.sessions.record(sessionId, {
      type: 'notice',
      level: 'info',
      text: `Brought ${n} commit${n === 1 ? '' : 's'} from GitHub into the worktree (${rc.files.length} file${rc.files.length === 1 ? '' : 's'}). The checkpoint before is ${checkpoint.slice(0, 7)}.`,
    });
    this.deps.repos.audit.append({
      workspaceId: session.workspaceId,
      sessionId,
      actor: 'user',
      action: 'session.pull_request.brought_in',
      detail: { url: record.url, from: before, to: rc.head, commits: rc.commits.map((c) => c.sha), files: rc.files, checkpoint },
    });
    this.deps.emit(session.workspaceId);
    return { ok: true, blocked: [], checkpoint, head: rc.head };
  }

  // ---- Mark ready and merge ----

  async markReady(sessionId: string): Promise<void> {
    const { session, record, cwd } = this.record(sessionId);
    const res = await this.gh(['pr', 'ready', record.url], cwd);
    if (res.code !== 0) throw new RpcError('gh_failed', `GitHub did not mark the pull request ready: ${(res.stderr || res.stdout).trim().slice(0, 600)}`);
    this.patch(sessionId, (f) => ({ ...f, state: f.state === 'draft' ? 'open' : f.state }));
    this.deps.repos.audit.append({ workspaceId: session.workspaceId, sessionId, actor: 'user', action: 'session.pull_request.marked_ready', detail: { url: record.url } });
    if (!isTerminal(session.state)) this.deps.sessions.record(sessionId, { type: 'notice', level: 'info', text: `Marked the pull request ready for review: ${record.url}` });
    this.deps.emit(session.workspaceId);
  }

  urlOf(sessionId: string): string | null {
    return this.deps.records()[sessionId]?.url ?? null;
  }

  async mergePreview(sessionId: string): Promise<PrMergePreview> {
    const { session, record, cwd } = this.record(sessionId);
    const pr = await this.ghJson<GhPr>(['pr', 'view', record.url, '--json', 'title,headRefOid,headRefName'], cwd);
    const ref = prRef(record.url);
    let methods: PrMergeMethod[] = ['squash', 'merge', 'rebase'];
    if (ref) {
      const res = await this.gh(['repo', 'view', `${ref.owner}/${ref.repo}`, '--json', 'squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed'], cwd);
      const allowed = res.code === 0 ? parse<{ squashMergeAllowed?: boolean; mergeCommitAllowed?: boolean; rebaseMergeAllowed?: boolean } | null>(res.stdout, null) : null;
      if (allowed) methods = methods.filter((m) => (m === 'squash' ? allowed.squashMergeAllowed : m === 'merge' ? allowed.mergeCommitAllowed : allowed.rebaseMergeAllowed));
    }
    const warnings: string[] = [];
    if (!isTerminal(session.state) && session.worktreePath && existsSync(session.worktreePath)) {
      const t = this.tracking.get(sessionId);
      const local = await this.localFacts(session.worktreePath, pr.headRefName || record.branch, pr.headRefOid || null, t?.pushedHead ?? null).catch(() => null);
      if (local?.ahead) warnings.push(`${local.ahead} commit${local.ahead === 1 ? '' : 's'} on GitHub that you have not seen in ADE.`);
      if (local?.unpushedFiles) warnings.push(`Changes not pushed: ${local.unpushedFiles} file${local.unpushedFiles === 1 ? '' : 's'} in the worktree ${local.unpushedFiles === 1 ? 'is' : 'are'} not on GitHub.`);
      for (const item of this.deps.receiptItems(sessionId)) warnings.push(`Open receipt item: ${item}`);
      for (const item of await this.deps.sensitiveWarnings(sessionId).catch(() => [])) warnings.push(`Not seen yet: ${item}`);
      for (const item of (await this.deps.acceptanceWarnings?.(sessionId).catch(() => [])) ?? []) warnings.push(`Acceptance not shown: ${item}`);
    }
    return { url: record.url, title: pr.title ?? '', head: pr.headRefOid ?? '', methods, warnings: warnings.slice(0, 200) };
  }

  /** Merges with the method the user picked, only if GitHub's head is still the one the dialog showed. */
  async merge(sessionId: string, method: PrMergeMethod, head: string): Promise<void> {
    const { session, record, cwd } = this.record(sessionId);
    const res = await this.gh(['pr', 'merge', record.url, `--${method}`, '--match-head-commit', head], cwd);
    if (res.code !== 0) throw new RpcError('merge_failed', `GitHub did not merge the pull request: ${(res.stderr || res.stdout).trim().slice(0, 1000)}`);
    // RV-24: criteria not shown at merge time go into the audit entry; they never block the merge.
    const acceptance = isTerminal(session.state) ? [] : ((await this.deps.acceptanceWarnings?.(sessionId).catch(() => [])) ?? []);
    this.deps.repos.audit.append({ workspaceId: session.workspaceId, sessionId, actor: 'user', action: 'session.pull_request.merged', detail: { url: record.url, method, head, ...(acceptance.length ? { acceptance } : {}) } });
    const after = await this.gh(['pr', 'view', record.url, '--json', 'state,mergedAt'], cwd).catch(() => null);
    const view = after?.code === 0 ? parse<GhPr | null>(after.stdout, null) : null;
    if (view?.state === 'MERGED') {
      this.patch(sessionId, (f) => ({ ...f, state: 'merged', finishedAt: view.mergedAt ?? new Date(this.now()).toISOString() }));
      if (!isTerminal(session.state)) await this.deps.landMerged(sessionId);
    } else if (!isTerminal(session.state)) {
      // A merge queue or required checks: GitHub took the request but has not merged yet.
      this.deps.sessions.record(sessionId, { type: 'notice', level: 'info', text: `Asked GitHub to merge ${record.url} (${method}). It has not merged yet; GitHub's rules decide when.` });
    }
    this.deps.emit(session.workspaceId);
  }
}
