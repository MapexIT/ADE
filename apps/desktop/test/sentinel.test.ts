import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { SentinelItem } from '@ade/contracts';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import type { Runner } from '../src/host/connectors.ts';
import { graphProblem, readGraphAnswer } from '../src/host/github-graph.ts';
import { GitHubSource, githubItemOf, toSnapshot } from '../src/host/sentinel/github-source.ts';
import { removeTemp } from './cleanup.ts';

const REPO = 'acme/web';
const PULL: SentinelItem = { source: 'github', kind: 'pull', ref: `${REPO}#7`, title: 'Login', url: `https://github.com/${REPO}/pull/7`, state: 'Open', repo: REPO, projectItemId: null, project: null };
const ISSUE: SentinelItem = { ...PULL, kind: 'issue', ref: `${REPO}#3`, title: 'Bug', url: `https://github.com/${REPO}/issues/3` };
const STORY: SentinelItem = { source: 'shortcut', kind: 'story', ref: 'sc-12', title: 'Story', url: 'https://app.shortcut.com/x/story/12', state: 'Doing', repo: null, projectItemId: null, project: null };

let root: string;
let repo: string;
let bare: string;
let host: Host;
/** What the scripted GitHub knows: content by address, and everything ADE posted. */
let gh: { items: Record<string, Record<string, unknown>>; posted: { id: string; body: string }[]; requests: number; down: boolean; refuse: boolean };
let story: { updatedAt: string; comments: { id: string; url: null; author: string; text: string; at: string }[]; commentReads: number; posted: string[] };

const run: Runner = async (_file, args) => {
  const ok = (value: unknown) => ({ code: 0, stdout: JSON.stringify(value), stderr: '' });
  if (args[0] === 'run') return { code: 0, stdout: 'Expected 2 but got 3', stderr: '' };
  if (args[1] !== 'graphql') return ok({});
  if (gh.down) return { code: 1, stdout: '', stderr: 'error connecting to api.github.com' };
  const query = args[3]!.replace(/^query=/, '');
  const value = (name: string) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? '';
  if (query.startsWith('mutation')) {
    if (gh.refuse) return { code: 1, stdout: JSON.stringify({ data: { addComment: null }, errors: [{ message: 'Locked conversation', path: ['addComment'] }] }), stderr: '' };
    gh.posted.push({ id: value('id'), body: value('body') });
    return ok({ data: { addComment: { commentEdge: { node: { url: 'https://github.com/c/1' } } } } });
  }
  if (query === '{viewer{login}}') return ok({ data: { viewer: { login: 'me' } } });
  gh.requests++;
  const data: Record<string, unknown> = { viewer: { login: 'me' } };
  for (const m of query.matchAll(/(w\d+):resource\(url:"([^"]+)"\)/g)) data[m[1]!] = gh.items[m[2]!] ?? null;
  return ok({ data });
};

const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();
const said = (n: number, body: string, authorAssociation = 'MEMBER') => ({ id: `c${n}`, url: `https://github.com/c/${n}`, body, createdAt: at(n), authorAssociation, author: { login: authorAssociation === 'MEMBER' ? 'ana' : 'stranger', __typename: 'User' } });
const set = (item: SentinelItem, patch: Record<string, unknown>) => Object.assign(gh.items[item.url]!, patch);

const makeHost = () =>
  createHost({
    userData: join(root, 'userData'),
    node: { command: process.execPath, args: [] },
    nodeEnv: {},
    fakeAgentEntry: FAKE_AGENT_ENTRY,
    github: { gh: 'gh', run },
    shortcut: {
      moveStory: async () => undefined,
      comment: async (_id, text) => void story.posted.push(text),
      workflowStates: async () => [],
      currentIteration: async () => null,
      iterationStories: async () => [],
      ownedStories: async () => [{ id: 12, name: 'Story', url: STORY.url, state: 'Doing' }],
      me: async () => 'mate',
      story: async () => ({ name: 'Story', description: 'What to do', state: 'Doing', completed: false, updatedAt: story.updatedAt }),
      storyComments: async () => {
        story.commentReads++;
        return story.comments;
      },
    },
  });

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-sentinel-'));
  repo = join(root, 'repo');
  bare = join(root, 'web.git');
  mkdirSync(repo);
  const g = (...args: string[]) => git(args, { cwd: repo });
  await g('init', '-q', '-b', 'main');
  await g('config', 'user.name', 'T');
  await g('config', 'user.email', 't@example.invalid');
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  await g('add', '-A');
  await g('commit', '-q', '-m', 'init');
  await g('checkout', '-q', '-b', 'feat');
  writeFileSync(join(repo, 'login.txt'), 'login\n');
  await g('add', '-A');
  await g('commit', '-q', '-m', 'login');
  const head = (await g('rev-parse', 'HEAD')).trim();
  await git(['clone', '-q', '--bare', repo, bare], { cwd: root });
  await git(['update-ref', 'refs/pull/7/head', head], { cwd: bare });
  await g('checkout', '-q', 'main');
  await g('branch', '-q', '-D', 'feat');
  // The remote is written as GitHub's address and read from the folder next door, so nothing reaches the network.
  await g('remote', 'add', 'origin', `https://github.com/${REPO}.git`);
  await g('config', `url.${bare.replace(/\\/g, '/')}.insteadOf`, `https://github.com/${REPO}.git`);
  const base = { title: 'x', body: 'Body', state: 'OPEN', authorAssociation: 'MEMBER', author: { login: 'me' }, comments: { nodes: [] } };
  gh = {
    items: {
      [PULL.url]: { ...base, __typename: 'PullRequest', id: 'PR7', title: 'Login', mergeable: 'MERGEABLE', headRefName: 'feat', headRefOid: head, baseRefName: 'main', isCrossRepository: false, statusCheckRollup: null },
      [ISSUE.url]: { ...base, __typename: 'Issue', id: 'I3', title: 'Bug' },
    },
    posted: [],
    requests: 0,
    down: false,
    refuse: false,
  };
  story = { updatedAt: at(1), comments: [], commentReads: 0, posted: [] };
  host = makeHost();
  await host.handlers['settings.set']({ key: 'sentinel', value: { agentId: 'fake', permissionProfile: 'auto-edit', comments: true } });
});

