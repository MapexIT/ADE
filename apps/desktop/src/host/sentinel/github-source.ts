import { RpcError, type SentinelItem, type SentinelProject } from '@ade/contracts';
import type { SentinelComment, SentinelSnapshot } from '@ade/session-core';
import { graphProblem, type GitHubGraph } from '../github-graph.ts';

/**
 * CO-17: GitHub for the Sentinel. All watched items are read with one GraphQL request per twenty of them, so each gets
 * its look every minute at a fraction of the requests (and of the rate limit). Field names were checked against
 * GitHub's schema on 2026-12-17.
 */

const PER_REQUEST = 20;
const LIST = 50;

const COMMENT = 'id url body createdAt authorAssociation author{login __typename}';
const READ = `
fragment I on Issue{id title body state url authorAssociation author{login} comments(last:30){nodes{${COMMENT}}}}
fragment P on PullRequest{id title body state url isDraft authorAssociation author{login} mergeable reviewDecision headRefName headRefOid baseRefName isCrossRepository
 comments(last:30){nodes{${COMMENT}}}
 reviews(last:20){nodes{id url body state submittedAt authorAssociation author{login __typename}}}
 reviewThreads(last:30){nodes{path line comments(last:10){nodes{${COMMENT} state publishedAt}}}}
 statusCheckRollup{state contexts(first:100){pageInfo{hasNextPage} nodes{__typename ... on CheckRun{name conclusion status detailsUrl startedAt checkSuite{workflowRun{event workflow{name}}}} ... on StatusContext{context state targetUrl}}}}}
fragment D on ProjectV2Item{fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name}} content{__typename ...I ...P ... on DraftIssue{id title body creator{login}}}}`;

/** GitHub refuses a query that defines a fragment it does not use, so only the needed ones are sent. */
const fragments = (project: boolean) => (project ? READ : READ.slice(0, READ.indexOf('fragment D ')));

interface Author {
  login?: string;
  __typename?: string;
}
interface GqlComment {
  id: string;
  url?: string;
  body?: string;
  createdAt?: string;
  authorAssociation?: string;
  author?: Author | null;
}
interface GqlCheck {
  __typename?: string;
  name?: string;
  conclusion?: string | null;
  status?: string;
  detailsUrl?: string;
  startedAt?: string | null;
  checkSuite?: { workflowRun?: { event?: string; workflow?: { name?: string } } | null } | null;
  context?: string;
  state?: string;
  targetUrl?: string;
}
interface GqlContent {
  __typename?: string;
  id?: string;
  title?: string;
  body?: string;
  state?: string;
  url?: string;
  isDraft?: boolean;
  authorAssociation?: string;
  author?: Author | null;
  creator?: Author | null;
  mergeable?: string;
  reviewDecision?: string | null;
  headRefName?: string;
  headRefOid?: string;
  baseRefName?: string;
  isCrossRepository?: boolean;
  comments?: { nodes?: (GqlComment | null)[] };
  reviews?: { nodes?: ({ state?: string; submittedAt?: string | null } & GqlComment)[] };
  reviewThreads?: { nodes?: { path?: string; line?: number | null; comments?: { nodes?: (GqlComment & { state?: string; publishedAt?: string | null })[] } }[] };
  statusCheckRollup?: { state?: string; contexts?: { pageInfo?: { hasNextPage?: boolean }; nodes?: GqlCheck[] } } | null;
}
interface GqlProjectItem {
  fieldValueByName?: { name?: string } | null;
  content?: GqlContent | null;
}

export interface GitHubRead {
  snapshot: SentinelSnapshot;
  /** What a comment is added to; null for a draft, which has no comments. */
  subjectId: string | null;
  /** GitHub's own spelling of its address. */
  url?: string | undefined;
}

