import { CommitSha, REVIEW_PULL_LIMITS, RpcError, type ReviewPull, type Session, type Workspace } from '@ade/contracts';
import { git, parseRemotes } from '@ade/git';
import { givenTitle, isTerminal } from '@ade/session-core';
import { pullOf, repoOf } from './review-requests.ts';

/** Settings key: the newest review session of each pull request, by address. */
export const REVIEW_SESSIONS_KEY = 'reviewSessions';
const REMEMBERED = 200;
/** A fetch that waits for a password nobody sees must not keep the window busy for good. */
const FETCH_TIMEOUT_MS = 3 * 60_000;

export interface ReviewStartDeps {
  workspaces: () => Workspace[];
  /** A GitHub REST `GET`, with the same login the review requests were found with. */
  read: (path: string) => Promise<unknown>;
  /**
   * True while this pull request asks for the user's review (also when dismissed from Needs you); null before the first
   * check of GitHub ended, when nobody knows yet.
   */
  asked: (url: string) => boolean | null;
  session: (id: string) => Session | null;
  settings: { get<T>(key: string, fallback: T): T; set(key: string, value: unknown): void };
}

/**
 * "owner/repo" from a remote's address, or null when it is not on github.com. An SSH alias without a dot that names
 * GitHub (`git@github-work:owner/repo`) counts too. Pure.
 */
