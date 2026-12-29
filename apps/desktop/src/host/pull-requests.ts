import { findOnPath } from '@ade/acp-client';
import { LOOP_NO_LAND, BENCH_NO_LAND, RpcError, type PullRequestStatus, type Session } from '@ade/contracts';
import { LINKED_REFUSED } from '@ade/contracts'; // ST-12
import { hasLinks } from './linked-repos.ts'; // ST-12
import { changedFiles, currentBranch, git, revParse, snapshot } from '@ade/git';
import { isLive, isTerminal } from '@ade/session-core';
import { runFile, type CredentialCache, type Runner } from './connectors.ts';
import { onCurrentBase } from './moved-base.ts';
import type { PullRequestBoard } from './pull-request-board.ts';
import type { Repositories } from './repositories.ts';
import { requireBranch, type ReviewService } from './review-service.ts';
import type { SessionService } from './session-service.ts';
import type { WorkItemSync } from './work-item-sync.ts';

export interface PullRequestRecord {
  url: string;
  number: number | null;
  branch: string;
  openedAt: string;
  /** The last push from ADE after it was opened. */
  pushedAt?: string;
  /** Merged, while the session had newer work: said once. */
  keptOpen?: boolean;
  /** The files of the session at the last push, as a snapshot commit. */
  pushed?: string | null;
}

export const PULL_REQUESTS_KEY = 'pullRequests';
const KEY = PULL_REQUESTS_KEY;

/** The first JSON value in gh's output, or null. Pure. */
const json = <T>(text: string): T | null => {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
};

/**
 * RV-12, CO-05 to CO-07: a session's pull request. Opening one keeps the session open, so the agent can answer
 * review comments and failing checks and push again; the session lands when GitHub reports the merge.
 * Everything goes through the user's own `gh` login (or the stored GitHub token).
 */
export class PullRequestService {
  constructor(
    private readonly repos: Repositories,
    private readonly sessions: SessionService,
    private readonly review: ReviewService,
    private readonly creds: CredentialCache,
    private readonly sync: WorkItemSync,
    private readonly run: Runner = runFile,
    private readonly gh: string | null = findOnPath('gh'),
  ) {}

  /** RV-19: the Pull requests page's board, which also keeps the ledger of what went to the agent. Set by the composition root. */
  board: PullRequestBoard | null = null;

  private requireBoard(): PullRequestBoard {
    if (!this.board) throw new RpcError('unavailable', 'Pull request tracking is not available.');
    return this.board;
  }

  private all(): Record<string, PullRequestRecord> {
    return this.repos.settings.get<Record<string, PullRequestRecord>>(KEY, {});
  }

  record(sessionId: string): PullRequestRecord | null {
    return this.all()[sessionId] ?? null;
  }