const INSIDERS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const FAILED = new Set(['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE', 'ERROR']);
/** Neither passed nor failed: someone has to let it run, or start it again. */
const UNFINISHED = new Set(['ACTION_REQUIRED', 'CANCELLED', 'STALE']);

/** GitHub keeps every run of a check on a commit; like its own page and `gh pr checks`, only the newest of each counts. */
function newestChecks(checks: readonly GqlCheck[]): GqlCheck[] {
  const newest = new Map<string, GqlCheck>();
  for (const c of checks) {
    const run = c.checkSuite?.workflowRun;
    const key = c.__typename === 'StatusContext' ? `status/${c.context}` : `${c.name}/${run?.workflow?.name ?? ''}/${run?.event ?? ''}`;
    const before = newest.get(key);
    if (!before || (c.startedAt ?? '') >= (before.startedAt ?? '')) newest.set(key, c);
  }
  return [...newest.values()];
}
const VERDICT: Record<string, string> = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes requested', COMMENTED: 'commented' };
const word = (s: string | undefined) => (s ? s[0]!.toUpperCase() + s.slice(1).toLowerCase() : 'Open');

/** One issue, pull request or draft as a snapshot. Null when GitHub left it out (deleted, or not visible). Pure. */
export function toSnapshot(content: GqlContent | null | undefined, viewer: string | null, status: string | null = null): GitHubRead | null {
  if (!content?.id || typeof content.title !== 'string') return null;
  const insider = (association: string | undefined, author: Author | null | undefined) => author?.__typename !== 'Bot' && (INSIDERS.has(association ?? '') || (!!viewer && author?.login === viewer));
  const base = (c: GqlComment, at = c.createdAt) => ({ id: c.id, url: c.url ?? null, author: c.author?.login ?? 'ghost', trusted: insider(c.authorAssociation, c.author), text: c.body ?? '', at: at ?? '' });
  const draft = content.__typename === 'DraftIssue';
  const comments: SentinelComment[] = [];
  for (const c of content.comments?.nodes ?? []) if (c) comments.push({ ...base(c), where: 'comment' });
  for (const r of content.reviews?.nodes ?? []) {
    // A review that only carries line comments has no text of its own; those come from its threads.
    if (!r.submittedAt || !VERDICT[r.state ?? ''] || (r.state === 'COMMENTED' && !r.body?.trim())) continue;
    comments.push({ ...base(r, r.submittedAt), where: 'review', verdict: VERDICT[r.state!]! });
  }
  // The user also sees their own comments of a review they have not sent yet; those are not news until it is.
  for (const t of content.reviewThreads?.nodes ?? []) for (const c of t.comments?.nodes ?? []) if (c.state !== 'PENDING') comments.push({ ...base(c, c.publishedAt ?? c.createdAt), where: 'line', place: `${t.path ?? 'a file'}${t.line ? `:${t.line}` : ''}` });

  let pull: SentinelSnapshot['pull'] = null;
  if (content.headRefOid) {
    const rollup = content.statusCheckRollup;
    const checks = newestChecks(rollup?.contexts?.nodes ?? []);
    // Past the first hundred only GitHub's own sum is known.
    const rest = rollup?.contexts?.pageInfo?.hasNextPage ? rollup.state : undefined;
    const failing = checks.filter((c) => FAILED.has((c.__typename === 'StatusContext' ? c.state : c.conclusion) ?? '')).map((c) => ({ name: c.name ?? c.context ?? 'A check', url: c.detailsUrl ?? c.targetUrl ?? null }));
    const pending = checks.some((c) => (c.__typename === 'StatusContext' ? c.state === 'PENDING' || c.state === 'EXPECTED' : c.status !== 'COMPLETED')) || rest === 'PENDING' || rest === 'EXPECTED';
    const unfinished = checks.some((c) => c.__typename !== 'StatusContext' && UNFINISHED.has(c.conclusion ?? ''));
    pull = {
      headRef: content.headRefName ?? '',
      headSha: content.headRefOid,
      baseRef: content.baseRefName ?? '',
      fork: !!content.isCrossRepository,
      // Wait for every check, so one broken build is one message and not one per check.
      ci: !checks.length ? 'none' : pending ? 'pending' : failing.length || rest === 'FAILURE' || rest === 'ERROR' ? 'failing' : unfinished ? 'unfinished' : 'passing',
      approved: content.reviewDecision === 'APPROVED',
      mergeable: content.mergeable === 'CONFLICTING' ? 'no' : content.mergeable === 'MERGEABLE' ? 'yes' : 'unknown',
      failing,
    };
  }
  const state = draft ? 'Draft' : content.isDraft && content.state === 'OPEN' ? 'Open, draft' : word(content.state);
  return {
    subjectId: draft ? null : content.id,
    url: content.url,
    snapshot: {
      title: content.title,
      body: (content.body ?? '').replace(/\r\n/g, '\n'),
      state: status ? `${state} · ${status}` : state,
      // Only people with access to a project can write its drafts.
      bodyTrusted: draft || insider(content.authorAssociation, content.author),
      author: (content.author ?? content.creator)?.login ?? null,
      closed: content.state === 'CLOSED' || content.state === 'MERGED',
      comments,
      pull,
    },
  };
}