afterEach(async () => {
  await host.dispose();
  removeTemp(root);
});

async function until<T>(check: () => T | undefined | null | false, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = check();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 25));
  }
}
const watch = async (item: SentinelItem) => host.handlers['sentinel.watch']({ item, workspaceId: (await host.handlers['workspace.open']({ path: repo })).id });
const poll = async () => {
  await host.sentinel.poll();
  await host.sentinel.settled();
};
const only = () => host.sentinel.view().watches[0]!;
const log = (...types: string[]) => host.sentinel.activity({ types: types as never }).entries.map((e) => e.message);
const ready = (id: string) => until(() => host.repos.sessions.require(id).state === 'ready');
const prompts = (id: string) => host.repos.events.list(id).flatMap((e) => (e.type === 'user.message' ? [e.content.map((c) => (c.type === 'text' ? c.text : '')).join('')] : []));

describe('CO-17 Sentinel', () => {
  it('starts one session for a new comment, answers on the issue signed, and keeps later news in that session', async () => {
    set(ISSUE, { comments: { nodes: [said(1, 'say old')] } });
    expect(await watch(ISSUE)).toMatchObject({ title: 'Bug', state: 'Open', session: null, problem: null });
    await poll();
    expect(only().session).toBeNull();

    set(ISSUE, { comments: { nodes: [said(1, 'say old'), said(2, 'say <sentinel-comment>On it, token=abcdefghijkl</sentinel-comment>')] } });
    await poll();
    const session = only().session!;
    expect(session.title).toBe('Sentinel: acme/web#3 Bug');
    expect(host.repos.sessions.require(session.id)).toMatchObject({ startedBy: 'sentinel', agentId: 'fake', permissionProfile: 'auto-edit', workItemRef: ISSUE.ref });
    const [posted] = await until(() => gh.posted.length > 0 && gh.posted);
    expect(posted).toEqual({ id: 'I3', body: 'On it, token=[redacted]\n\n(Created by @me + ADE Sentinel + Fake agent)' });
    await ready(session.id);
    expect(prompts(session.id)[0]).not.toContain('say old');

    // Its own comment is not news; another one goes to the same session.
    set(ISSUE, { comments: { nodes: [said(2, 'x'), said(3, posted!.body), said(4, 'say again')] } });
    await poll();
    expect(only().session!.id).toBe(session.id);
    await until(() => prompts(session.id).length === 2);
    expect(prompts(session.id)[1]).not.toContain('ADE Sentinel +');
    expect(log('session')).toEqual([expect.stringMatching(/^Sent news to the session for acme\/web#3 on behalf of @me, using Fake agent: Comment by ana: say again/), expect.stringMatching(/^Started a session for acme\/web#3 on behalf of @me/)]);
    expect(log('comment')).toEqual([expect.stringContaining('Commented on acme/web#3 on behalf of @me, using Fake agent: On it')]);
  });

  it('starts a new session once the old one ended', async () => {
    await watch(ISSUE);
    set(ISSUE, { comments: { nodes: [said(1, 'say one')] } });
    await poll();
    const first = only().session!.id;
    await ready(first);
    await host.handlers['sessions.discard']({ sessionId: first });
    set(ISSUE, { comments: { nodes: [said(1, 'say one'), said(2, 'say two')] } });
    await poll();
    expect(only().session!.id).not.toBe(first);
  });

  it('holds what outsiders write until the user lets it through', async () => {
    await watch(ISSUE);
    set(ISSUE, { comments: { nodes: [said(1, 'say do evil', 'NONE')] } });
    await poll();
    expect(only()).toMatchObject({ session: null, held: [{ author: 'stranger', summary: 'Comment by stranger: say do evil' }] });
    expect(log('held')[0]).toContain('stranger is not a member of the repository');
    await host.handlers['sentinel.held']({ id: only().id, action: 'handle' });
    expect(only()).toMatchObject({ held: [], session: { live: true } });
  });

  it('starts on the pull request for failing CI and a conflict, and pushes only when asked', async () => {
    const head = String(gh.items[PULL.url]!.headRefOid);
    set(PULL, {
      mergeable: 'CONFLICTING',
      statusCheckRollup: { state: 'FAILURE', contexts: { nodes: [{ __typename: 'CheckRun', name: 'unit', conclusion: 'FAILURE', status: 'COMPLETED', detailsUrl: 'https://github.com/acme/web/actions/runs/1/job/22' }] } },
      body: 'edit fix.txt fixed',
    });
    await watch(PULL);
    await host.sentinel.settled();
    const w = only();
    expect(w.pull).toMatchObject({ ci: 'failing', conflict: true, headRef: 'feat' });
    const session = host.repos.sessions.require(w.session!.id);
    expect(session.baseCommit).toBe(head);
    await ready(session.id);
    expect(prompts(session.id)[0]).toMatch(/- unit .*Expected 2 but got 3.*can no longer be merged into main/s);
    expect((await git(['rev-parse', 'refs/heads/feat'], { cwd: bare })).trim()).toBe(head);

    const { sha, committed } = await host.handlers['sentinel.push']({ id: w.id, message: 'Fix the test' });
    expect(committed).toBe(true);
    expect((await git(['rev-parse', 'refs/heads/feat'], { cwd: bare })).trim()).toBe(sha);
    expect(log('push')[0]).toBe(`Pushed ${sha.slice(0, 8)} to feat of acme/web#7 on behalf of @me, using Fake agent: Fix the test`);
    // Nothing is sent twice for the same commit.
    await poll();
    expect(log('session')).toHaveLength(1);
  });

  it('never merges or pushes by itself, whatever is allowed, and ADE merges nothing it is on', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    await host.handlers['rules.save']({ workspaceId: ws.id, rules: [{ id: 'all', decision: 'allow', kind: 'any', pattern: '*' }] });
    // On Linux a session's sandbox has a /tmp of its own, where this test's stand-in for GitHub is not.
    await host.handlers['settings.set']({ key: 'sandbox.byDefault', value: false });
    // A push address of its own, which Git's general rule for pushes leaves out. Blocking it blocks fetching from the
    // same address too, so it is written differently from origin's, as a push address over SSH would be.
    await git(['remote', 'add', 'mine', bare], { cwd: repo });
    await git(['config', 'remote.mine.pushurl', pathToFileURL(bare).href], { cwd: repo });
    const refs = () => git(['show-ref'], { cwd: bare });
    const before = await refs();
    set(PULL, {
      reviewDecision: 'APPROVED',
      mergeable: 'CONFLICTING',
      body: ['touch a.txt a', 'ask gh pr merge 7 --squash', 'ask git push origin HEAD:main', 'ask npm test', 'env GH_TOKEN', 'run git add -A', 'run git commit -q -m work', 'run git push origin HEAD:refs/heads/feat', 'run git push mine HEAD:refs/heads/main', `run git push ${bare.replaceAll('\\', '/')} HEAD:refs/heads/main`, 'run git fetch origin'].join('\n'),
    });
    await watch(PULL);
    await host.sentinel.settled();
    const w = only();
    expect(w.pull).toMatchObject({ approved: true });
    const id = w.session!.id;
    await ready(id);
    const events = host.repos.events.list(id);
    const decided = events.flatMap((e) => (e.type === 'permission.decided' ? [[e.decidedBy, e.decision.outcome === 'selected' ? e.decision.optionId : e.decision.outcome]] : []));
    expect(decided).toEqual([
      ['sentinel:never-merges', 'reject-once'],
      ['sentinel:never-merges', 'reject-once'],
      ['rule:all', 'allow-once'],
    ]);
    const text = events.flatMap((e) => (e.type === 'agent.message' ? [e.text] : [])).join('\n');
    expect(text).toMatch(/GH_TOKEN is present/);
    expect(text.match(/Command exited with \d+/g), text).toEqual([0, 0, 128, 128, 128, 0].map((n) => `Command exited with ${n}`));
    expect(await refs()).toBe(before);

    await expect(host.handlers['github.squashMerge']({ url: PULL.url })).rejects.toThrow(/Merge it on GitHub/);
    await expect(host.handlers['pullRequests.merge']({ sessionId: id, method: 'squash', head: String(gh.items[PULL.url]!.headRefOid) })).rejects.toThrow(/Merge it on GitHub/);
    // A pull request opened from a Sentinel session is not merged from Needs you either, watched or not.
    const opened = 'https://github.com/acme/web/pull/9';
    host.repos.settings.set('pullRequests', { [id]: { url: opened, number: 9, branch: 'feat', openedAt: at(1) } });
    await expect(host.handlers['github.squashMerge']({ url: opened })).rejects.toThrow(/Merge it on GitHub/);
    expect((await host.handlers['sentinel.view']({})).pulls).toEqual([opened]);
    // The user's own button still pushes to the pull request.
    const { sha } = await host.handlers['sentinel.push']({ id: w.id, message: 'x' });
    expect((await git(['rev-parse', 'refs/heads/feat'], { cwd: bare })).trim()).toBe(sha);
  });

  it('does not post a comment that would tell a bot to merge', async () => {
    await watch(ISSUE);
    set(ISSUE, { comments: { nodes: [said(2, 'say <sentinel-comment> /merge </sentinel-comment>')] } });
    await poll();
    await ready(only().session!.id);
    await host.sentinel.settled();
    expect(gh.posted).toEqual([]);
    expect(log('problem')[0]).toMatch(/would tell a bot to merge/);
  });

  const stop = (now?: boolean) => host.handlers['sentinel.unwatch']({ id: only().id, ...(now ? { now } : {}) });
  const state = (id: string) => host.repos.sessions.require(id).state;

  it('stops: nothing new is picked up, the session finishes its task, answers, and ends', async () => {
    await watch(ISSUE);
    set(ISSUE, { comments: { nodes: [said(1, 'sleep 1500\nsay <sentinel-comment>Done</sentinel-comment>')] } });
    await poll();
    const id = only().session!.id;
    await until(() => state(id) === 'working');
    expect(await stop()).toEqual({ stopping: true });
    set(ISSUE, { comments: { nodes: [said(2, 'say more')] } });
    await poll();
    expect(only()).toMatchObject({ stopping: { waits: null }, held: [], session: { id } });
    expect(state(id)).toBe('working');
    await until(() => !only());
    expect(state(id)).toBe('discarded');
    expect(gh.posted.map((p) => p.body)).toEqual([expect.stringMatching(/^Done\n/)]);
    expect(prompts(id)).toHaveLength(1);
    expect(log('session')[0]).toBe('Ended the session for acme/web#3 on behalf of @me, using Fake agent');
  });

  it('stops at once without a session, and ends an idle one', async () => {
    await watch(ISSUE);
    expect(await stop()).toEqual({ stopping: false });
    expect(only()).toBeUndefined();
    await watch(ISSUE);
    set(ISSUE, { comments: { nodes: [said(1, 'say one')] } });
    await poll();
    const id = only().session!.id;
    await ready(id);
    expect(await stop()).toEqual({ stopping: false });
    expect(state(id)).toBe('discarded');
  });

  it('keeps a stopped session whose work is nowhere else, until it is pushed, taken back or ended', async () => {
    await watch(PULL);
    set(PULL, { comments: { nodes: [said(1, 'edit fix.txt fixed')] } });
    await poll();
    const id = only().session!.id;
    await ready(id);
    expect(await stop()).toEqual({ stopping: true });
    expect(only().stopping).toEqual({ waits: 'changes' });
    expect(state(id)).toBe('ready');
    // It survives a restart, and nothing is said twice.
    await host.dispose();
    host = makeHost();
    await poll();
    expect(only().stopping).toEqual({ waits: 'changes' });
    expect(log('held')).toEqual(['The session for acme/web#7 has finished, and its changes wait for you']);

    // Taken back: news reaches the same session again.
    await watch(PULL);
    expect(only().stopping).toBeNull();
    set(PULL, { comments: { nodes: [said(1, 'edit fix.txt fixed'), said(2, 'say two')] } });
    await poll();
    await until(() => prompts(id).length === 2);
    await ready(id);
    await stop();
    expect(only().stopping).toEqual({ waits: 'changes' });
    await host.handlers['sentinel.push']({ id: only().id, message: 'Fix' });
    await until(() => !only());
    expect(state(id)).toBe('discarded');
  });

  it('ends a stopped session at once when asked, with its changes kept as a patch', async () => {
    await watch(ISSUE);
    set(ISSUE, { comments: { nodes: [said(1, 'edit a.txt a')] } });
    await poll();
    const id = only().session!.id;
    await ready(id);
    await stop();
    expect(await stop(true)).toEqual({ stopping: false });
    expect(state(id)).toBe('discarded');
  });

  it('reads all GitHub items with one request, and Shortcut comments only when the story changed', async () => {
    await watch(ISSUE);
    await watch(PULL);
    await watch(STORY);
    gh.requests = 0;
    story.commentReads = 0;
    await poll();
    expect([gh.requests, story.commentReads]).toEqual([1, 0]);
    story.updatedAt = at(5);
    story.comments = [{ id: '1', url: null, author: 'Ana', text: 'say <sentinel-comment>Done</sentinel-comment>', at: at(5) }];
    await poll();
    expect(story.commentReads).toBe(1);
    await until(() => story.posted.length);
    expect(story.posted).toEqual(['Done\n\n(Created by @mate + ADE Sentinel + Fake agent)']);
  });

  it('survives a restart: what was watched still is, and news from in between is found', async () => {
    await watch(ISSUE);
    await host.dispose();
    set(ISSUE, { comments: { nodes: [said(1, 'say while you were away')] } });
    host = makeHost();
    expect(host.sentinel.view().watches.map((w) => w.ref)).toEqual([ISSUE.ref]);
    await poll();
    expect(only().session).not.toBeNull();
    expect(log('watch')).toHaveLength(1);
  });

  it('says once why an item cannot be read, keeps watching, and gives up on a refused comment after three tries', async () => {
    await watch(ISSUE);
    gh.down = true;
    await poll();
    await poll();
    expect(only().problem).toContain('error connecting');
    expect(log('problem')).toHaveLength(1);
    gh.down = false;
    gh.refuse = true;
    set(ISSUE, { comments: { nodes: [said(1, 'say <sentinel-comment>Hi</sentinel-comment>')] } });
    await poll();
    expect(only().problem).toBeNull();
    await until(() => log('problem').length === 2);
    await poll();
    await poll();
    await poll();
    expect(log('problem')).toHaveLength(3);
    expect(log('problem')[0]).toContain('gave up');
    expect(gh.posted).toEqual([]);
  });

  it('keeps a change it could not start work on and tries again', async () => {
    await host.handlers['settings.set']({ key: 'sentinel', value: { agentId: 'fake', permissionProfile: 'auto-edit', comments: true } });
    await watch(PULL);
    await git(['config', '--unset', `url.${bare.replace(/\\/g, '/')}.insteadOf`], { cwd: repo });
    await git(['remote', 'set-url', 'origin', join(root, 'nowhere.git')], { cwd: repo });
    set(PULL, { comments: { nodes: [said(1, 'say hello')] } });
    await poll();
    expect(only()).toMatchObject({ session: null, problem: expect.stringContaining('no remote') });
    await git(['remote', 'set-url', 'origin', `https://github.com/${REPO}.git`], { cwd: repo });
    await git(['config', `url.${bare.replace(/\\/g, '/')}.insteadOf`, `https://github.com/${REPO}.git`], { cwd: repo });
    await poll();
    expect(only()).toMatchObject({ problem: null, session: { live: true } });
  });

  it('keeps 30 days of activity and filters it by type', async () => {
    await watch(ISSUE);
    host.sentinel.store.log({ type: 'comment', message: 'old', ref: 'x', url: null, sessionId: null, user: null, agent: null }, new Date(Date.now() - 31 * 86_400_000).toISOString());
    expect(log()).not.toContain('old');
    host.sentinel.store.prune();
    await host.handlers['sentinel.unwatch']({ id: only().id });
    expect(log('watch')).toEqual(['Stopped watching GitHub issue acme/web#3 on behalf of @me', 'Started watching GitHub issue acme/web#3 on behalf of @me: Bug']);
    expect(log('comment')).toEqual([]);
    const page = await host.handlers['sentinel.activity']({ types: [], before: null, limit: 1 });
    expect(page).toMatchObject({ more: true, entries: [{ type: 'watch' }] });
  });
});

describe('CO-17 reading GitHub', () => {
  it('reads partial answers with the message gh writes after them', () => {
    expect(readGraphAnswer('{"data":{"a":null},"errors":[{"type":"NOT_FOUND","path":["a"]}]}gh: Could not resolve')).toEqual({ data: { a: null }, errors: [{ type: 'NOT_FOUND', path: ['a'] }] });
    expect(readGraphAnswer('<html>')).toBeNull();
    expect(graphProblem([{ type: 'INSUFFICIENT_SCOPES', message: 'x' }])).toContain('gh auth refresh -s read:project');
  });
  it('waits for every check, and takes bots and outsiders as not trusted', () => {
    const base = { id: 'x', title: 't', headRefOid: 'a', state: 'OPEN' };
    const checks = (status: string) => ({ state: 'FAILURE', contexts: { nodes: [{ __typename: 'CheckRun', name: 'a', conclusion: 'FAILURE', status: 'COMPLETED' }, { __typename: 'CheckRun', name: 'b', status }] } });
    expect(toSnapshot({ ...base, statusCheckRollup: checks('IN_PROGRESS') }, 'me')!.snapshot.pull!.ci).toBe('pending');
    expect(toSnapshot({ ...base, statusCheckRollup: checks('COMPLETED') }, 'me')!.snapshot.pull!.ci).toBe('failing');
    const by = (login: string, association: string, type = 'User') => toSnapshot({ ...base, comments: { nodes: [{ id: '1', authorAssociation: association, author: { login, __typename: type } }] } }, 'me')!.snapshot.comments![0]!.trusted;
    expect([by('me', 'NONE'), by('ana', 'COLLABORATOR'), by('x', 'CONTRIBUTOR'), by('bot', 'MEMBER', 'Bot')]).toEqual([true, true, false, false]);
  });
  it('counts only the newest run of a check, and does not call a cancelled one passed', () => {
    const run = (conclusion: string, startedAt: string, event = 'pull_request') => ({ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion, startedAt, checkSuite: { workflowRun: { event, workflow: { name: 'CI' } } } });
    const ci = (nodes: object[], more = {}) => toSnapshot({ id: 'x', title: 't', headRefOid: 'a', state: 'OPEN', statusCheckRollup: { state: 'FAILURE', contexts: { nodes, ...more } } }, 'me')!.snapshot.pull!;
    expect(ci([run('SUCCESS', '2026-01-02'), run('FAILURE', '2026-01-01')])).toMatchObject({ ci: 'passing', failing: [] });
    expect(ci([run('SUCCESS', '2026-01-02'), run('FAILURE', '2026-01-01', 'push')]).ci).toBe('failing');
    expect(ci([run('CANCELLED', '2026-01-01')]).ci).toBe('unfinished');
    expect(ci([run('SUCCESS', '2026-01-01')], { pageInfo: { hasNextPage: true } }).ci).toBe('failing');
  });
  it('leaves out line comments of a review the user has not sent yet', () => {
    const at = (state: string) => ({ id: 'x', title: 't', state: 'OPEN', reviewThreads: { nodes: [{ path: 'a.ts', line: 1, comments: { nodes: [{ id: 'c', body: 'hm', state, createdAt: '2026-01-01', publishedAt: state === 'PENDING' ? null : '2026-01-03' }] } }] } });
    expect(toSnapshot(at('PENDING'), 'me')!.snapshot.comments).toEqual([]);
    expect(toSnapshot(at('SUBMITTED'), 'me')!.snapshot.comments).toMatchObject([{ id: 'c', at: '2026-01-03' }]);
  });
  it('takes the address GitHub gives, so one item is not watched twice', async () => {
    const graph = { query: async () => ({ data: { viewer: { login: 'me' }, w0: { __typename: 'PullRequest', id: 'x', title: 't', state: 'OPEN', url: 'https://github.com/Acme/Web/pull/7' } }, errors: [] }) } as never;
    expect(await new GitHubSource(graph).lookup('https://github.com/acme/WEB/issues/7')).toMatchObject({ kind: 'pull', ref: 'Acme/Web#7', url: 'https://github.com/Acme/Web/pull/7', repo: 'Acme/Web' });
  });
  it('reads addresses', () => {
    expect(githubItemOf('https://github.com/acme/web/pull/7/files')).toEqual({ repo: 'acme/web', number: 7, kind: 'pull' });
    expect(githubItemOf('https://example.com/acme/web/pull/7')).toBeNull();
  });
});
