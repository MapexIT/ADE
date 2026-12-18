/**
 * AP-16: changes to the user's own pull requests between two GitHub checks: merged, closed without merging, checks
 * that failed, and checks that passed again. Pure, apart from the query text.
 */

/** How the checks on a pull request's newest commit stand, from GitHub's `StatusCheckRollup.state`; null with none. */
export type PullChecks = 'pass' | 'fail' | 'running' | null;

export interface PullPulse {
  url: string;
  number: number;
  title: string;
  state: 'open' | 'merged' | 'closed';
  checks: PullChecks;
}

/** What is remembered of one pull request between checks, by URL. */
export type PulseMemory = Record<string, { state: PullPulse['state']; checks: PullChecks }>;

export interface PulseNotice {
  title: string;
  body: string;
  url: string;
}

/**
 * The user's newest open pull requests with the checks on their newest commit, and the newest merged or closed ones.
 * Asked on its own after the review lists, so a token that may not read checks only loses these notices.
 * Schema: GitHub's GraphQL API (`viewer.pullRequests`, `PullRequest.state`, `Commit.statusCheckRollup.state`).
 */
export const PULSE_QUERY = `query { viewer {
  open: pullRequests(states: OPEN, first: 30, orderBy: {field: UPDATED_AT, direction: DESC}) { nodes {
    number title url state commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } } }
  done: pullRequests(states: [MERGED, CLOSED], first: 20, orderBy: {field: UPDATED_AT, direction: DESC}) { nodes {
    number title url state } } } }`;

/** GitHub's rollup state in the words ADE uses. Pure. */
export function checksOf(state: string | null | undefined): PullChecks {
  switch ((state ?? '').toUpperCase()) {
    case 'SUCCESS':
      return 'pass';
    case 'FAILURE':
    case 'ERROR':
      return 'fail';
    case 'PENDING':
    case 'EXPECTED':
      return 'running';
    default:
      return null;
  }
}

interface GqlNode {
  number?: number;
  title?: string;
  url?: string;
  state?: string;
  commits?: { nodes?: ({ commit?: { statusCheckRollup?: { state?: string } | null } | null } | null)[] } | null;
}

/**
 * The pull requests from a `PULSE_QUERY` answer; null without the viewer. A field GitHub would not give (a token that
 * may not read checks) only leaves that part out. Pure.
 */
export function fromPulseQuery(body: unknown): PullPulse[] | null {
  const viewer = (body as { data?: { viewer?: { open?: { nodes?: (GqlNode | null)[] } | null; done?: { nodes?: (GqlNode | null)[] } | null } | null } } | null)?.data?.viewer;
  if (!viewer) return null;
  const out: PullPulse[] = [];
  for (const n of [...(viewer.open?.nodes ?? []), ...(viewer.done?.nodes ?? [])]) {
    if (!n || typeof n.number !== 'number' || typeof n.url !== 'string') continue;
    const s = (n.state ?? '').toUpperCase();
    const state = s === 'MERGED' ? 'merged' : s === 'CLOSED' ? 'closed' : s === 'OPEN' ? 'open' : null;
    if (!state) continue;
    out.push({ url: n.url, number: n.number, title: n.title ?? '', state, checks: state === 'open' ? checksOf(n.commits?.nodes?.at(-1)?.commit?.statusCheckRollup?.state) : null });
  }
  return out;
}

const repoOf = (url: string) => /github\.com\/([^/]+\/[^/]+)\/pull\/\d+/.exec(url)?.[1] ?? 'GitHub';

/**
 * What changed since the last check, and what to remember now. Only pull requests seen open last time can say
 * anything, so the first check, and one created and merged between two checks, stay quiet. Checks that pass say so
 * only after they ran or failed, not every time they are asked. Pure.
 */
export function pulseChanges(before: PulseMemory | null, now: readonly PullPulse[]): { notices: PulseNotice[]; memory: PulseMemory } {
  const memory: PulseMemory = {};
  const notices: PulseNotice[] = [];
  for (const pr of now) {
    if (memory[pr.url]) continue;
    memory[pr.url] = { state: pr.state, checks: pr.checks };
    const was = before?.[pr.url];
    if (!was || was.state !== 'open') continue;
    const body = `#${pr.number} ${pr.title} (${repoOf(pr.url)})`;
    if (pr.state === 'merged') notices.push({ title: 'Your pull request was merged', body, url: pr.url });
    else if (pr.state === 'closed') notices.push({ title: 'Your pull request was closed without merging', body, url: pr.url });
    else if (pr.checks === 'fail' && was.checks !== 'fail') notices.push({ title: 'Checks failed on your pull request', body, url: pr.url });
    else if (pr.checks === 'pass' && (was.checks === 'fail' || was.checks === 'running')) notices.push({ title: 'Checks passed on your pull request', body, url: pr.url });
  }
  return { notices, memory };
}