/** "owner/repo" and number from an issue's or pull request's address. Pure. */
export function githubItemOf(url: string): { repo: string; number: number; kind: 'issue' | 'pull' } | null {
  const m = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(issues|pull)\/(\d+)(?:[/?#].*)?$/.exec(url);
  return m ? { repo: m[1]!, number: Number(m[3]), kind: m[2] === 'pull' ? 'pull' : 'issue' } : null;
}

const q = (s: string) => JSON.stringify(s);

export class GitHubSource {
  /** The signed-in login, known after the first answer. */
  login: string | null = null;
  constructor(private readonly graph: GitHubGraph) {}

  async who(): Promise<string | null> {
    this.login ??= (await this.graph.query<{ viewer: { login?: string } }>('{viewer{login}}')).data.viewer?.login ?? null;
    return this.login;
  }

  reset(): void {
    this.login = null;
    this.graph.reset();
  }

  /** Every item's snapshot, or why it could not be read. One request per twenty items; a failed one affects only its own. */
  async read(items: readonly Pick<SentinelItem, 'url' | 'projectItemId'>[]): Promise<(GitHubRead | { problem: string })[]> {
    const out: (GitHubRead | { problem: string })[] = [];
    for (let i = 0; i < items.length; i += PER_REQUEST) {
      const part = items.slice(i, i + PER_REQUEST);
      const fields = part.map((it, n) => (it.projectItemId ? `w${n}:node(id:${q(it.projectItemId)}){...D}` : `w${n}:resource(url:${q(it.url)}){__typename ...I ...P}`));
      try {
        const { data, errors } = await this.graph.query<Record<string, unknown>>(`{viewer{login} ${fields.join(' ')}}${fragments(part.some((it) => it.projectItemId))}`);
        this.login = (data.viewer as { login?: string } | undefined)?.login ?? this.login;
        part.forEach((it, n) => {
          const raw = data[`w${n}`];
          const item = it.projectItemId ? (raw as GqlProjectItem | null) : null;
          const read = item ? toSnapshot(item.content, this.login, item.fieldValueByName?.name ?? null) : it.projectItemId ? null : toSnapshot(raw as GqlContent | null, this.login);
          const own = errors.filter((e) => e.path?.[0] === `w${n}`);
          out.push(read ?? { problem: own.some((e) => e.type !== 'NOT_FOUND') ? graphProblem(own) : 'GitHub does not show this item any more. It may have been deleted, or your login may not see it.' });
        });
      } catch (err) {
        for (const _ of part) out.push({ problem: (err as Error).message });
      }
    }
    return out;
  }

  async comment(subjectId: string, body: string): Promise<string | null> {
    const { data } = await this.graph.query<{ addComment: { commentEdge?: { node?: { url?: string } } } | null }>('mutation($id:ID!,$body:String!){addComment(input:{subjectId:$id,body:$body}){commentEdge{node{url}}}}', { id: subjectId, body });
    if (!data.addComment) throw new RpcError('github_failed', 'GitHub did not take the comment.');
    return data.addComment.commentEdge?.node?.url ?? null;
  }

  /** The end of each failing GitHub Actions job's log, for the first three. Other CI systems only have a link. */
  async logs(repo: string, failing: readonly { name: string; url: string | null }[]): Promise<string> {
    const jobs = failing.flatMap((f) => {
      const job = /\/job\/(\d+)/.exec(f.url ?? '')?.[1];
      return job ? [{ name: f.name, job }] : [];
    });
    const texts = await Promise.all(
      jobs.slice(0, 3).map(async ({ name, job }) => {
        const res = await this.graph.gh(['run', 'view', '--repo', repo, '--job', job, '--log-failed']);
        return res.code === 0 && res.stdout.trim() ? `The end of the log of ${name}:\n${res.stdout.trim().slice(-4000)}` : '';
      }),
    );
    return texts.filter(Boolean).join('\n\n');
  }

  async repos(): Promise<{ name: string; private: boolean }[]> {
    const out: { name: string; private: boolean }[] = [];
    let after = '';
    for (let page = 0; page < 5; page++) {
      const { data } = await this.graph.query<{ viewer: { repositories?: { pageInfo?: { hasNextPage?: boolean; endCursor?: string }; nodes?: ({ nameWithOwner?: string; isPrivate?: boolean } | null)[] } } }>(
        `{viewer{repositories(first:100,isArchived:false,orderBy:{field:PUSHED_AT,direction:DESC},affiliations:[OWNER,COLLABORATOR,ORGANIZATION_MEMBER],ownerAffiliations:[OWNER,COLLABORATOR,ORGANIZATION_MEMBER]${after ? `,after:${q(after)}` : ''}){pageInfo{hasNextPage endCursor} nodes{nameWithOwner isPrivate}}}}`,
      );
      const list = data.viewer?.repositories;
      for (const r of list?.nodes ?? []) if (r?.nameWithOwner) out.push({ name: r.nameWithOwner, private: !!r.isPrivate });
      if (!list?.pageInfo?.hasNextPage || !list.pageInfo.endCursor) break;
      after = list.pageInfo.endCursor;
    }
    return out;
  }

  /** Open projects of the user and of their organisations. Needs the `read:project` scope. */
  async projects(): Promise<SentinelProject[]> {
    const P = 'projectsV2(first:50){nodes{id title url closed}}';
    type Owner = { login?: string; projectsV2?: { nodes?: ({ id: string; title: string; url: string; closed?: boolean } | null)[] } };
    const { data, errors } = await this.graph.query<{ viewer: Owner & { organizations?: { nodes?: (Owner | null)[] } } }>(`{viewer{login ${P} organizations(first:50){nodes{login ${P}}}}}`);
    const owners = [data.viewer, ...(data.viewer?.organizations?.nodes ?? [])];
    const found = owners.flatMap((o) => (o?.projectsV2?.nodes ?? []).flatMap((p) => (p && !p.closed ? [{ id: p.id, title: p.title, url: p.url, owner: o?.login ?? '' }] : [])));
    if (!found.length && errors.length) throw new RpcError('github_failed', graphProblem(errors));
    // A project can be listed under the user and an organisation.
    return [...new Map(found.map((p) => [p.id, p])).values()];
  }

  async list(repo: string, kind: 'issue' | 'pull'): Promise<SentinelItem[]> {
    const [owner, name] = repo.split('/') as [string, string];
    const field = kind === 'pull' ? 'pullRequests' : 'issues';
    type Node = { number: number; title: string; url: string; isDraft?: boolean };
    const { data } = await this.graph.query<{ repository: Record<string, { nodes?: (Node | null)[] }> | null }>(
      `{repository(owner:${q(owner)},name:${q(name)}){${field}(first:${LIST},states:OPEN,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number title url${kind === 'pull' ? ' isDraft' : ''}}}}}`,
    );
    return (data.repository?.[field]?.nodes ?? []).flatMap((n) =>
      n ? [{ source: 'github' as const, kind, ref: `${repo}#${n.number}`, title: n.title, url: n.url, state: n.isDraft ? 'Open, draft' : 'Open', repo, projectItemId: null, project: null }] : [],
    );
  }

  /** A project's items that are not archived, up to 200. */
  async projectItems(projectId: string): Promise<SentinelItem[]> {
    type Node = { id: string; isArchived?: boolean; fullDatabaseId?: string | null; fieldValueByName?: { name?: string } | null; content?: { __typename?: string; title?: string; number?: number; url?: string; state?: string; isDraft?: boolean; repository?: { nameWithOwner?: string } } | null };
    type Page = { node: { title?: string; url?: string; items?: { pageInfo?: { hasNextPage?: boolean; endCursor?: string }; nodes?: (Node | null)[] } } | null };
    const out: SentinelItem[] = [];
    let after = '';
    for (let page = 0; page < 2; page++) {
      const { data } = await this.graph.query<Page>(
        `{node(id:${q(projectId)}){... on ProjectV2{title url items(first:100${after ? `,after:${q(after)}` : ''}){pageInfo{hasNextPage endCursor} nodes{id isArchived fullDatabaseId fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name}} content{__typename ... on Issue{title number url state repository{nameWithOwner}} ... on PullRequest{title number url state isDraft repository{nameWithOwner}} ... on DraftIssue{title}}}}}}}`,
      );
      const project = data.node;
      for (const n of project?.items?.nodes ?? []) {
        const c = n?.content;
        if (!n || n.isArchived || !c?.title) continue;
        const draft = c.__typename === 'DraftIssue';
        const repo = c.repository?.nameWithOwner ?? null;
        const state = draft ? 'Draft' : word(c.state);
        out.push({
          source: 'github',
          kind: draft ? 'draft' : c.__typename === 'PullRequest' ? 'pull' : 'issue',
          ref: draft ? `Draft in ${project?.title ?? 'a project'}` : `${repo}#${c.number}`,
          title: c.title,
          url: draft ? `${project?.url ?? 'https://github.com'}?pane=issue&itemId=${n.fullDatabaseId ?? ''}` : c.url!,
          state: n.fieldValueByName?.name ? `${state} · ${n.fieldValueByName.name}` : state,
          repo,
          projectItemId: n.id,
          project: project?.title ?? null,
        });
      }
      if (!project?.items?.pageInfo?.hasNextPage || !project.items.pageInfo.endCursor) break;
      after = project.items.pageInfo.endCursor;
    }
    return out;
  }

  /** One issue or pull request by its address. */
  async lookup(url: string): Promise<SentinelItem> {
    const at = githubItemOf(url);
    if (!at) throw new RpcError('not_found', 'That is not the address of a GitHub issue or pull request.');
    const [read] = await this.read([{ url, projectItemId: null }]);
    if (!read || 'problem' in read) throw new RpcError('not_found', read?.problem ?? 'GitHub does not show this item.');
    // A typed address may have other capitals, or the name from before a move: one item must not be watched twice.
    const { repo, number, kind } = githubItemOf(read.url ?? '') ?? at;
    return { source: 'github', kind, ref: `${repo}#${number}`, title: read.snapshot.title, url: `https://github.com/${repo}/${kind === 'pull' ? 'pull' : 'issues'}/${number}`, state: read.snapshot.state, repo, projectItemId: null, project: null };
  }
}