  private env() {
    const token = this.creds.get('github');
    return { ...process.env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0', ...(token ? { GH_TOKEN: token } : {}) };
  }

  private async ghRun(args: string[], cwd: string, okCodes: number[] = [0]) {
    if (!this.gh) throw new RpcError('no_gh', 'The GitHub CLI (gh) is not installed.');
    const res = await this.run(this.gh, args, this.env(), cwd);
    if (!okCodes.includes(res.code)) throw new RpcError('gh_failed', `gh ${args[0]} ${args[1] ?? ''} failed: ${(res.stderr || res.stdout).trim().slice(0, 1000)}`);
    return res.stdout;
  }

  private worktreeSession(sessionId: string): Session & { worktreePath: string; baseCommit: string } {
    const s = this.repos.sessions.require(sessionId);
    if (!s.worktreePath || !s.baseCommit || isTerminal(s.state)) throw new RpcError('session_ended', 'This session has ended.');
    if (s.inPlace) throw new RpcError('in_place', 'A session in your checkout cannot open a pull request.');
    return s as Session & { worktreePath: string; baseCommit: string };
  }

  private requirePr(sessionId: string) {
    const s = this.worktreeSession(sessionId);
    const pr = this.record(sessionId);
    if (!pr) throw new RpcError('no_pull_request', 'This session has no pull request.');
    return { s, pr };
  }

  /**
   * RV-12: commits the selected files on the session branch, pushes it to `origin` and opens a pull request.
   * Only on this explicit call. `gh` and `origin` are checked before anything is committed.
   */
  async open(sessionId: string, input: { files: string[]; title: string; body: string; message?: string; draft: boolean; base?: string }): Promise<{ url: string }> {
    const s = this.worktreeSession(sessionId);
    if (s.loopRunId) throw new RpcError('loop', LOOP_NO_LAND); // PL-22
    if (s.benchRunId) throw new RpcError('bench', BENCH_NO_LAND); // HI-16: no pull request from a bench attempt
    if (hasLinks(this.repos, sessionId)) throw new RpcError('linked', LINKED_REFUSED); // ST-12
    if (this.record(sessionId)) throw new RpcError('exists', 'This session already has a pull request. Push your changes to it instead.');
    if (!this.gh) throw new RpcError('no_gh', 'The GitHub CLI (gh) is not installed.');
    const root = this.repos.workspaces.get(s.workspaceId)!.rootPath;
    await git(['remote', 'get-url', 'origin'], { cwd: root }).catch(() => {
      throw new RpcError('no_remote', 'This repository has no remote called origin.');
    });
    const base = await currentBranch(root);
    const { commit } = await this.review.commitForLanding(sessionId, input.files, input.message?.trim() || input.title, input.base);
    const push = await this.run('git', ['push', '-u', 'origin', s.branch!], this.env(), s.worktreePath);
    if (push.code !== 0) throw new RpcError('push_failed', `git push failed: ${(push.stderr || push.stdout).trim().slice(0, 1000)}`);
    const body = `${input.body || ''}${this.sync.pullRequestBodyExtra(s)}`.trim() || ' ';
    const args = ['pr', 'create', '--head', s.branch!, '--title', input.title, '--body', body, ...(base ? ['--base', base] : []), ...(input.draft ? ['--draft'] : [])];
    const out = await this.run(this.gh, args, this.env(), s.worktreePath);
    if (out.code !== 0) throw new RpcError('pr_failed', `The branch was pushed, but gh could not open the pull request: ${(out.stderr || out.stdout).trim().slice(0, 1000)}`);
    const url = out.stdout.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? '';
    const number = Number(/\/pull\/(\d+)/.exec(url)?.[1]) || null;
    this.repos.settings.set(KEY, { ...this.all(), [sessionId]: { url, number, branch: s.branch!, openedAt: new Date().toISOString(), pushed: await this.asPushed(s) } });
    // RV-19: the commit ADE pushed, so the page can tell commits on GitHub the user has not seen in ADE.
    this.board?.trackPushed(sessionId, s.workspaceId, url, (await git(['rev-parse', 'HEAD'], { cwd: s.worktreePath })).trim());
    this.repos.audit.append({ workspaceId: s.workspaceId, sessionId, actor: 'user', action: 'session.pull_request.opened', detail: { url, commit, branch: s.branch, files: input.files } });
    this.sessions.record(sessionId, { type: 'notice', level: 'info', text: `Opened a pull request: ${url}. The session stays open for review comments and checks; it lands when the pull request is merged.` });
    await this.sync.onPullRequest(s, url);
    return { url };
  }

  async status(sessionId: string): Promise<PullRequestStatus | null> {
    const pr = this.record(sessionId);
    const s = this.repos.sessions.get(sessionId);
    if (!pr || !s?.worktreePath) return null;
    const view = json<{ state?: string; reviewDecision?: string | null; number?: number }>(await this.ghRun(['pr', 'view', pr.url, '--json', 'state,reviewDecision,number,url'], s.worktreePath));
    // `gh pr checks` exits non-zero while checks fail or are pending; its JSON is still on stdout.
    const rawChecks = json<unknown>(await this.ghRun(['pr', 'checks', pr.url, '--json', 'name,bucket,link,workflow'], s.worktreePath, [0, 1, 8]));
    // A rate-limit or error object instead of the list, or null entries, read as no checks rather than a crash.
    const checks = (Array.isArray(rawChecks) ? rawChecks : []).filter((c): c is { name?: string; bucket?: string; link?: string; workflow?: string } => !!c && typeof c === 'object');
    if (view?.state === 'MERGED' && !isTerminal(s.state)) await this.landMerged(s, pr);
    return {
      url: pr.url,
      number: view?.number ?? pr.number,
      state: view?.state ?? 'UNKNOWN',
      reviewDecision: view?.reviewDecision || null,
      checks: checks.map((c) => ({ name: c.name ?? '', bucket: c.bucket ?? '', link: c.link ?? '', workflow: c.workflow ?? '' })),
    };
  }

  /**
   * RV-11 moves a session onto a newer commit, which leaves what was pushed before behind: GitHub would refuse the
   * next push. The old tip is joined to the branch (its content is in the files already), so nothing is forced. Only
   * for a tip this branch had itself: commits somebody else pushed are never passed over.
   */
  private async joinPushed(cwd: string, branch: string): Promise<void> {
    const pushed = await revParse(cwd, `refs/remotes/origin/${branch}`).catch(() => null);
    if (!pushed || (await git(['rev-list', '--count', `HEAD..${pushed}`], { cwd })).trim() === '0') return;
    const had = (await git(['reflog', 'show', '--format=%H', `refs/heads/${branch}`], { cwd }).catch(() => '')).split(/\r?\n/);
    if (had.includes(pushed)) await git(['merge', '-q', '-s', 'ours', '-m', `Join ${branch} as it was before it moved`, pushed], { cwd });
  }

  /** The files as they are now, with what was left out of the pull request: what comes later is told apart from it. */
  private asPushed(s: Session & { worktreePath: string }): Promise<string | null> {
    return snapshot(s.worktreePath, `refs/ade/pull-requests/${s.id}/pushed`, 'ADE pushed to the pull request').catch(() => null);
  }

  /** Commits whatever changed since the last push and pushes it to the pull request's branch. */
  async pushUpdate(sessionId: string, message: string): Promise<void> {
    const { s, pr } = this.requirePr(sessionId);
    if (this.sessions.hasActiveTurn(sessionId)) throw new RpcError('busy', 'Wait for the turn to finish first.');
    // Pushed after the merge, the work would be in no pull request, and the session would end as merged with it.
    const view = this.gh ? await this.run(this.gh, ['pr', 'view', pr.url, '--json', 'state'], this.env(), s.worktreePath).catch(() => null) : null;
    const state = json<{ state?: string }>(view?.stdout ?? '')?.state;
    if (state === 'MERGED' || state === 'CLOSED') throw new RpcError('not_open', `The pull request is ${state.toLowerCase()} already, so nothing was pushed. Land the new changes from Review instead.`);
    await requireBranch(s.worktreePath, pr.branch);
    const changed = (await git(['status', '--porcelain'], { cwd: s.worktreePath })).trim();
    if (changed) {
      await git(['add', '-A'], { cwd: s.worktreePath });
      await git(['commit', '-q', '-m', message], { cwd: s.worktreePath });
    }
    await this.joinPushed(s.worktreePath, pr.branch);
    const push = await this.run('git', ['push', 'origin', pr.branch], this.env(), s.worktreePath);
    if (push.code !== 0) throw new RpcError('push_failed', `git push failed: ${(push.stderr || push.stdout).trim().slice(0, 1000)}`);
    this.repos.settings.set(KEY, { ...this.all(), [sessionId]: { ...pr, pushedAt: new Date().toISOString(), pushed: await this.asPushed(s) } });
    this.board?.trackPushed(sessionId, s.workspaceId, pr.url, (await git(['rev-parse', 'HEAD'], { cwd: s.worktreePath })).trim());
    this.repos.audit.append({ workspaceId: s.workspaceId, sessionId, actor: 'user', action: 'session.pull_request.pushed', detail: { url: pr.url, committed: !!changed } });
    this.sessions.record(sessionId, { type: 'notice', level: 'info', text: changed ? `Pushed a new commit to ${pr.url}.` : `Pushed ${pr.branch}; there was nothing new to commit.` });
  }

  /**
   * CO-06 through the RV-19 ledger: the review comments the agent has not had yet (resolved threads and the user's own
   * left out), as one prompt. A second press sends only what is new.
   */
  async sendReviewComments(sessionId: string): Promise<{ count: number }> {
    this.requirePr(sessionId);
    return this.requireBoard().sendDefaultComments(sessionId);
  }

  /** CO-07 through the RV-19 ledger: the failing checks of the current head not yet sent, each with its log. */
  async sendFailedChecks(sessionId: string): Promise<{ count: number }> {
    this.requirePr(sessionId);
    return this.requireBoard().sendDefaultChecks(sessionId);
  }

  /** CO-05: lands every open session whose pull request GitHub reports as merged. */
  async pollMerges(): Promise<void> {
    if (!this.gh) return;
    for (const [sessionId, pr] of Object.entries(this.all())) {
      const s = this.repos.sessions.get(sessionId);
      if (!s?.worktreePath || isTerminal(s.state)) continue;
      const res = await this.run(this.gh, ['pr', 'view', pr.url, '--json', 'state'], this.env(), s.worktreePath).catch(() => null);
      if (res?.code === 0 && json<{ state?: string }>(res.stdout)?.state === 'MERGED') await this.landMerged(s, pr);
    }
  }

  /** CO-05: lands the session when it is still open and has a pull request (RV-19 calls this after a refresh or merge). */
  async landIfOpen(sessionId: string): Promise<void> {
    const s = this.repos.sessions.get(sessionId);
    const pr = this.record(sessionId);
    if (s && pr && !isTerminal(s.state)) await this.landMerged(s, pr);
  }

  /** Whether files changed since the last push, by the agent or by hand. What came from the pull request itself is not new. */
  private async hasNewerWork(s: Session & { worktreePath: string; baseCommit: string }, pr: PullRequestRecord): Promise<boolean> {
    const at = pr.pushedAt ?? pr.openedAt;
    const now = pr.pushed ? await snapshot(s.worktreePath, null).catch(() => null) : null;
    if (pr.pushed && now) {
      const then = await onCurrentBase(this.repos, s, pr.pushed, at).catch(() => null);
      if (!then) return true;
      const changed = await changedFiles(s.worktreePath, then, now);
      if (!changed.length) return false;
      const remote = await revParse(s.worktreePath, `refs/remotes/origin/${pr.branch}`).catch(() => null);
      if (!remote) return true;
      const apart = new Set((await changedFiles(s.worktreePath, remote, now)).map((f) => f.path));
      return changed.some((f) => apart.has(f.path));
    }
    for (const t of this.repos.turns.list(s.id)) {
      if (t.endedAt && t.startedAt > at && t.startCheckpoint && t.endCheckpoint && (await changedFiles(s.worktreePath, t.startCheckpoint, t.endCheckpoint)).length) return true;
    }
    return false;
  }

  private async landMerged(session: Session, pr: PullRequestRecord) {
    const s = this.repos.sessions.require(session.id);
    // The agent is at work: it is not stopped for this. The next look lands the session.
    if (isTerminal(s.state) || isLive(s.state) || this.sessions.hasActiveTurn(s.id)) return;
    // Work of after the last push is not in what was merged, and an ended session could not land it any more.
    if (await this.hasNewerWork(s as Session & { worktreePath: string; baseCommit: string }, pr)) {
      if (pr.keptOpen) return;
      this.repos.settings.set(KEY, { ...this.all(), [s.id]: { ...pr, keptOpen: true } });
      this.sessions.record(s.id, { type: 'notice', level: 'warning', text: `The pull request was merged: ${pr.url}. The session changed files after the last push, so it stays open. Land those changes, or discard the session.` });
      return;
    }
    this.sessions.record(s.id, { type: 'notice', level: 'info', text: `The pull request was merged: ${pr.url}` });
    await this.review.recordLanding(s.id, 'commit', [], { pullRequest: pr.url, branch: pr.branch }, 'merged');
  }
}
