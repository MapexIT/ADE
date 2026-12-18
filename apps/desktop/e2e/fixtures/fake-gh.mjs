#!/usr/bin/env node
/**
 * RV-19: a stand-in for the GitHub CLI in end-to-end runs (`ADE_FAKE_GH_ENTRY`). It answers the few `gh` calls ADE
 * makes from a JSON state file (`ADE_FAKE_GH_STATE`) that the test reads and edits, so no run reaches GitHub. Only the
 * shapes ADE reads are filled in.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const file = process.env.ADE_FAKE_GH_STATE;
if (!file) {
  process.stderr.write('ADE_FAKE_GH_STATE is not set\n');
  process.exit(1);
}
const load = () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {});
const save = (state) => writeFileSync(file, JSON.stringify(state, null, 2));
const out = (value) => process.stdout.write(typeof value === 'string' ? value : JSON.stringify(value));
const flag = (args, name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};

const args = process.argv.slice(2);
// Read-only calls never write, so a test editing the file between refreshes is never overwritten.
const state = { prs: [], comments: [], threads: [], logs: {}, baseRuns: {}, issues: [], requested: [], rest: null, ...load() };

const [cmd, sub] = args;
const find = (ref) => state.prs.find((p) => p.url === ref || String(p.number) === ref);

if (cmd === 'auth' && sub === 'status') {
  out('github.com\n  Logged in to github.com account e2e (keyring)\n');
} else if (cmd === 'pr' && sub === 'create') {
  const branch = flag(args, '--head');
  const number = state.prs.length + 1;
  const url = `https://github.com/acme/demo/pull/${number}`;
  const head = execFileSync('git', ['rev-parse', `refs/heads/${branch}`], { windowsHide: true, cwd: process.cwd(), encoding: 'utf8' }).trim();
  state.prs.push({
    number,
    url,
    title: flag(args, '--title') ?? 'Pull request',
    state: 'OPEN',
    isDraft: args.includes('--draft'),
    headRefName: branch,
    headRefOid: head,
    baseRefName: flag(args, '--base') ?? 'main',
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    reviewDecision: '',
    statusCheckRollup: [],
    latestReviews: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    mergedAt: null,
    closedAt: null,
  });
  save(state);
  out(`Creating pull request for ${branch} into main in acme/demo\n\n${url}\n`);
} else if (cmd === 'pr' && sub === 'list') {
  out(state.prs);
} else if (cmd === 'pr' && sub === 'view') {
  const pr = find(args[2]);
  if (!pr) {
    process.stderr.write('no pull requests found\n');
    process.exit(1);
  }
  out(pr);
} else if (cmd === 'pr' && sub === 'checks') {
  const pr = find(args[2]);
  out(
    (pr?.statusCheckRollup ?? []).map((c) => ({
      name: c.name,
      workflow: c.workflowName ?? '',
      link: c.detailsUrl ?? '',
      bucket: c.status !== 'COMPLETED' ? 'pending' : c.conclusion === 'SUCCESS' ? 'pass' : c.conclusion === 'FAILURE' ? 'fail' : 'skipping',
    })),
  );
} else if (cmd === 'pr' && sub === 'ready') {
  const pr = find(args[2]);
  if (pr) pr.isDraft = false;
  save(state);
} else if (cmd === 'pr' && sub === 'merge') {
  const pr = find(args[2]);
  if (pr) Object.assign(pr, { state: 'MERGED', mergedAt: new Date().toISOString() });
  save(state);
} else if (cmd === 'api' && sub === 'graphql' && args.some((a) => a.includes('done: pullRequests('))) {
  // AP-16: the user's own pull requests with their checks (`state.pulse.open`) and the merged or closed ones (`state.pulse.done`).
  const node = (p) => ({ number: p.number, title: p.title, url: p.url, state: p.state ?? 'OPEN', commits: { nodes: [{ commit: { statusCheckRollup: p.checks ? { state: p.checks } : null } }] } });
  out({ data: { viewer: { open: { nodes: (state.pulse?.open ?? []).map(node) }, done: { nodes: (state.pulse?.done ?? []).map(node) } } } });
} else if (cmd === 'api' && sub === 'graphql' && state.sentinel && !args.some((a) => a.includes('review-requested:@me'))) {
  // CO-17: the Sentinel's lists, looks and comments. `state.sentinel.items` has each item's content by address.
  const query = flag(args, '-f')?.replace(/^query=/, '') ?? '';
  const value = (name) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? '';
  const items = Object.entries(state.sentinel.items);
  const viewer = { login: 'e2e' };
  if (query.startsWith('mutation')) {
    // Kept beside the state file, so a test editing that one never loses a comment.
    const posted = `${file}.posted.json`;
    writeFileSync(posted, JSON.stringify([...(existsSync(posted) ? JSON.parse(readFileSync(posted, 'utf8')) : []), { id: value('id'), body: value('body') }]));
    out({ data: { addComment: { commentEdge: { node: { url: 'https://github.com/acme/demo/issues/3#issuecomment-1' } } } } });
  } else if (query.includes('repositories(first')) {
    out({ data: { viewer: { ...viewer, repositories: { pageInfo: { hasNextPage: false }, nodes: [{ nameWithOwner: 'acme/other', isPrivate: true }, { nameWithOwner: 'acme/demo', isPrivate: false }] } } } });
  } else if (query.includes('projectsV2(')) {
    process.stdout.write(JSON.stringify({ data: { viewer: { ...viewer, projectsV2: null, organizations: null } }, errors: [{ type: 'INSUFFICIENT_SCOPES', message: 'Your token has not been granted the required scopes', path: ['viewer', 'projectsV2'] }] }));
    process.exitCode = 1;
  } else if (/(issues|pullRequests)\(first/.test(query)) {
    const kind = query.includes('pullRequests(first') ? 'pullRequests' : 'issues';
    const part = kind === 'issues' ? '/issues/' : '/pull/';
    out({ data: { repository: { [kind]: { nodes: items.filter(([url]) => url.includes(part)).map(([url, c]) => ({ number: Number(url.split('/').at(-1)), title: c.title, url })) } } } });
  } else {
    const data = { viewer };
    for (const m of query.matchAll(/(w\d+):resource\(url:"([^"]+)"\)/g)) data[m[1]] = state.sentinel.items[m[2]] ?? null;
    out({ data });
  }
} else if (cmd === 'api' && sub === 'graphql' && args.some((a) => a.includes('review-requested:@me'))) {
  // AP-07, AP-14: the review requests the test put in the state file.
  out({ data: { viewer: { login: 'e2e', pullRequests: { nodes: [] } }, search: { nodes: state.requested ?? [] } } });
} else if (cmd === 'api' && /^repos\/[^/]+\/[^/]+\/pulls\/\d+(\/files)?(\?|$)/.test(sub ?? '') && state.rest) {
  out(sub.includes('/files') ? state.rest.files : state.rest.pull);
} else if (cmd === 'api' && sub === 'graphql') {
  out({
    data: {
      repository: {
        pullRequest: {
          reviews: { nodes: [] },
          comments: { nodes: state.comments.map((c) => ({ viewerDidAuthor: false, ...c, author: { __typename: 'User', login: c.author ?? 'ana' } })) },
          reviewThreads: { nodes: state.threads },
        },
      },
    },
  });
} else if (cmd === 'run' && sub === 'list') {
  const workflow = flag(args, '--workflow');
  out(state.baseRuns[workflow] ? [{ conclusion: state.baseRuns[workflow], headSha: '0'.repeat(40), url: 'https://github.com/acme/demo/actions/runs/1' }] : []);
} else if (cmd === 'run' && sub === 'view') {
  out(state.logs[flag(args, '--job')] ?? 'Error: expected 2 but got 3\n');
} else if (cmd === 'search' && sub === 'issues') {
  // CO-01 / CO-15: the issues assigned to the user (`state.issues`); nothing was authored by them.
  out(args.includes('--assignee=@me') ? (state.issues ?? []) : []);
} else if (cmd === 'repo' && sub === 'view') {
  out({ squashMergeAllowed: true, mergeCommitAllowed: true, rebaseMergeAllowed: false, nameWithOwner: 'acme/demo' });
} else {
  out('{}');
}