export function githubRepoOf(address: string): string | null {
  const m = /^(?:[a-z+]+:\/\/)?(?:[^@/\s]+@)?([^:/\s]+)(?::\d+(?=\/))?[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(address.trim());
  if (!m) return null;
  const at = m[1]!.toLowerCase();
  const isGitHub = at === 'github.com' || at === 'www.github.com' || at === 'ssh.github.com' || (!at.includes('.') && at.includes('github'));
  return isGitHub ? `${m[2]}/${m[3]}` : null;
}

interface RestPull {
  title?: string;
  body?: string | null;
  draft?: boolean;
  user?: { login?: string } | null;
  base?: { ref?: string; sha?: string };
  head?: { ref?: string; sha?: string };
  additions?: number;
  deletions?: number;
  changed_files?: number;
}

/** The pull request from REST `GET /pulls/{n}` and `/pulls/{n}/files`; null when GitHub left out what a review needs. Pure. */
export function fromRestPull(url: string, body: unknown, files: unknown): Omit<ReviewPull, 'workspaces' | 'session'> | null {
  const p = body as RestPull | null;
  const at = pullOf(url);
  const baseSha = CommitSha.safeParse(p?.base?.sha);
  const headSha = CommitSha.safeParse(p?.head?.sha);
  if (!p || !at || !baseSha.success || !headSha.success) return null;
  const text = (p.body ?? '').replace(/\r\n/g, '\n');
  const names = (Array.isArray(files) ? (files as ({ filename?: unknown } | null)[]) : []).flatMap((f) => (typeof f?.filename === 'string' ? [f.filename] : []));
  return {
    url,
    repo: `${at.owner}/${at.repo}`,
    number: at.number,
    title: p.title ?? '',
    author: p.user?.login ?? '',
    draft: !!p.draft,
    body: text.slice(0, REVIEW_PULL_LIMITS.body),
    bodyCut: text.length > REVIEW_PULL_LIMITS.body,
    base: p.base?.ref ?? '',
    baseSha: baseSha.data,
    head: p.head?.ref ?? '',
    headSha: headSha.data,
    additions: p.additions ?? 0,
    deletions: p.deletions ?? 0,
    changedFiles: Math.max(p.changed_files ?? 0, names.length),
    files: names.slice(0, REVIEW_PULL_LIMITS.files),
  };
}

/**
 * AP-14: a session that reviews a pull request. `pull` reads what the dialog shows and the agent is told; `prepare`
 * fetches the pull request's commits into the chosen repository, so the session's worktree can start on them. Both
 * only read from GitHub, and only for a pull request that waits for the user's review.
 */
export class ReviewStart {
  constructor(private readonly deps: ReviewStartDeps) {}

  private require(url: string): { owner: string; repo: string; number: number } {
    const at = pullOf(url);
    // Before the first check ended ADE cannot know, and does not refuse: GitHub still decides what may be read.
    if (!at || this.deps.asked(url) === false) throw new RpcError('not_found', 'That pull request is no longer waiting for your review.');
    return at;
  }

  async pull(url: string): Promise<ReviewPull> {
    const at = this.require(url);
    const path = `/repos/${at.owner}/${at.repo}/pulls/${at.number}`;
    // Without the file names the review can still start: the diff has them.
    const [body, files, workspaces] = await Promise.all([this.deps.read(path), this.deps.read(`${path}/files?per_page=${REVIEW_PULL_LIMITS.files}`).catch(() => []), this.homes(`${at.owner}/${at.repo}`)]);
    const pull = fromRestPull(url, body, files);
    if (!pull) throw new RpcError('github_failed', 'GitHub did not say which commits this pull request has.');
    return { ...pull, workspaces: workspaces.map(({ workspace }) => ({ id: workspace.id, name: workspace.name })), session: this.open(url) };
  }

  /** Open workspaces with a remote for `repo`, and that remote's name. */
  async homes(repo: string): Promise<{ workspace: Workspace; remote: string }[]> {
    const found = await Promise.all(
      this.deps.workspaces().map(async (workspace) => {
        const remote = await this.remoteFor(workspace.rootPath, repo).catch(() => null);
        return remote ? { workspace, remote } : null;
      }),
    );
    return found.filter((f): f is { workspace: Workspace; remote: string } => !!f).sort((a, b) => b.workspace.lastOpenedAt.localeCompare(a.workspace.lastOpenedAt));
  }

  /** The remote for `repo`: as Git resolves its address, or as it is written (`url.<base>.insteadOf` changes it). */
  async remoteFor(root: string, repo: string): Promise<string | null> {
    const resolved = parseRemotes(await git(['remote', '-v'], { cwd: root })).map((r) => [r.name, r.fetchUrl] as const);
    const written = (await git(['config', '--get-regexp', '^remote\\..*\\.url$'], { cwd: root }).catch(() => '')).split(/\r?\n/).flatMap((l) => {
      const m = /^remote\.(.+)\.url (.+)$/.exec(l);
      return m ? [[m[1]!, m[2]!] as const] : [];
    });
    return [...resolved, ...written].find(([, address]) => githubRepoOf(address)?.toLowerCase() === repo.toLowerCase())?.[0] ?? null;
  }

  /** Fetches the pull request's head and its base branch, and returns the commit the review session starts from. */
  async prepare(url: string, workspaceId: string, headSha: string, base: string): Promise<{ baseRef: string }> {
    this.require(url);
    const { cwd } = await this.fetchPull(url, workspaceId, base);
    const there = await git(['cat-file', '-e', `${headSha}^{commit}`], { cwd }).then(() => true, () => false);
    if (!there) throw new RpcError('stale', 'The pull request has changed on GitHub since this was opened. Open it again.');
    return { baseRef: headSha };
  }

  /** Fetches a pull request's head and its base branch into a workspace; nothing else changes there. Also used by CO-17. */
  async fetchPull(url: string, workspaceId: string, base: string): Promise<{ cwd: string }> {
    const workspace = this.deps.workspaces().find((w) => w.id === workspaceId);
    const repo = repoOf(url)!;
    const remote = workspace ? await this.remoteFor(workspace.rootPath, repo) : null;
    if (!workspace || !remote) throw new RpcError('wrong_repository', `That repository has no remote for ${repo}.`);
    const { number } = pullOf(url)!;
    const cwd = workspace.rootPath;
    try {
      await git(['check-ref-format', `refs/heads/${base}`], { cwd });
      await git(['fetch', '--quiet', '--no-tags', remote, `refs/pull/${number}/head`, `+refs/heads/${base}:refs/remotes/${remote}/${base}`], { cwd, timeoutMs: FETCH_TIMEOUT_MS });
    } catch (err) {
      throw new RpcError('fetch_failed', `Git could not fetch the pull request from ${remote}: ${(err as Error).message.trim().slice(0, 500)}`);
    }
    return { cwd };
  }

  /** Remembers the session that reviews a pull request, so the next look offers it instead of a second one. */
  started(url: string, sessionId: string): void {
    const all = Object.entries(this.deps.settings.get<Record<string, string>>(REVIEW_SESSIONS_KEY, {})).filter(([u]) => u !== url);
    this.deps.settings.set(REVIEW_SESSIONS_KEY, Object.fromEntries([...all, [url, sessionId]].slice(-REMEMBERED)));
  }

  private open(url: string): ReviewPull['session'] {
    const id = this.deps.settings.get<Record<string, string>>(REVIEW_SESSIONS_KEY, {})[url];
    const s = id ? this.deps.session(id) : null;
    return s && !isTerminal(s.state) ? { id: s.id, workspaceId: s.workspaceId, title: givenTitle(s) } : null;
  }
}
