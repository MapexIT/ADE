import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { runFile, type Runner } from '../src/host/connectors.ts';
import { MIGRATIONS, migrate, openDatabase } from '../src/host/db.ts';
import { bucketOf, classifyGhFailure, commentSources, rollupChecks, type GhPr, type GhRollup } from '../src/host/pull-request-board.ts';
import { removeTemp } from './cleanup.ts';

const URL = 'https://github.com/example/demo/pull/7';

let root: string;
let repo: string;
let bare: string;
let host: Host;
let calls: string[][];
/** What the fake `gh` answers: the pull request, its review comments and the base branch's latest runs. */
let gh: {
  pr: GhPr;
  listCode: number;
  listStderr: string;
  graphql: unknown;
  baseRuns: Record<string, string>;
};

const fakeGh: Runner = async (file, args, env, cwd) => {
  if (file === 'git') return runFile(file, args, env, cwd);
  calls.push(args);
  const ok = (value: unknown) => ({ code: 0, stdout: typeof value === 'string' ? value : JSON.stringify(value), stderr: '' });
  if (args[0] === 'pr' && args[1] === 'create') return ok(`${URL}\n`);
  if (args[0] === 'pr' && args[1] === 'list') return gh.listCode ? { code: gh.listCode, stdout: '', stderr: gh.listStderr } : ok([gh.pr]);
  if (args[0] === 'pr' && args[1] === 'view') return ok(gh.pr);
  if (args[0] === 'api' && args[1] === 'graphql') return ok(gh.graphql);
  if (args[0] === 'run' && args[1] === 'list') {
    const workflow = args[args.indexOf('--workflow') + 1]!;
    return ok(gh.baseRuns[workflow] ? [{ conclusion: gh.baseRuns[workflow], headSha: 'b'.repeat(40), url: 'https://github.com/example/demo/actions/runs/5' }] : []);
  }
  if (args[0] === 'run' && args[1] === 'view') return ok(`log of job ${args[3]}\nError: expected 2 but got 3`);
  if (args[0] === 'pr' && (args[1] === 'ready' || args[1] === 'merge')) return ok('');
  if (args[0] === 'repo' && args[1] === 'view') return ok({ squashMergeAllowed: true, mergeCommitAllowed: false, rebaseMergeAllowed: true });
  return ok('{}');
};

const run = (name: string, conclusion: string | null, workflow = 'CI'): GhRollup => ({
  __typename: 'CheckRun',
  name,
  workflowName: workflow,
  status: conclusion ? 'COMPLETED' : 'IN_PROGRESS',
  conclusion: conclusion ?? '',
  detailsUrl: `https://github.com/example/demo/actions/runs/1/job/${name.length}`,
});

const thread = (comments: { id: string; body: string; author?: string; mine?: boolean }[], extra: { isResolved?: boolean; isOutdated?: boolean } = {}) => ({
  isResolved: false,
  isOutdated: false,
  path: 'feature.txt',
  line: 1,
  ...extra,
  comments: { nodes: comments.map((c) => ({ id: c.id, body: c.body, path: 'feature.txt', line: 1, viewerDidAuthor: !!c.mine, author: { login: c.author ?? 'ana' } })) },
});
const graphql = (conversation: { id: string; body: string; mine?: boolean }[], threads: ReturnType<typeof thread>[] = []) => ({
  data: {
    repository: {
      pullRequest: {
        reviews: { nodes: [] },
        comments: { nodes: conversation.map((c) => ({ id: c.id, body: c.body, viewerDidAuthor: !!c.mine, author: { __typename: 'User', login: c.mine ? 'me' : 'bo' } })) },
        reviewThreads: { nodes: threads },
      },
    },
  },
});

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-prb-'));
  repo = join(root, 'repo');
  bare = join(root, 'remote.git');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo });
  await git(['init', '-q', '--bare', bare], { cwd: root });
  await git(['remote', 'add', 'origin', bare], { cwd: repo });
  calls = [];
  gh = {
    pr: {},
    listCode: 0,
    listStderr: '',
    graphql: graphql([]),
    baseRuns: {},
  };
  host = createHost({
    userData: join(root, 'userData'),
    node: { command: process.execPath, args: [] },
    nodeEnv: {},
    fakeAgentEntry: FAKE_AGENT_ENTRY,
    github: { gh: 'gh', run: fakeGh },
  });
});

afterEach(async () => {
  await host.dispose();
  removeTemp(root);
});

function waitFor<T>(check: () => T | undefined | null | false, timeoutMs = 20_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const v = check();
      if (v) return resolve(v);
      if (Date.now() - started > timeoutMs) return reject(new Error('timed out waiting'));
      setTimeout(tick, 20);
    };
    tick();
  });
}

const text = (t: string) => [{ type: 'text' as const, text: t }];
const ready = (id: string, turns = 1) =>
  waitFor(() => host.repos.sessions.require(id).state === 'ready' && host.repos.turns.list(id).filter((t) => t.endedAt).length >= turns);
const prompts = (id: string) => host.repos.events.list(id).flatMap((e) => (e.type === 'user.message' ? [e.content.map((b) => ('text' in b ? b.text : '')).join('')] : []));

/** A session that changed feature.txt, with a pull request opened from it; `gh` reports that head. */
async function withPullRequest(prompt = 'edit feature.txt first') {
  const ws = await host.handlers['workspace.open']({ path: repo });
  const session = await host.sessions.create({ workspaceId: ws.id, agentId: 'fake', prompt: text(prompt), permissionProfile: 'ask' });
  await ready(session.id);
  await host.handlers['sessions.pullRequest']({ sessionId: session.id, files: ['feature.txt'], title: 'Add it', body: 'Why.', draft: false });
  const s = host.repos.sessions.require(session.id);
  const head = (await git(['rev-parse', 'HEAD'], { cwd: s.worktreePath! })).trim();
  gh.pr = {
    number: 7,
    url: URL,
    title: 'Add it',
    state: 'OPEN',
    isDraft: false,
    headRefName: s.branch!,
    headRefOid: head,
    baseRefName: 'main',
    mergeable: 'MERGEABLE',
    reviewDecision: '',
    statusCheckRollup: [run('build', 'SUCCESS')],
    latestReviews: [],
    createdAt: new Date().toISOString(),
  };
  return { ws, session: s, head };
}

/** Pushes a commit to the pull request's branch from another clone, as a bot or a colleague would. */
async function pushFromElsewhere(branch: string, file: string, content: string): Promise<string> {
  const clone = join(root, `clone-${Date.now()}`);
  await git(['clone', '-q', '-b', branch, bare, clone], { cwd: root });
  await git(['config', 'user.name', 'renovate[bot]'], { cwd: clone });
  await git(['config', 'user.email', 'bot@example.invalid'], { cwd: clone });
  writeFileSync(join(clone, file), content);
  await git(['add', '-A'], { cwd: clone });
  await git(['commit', '-q', '-m', `Update ${file}`], { cwd: clone });
  await git(['push', '-q', 'origin', branch], { cwd: clone });
  return (await git(['rev-parse', 'HEAD'], { cwd: clone })).trim();
}

describe('RV-19 parsing', () => {
  it('sorts check runs and statuses into buckets, one per workflow and name', () => {
    expect(bucketOf({ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'FAILURE' })).toBe('fail');
    expect(bucketOf({ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SKIPPED' })).toBe('skipping');
    expect(bucketOf({ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'CANCELLED' })).toBe('cancel');
    expect(bucketOf({ __typename: 'CheckRun', status: 'IN_PROGRESS' })).toBe('pending');
    expect(bucketOf({ __typename: 'StatusContext', context: 'ci/circle', state: 'ERROR' })).toBe('fail');
    expect(bucketOf({ __typename: 'StatusContext', context: 'ci/circle', state: 'SUCCESS' })).toBe('pass');
    const checks = rollupChecks([run('test', 'FAILURE'), run('test', 'SUCCESS'), run('test', 'FAILURE', 'Nightly'), { __typename: 'StatusContext', context: 'deploy', state: 'PENDING', targetUrl: 'https://x' }]);
    expect(checks).toEqual([
      expect.objectContaining({ name: 'test', workflow: 'CI', bucket: 'pass' }),
      expect.objectContaining({ name: 'test', workflow: 'Nightly', bucket: 'fail' }),
      { name: 'deploy', workflow: '', bucket: 'pending', link: 'https://x' },
    ]);
  });

  it("reads gh's failures as the page's problems", () => {
    expect(classifyGhFailure(4, 'To get started with GitHub CLI, please run:  gh auth login')).toBe('signed_out');
    expect(classifyGhFailure(1, 'HTTP 401: Bad credentials (https://api.github.com/graphql)')).toBe('signed_out');
    expect(classifyGhFailure(1, 'none of the git remotes configured for this repository point to a known GitHub host')).toBe('not_github');
    expect(classifyGhFailure(1, 'Post "https://api.github.com/graphql": dial tcp: connectex: No connection could be made')).toBe('offline');
  });

  it('reads review comments with their thread state', () => {
    const sources = commentSources(graphql([{ id: 'C1', body: 'Nice.' }], [thread([{ id: 'L1', body: 'Typo.' }], { isResolved: true })]) as never);
    expect(sources.map((s) => [s.githubId, s.kind, s.resolved, s.path])).toEqual([
      ['C1', 'conversation', false, null],
      ['L1', 'line', true, 'feature.txt'],
    ]);
  });
});

describe('RV-19 pull request board', () => {
  it('records the pushed commit on open and lists the row with its next step', async () => {
    const { ws, session, head } = await withPullRequest();
    expect(host.pullRequestBoard.tracking.get(session.id)?.pushedHead).toBe(head);
    gh.pr.statusCheckRollup = [run('build', 'SUCCESS'), run('test', null)];
    const board = await host.handlers['pullRequests.board']({ workspaceId: ws.id, refresh: true });
    expect(board.problem).toBeNull();
    expect(board.checkedAt).toBeTruthy();
    expect(board.rows).toHaveLength(1);
    expect(board.rows[0]).toMatchObject({ number: 7, branch: session.branch, base: 'main', state: 'open', ahead: 0, unpushedFiles: 0, remoteHead: head, note: null });
    expect(board.rows[0]!.next).toMatchObject({ kind: 'checks-running', text: 'Checks are running (1 of 2 left)' });
    expect(calls.find((c) => c[1] === 'list')).toEqual(expect.arrayContaining(['--state', 'all', '--author', '@me', '--limit', '100']));
  }, 60_000);

  it('sees a commit pushed from elsewhere and brings it in after a checkpoint', async () => {
    const { ws, session, head } = await withPullRequest();
    const theirs = await pushFromElsewhere(session.branch!, 'bot.txt', 'from the bot\n');
    gh.pr.headRefOid = theirs;
    const board = await host.handlers['pullRequests.board']({ workspaceId: ws.id, refresh: true });
    expect(board.rows[0]).toMatchObject({ ahead: 1, diverged: false });
    expect(board.rows[0]!.next.text).toBe('1 commit on GitHub that you have not seen in ADE');

    const incoming = await host.handlers['pullRequests.remoteCommits']({ sessionId: session.id });
    expect(incoming).toMatchObject({ head: theirs, files: ['bot.txt'], blocked: [], diverged: false });
    expect(incoming.commits).toEqual([expect.objectContaining({ sha: theirs, author: 'renovate[bot]', bot: true, subject: 'Update bot.txt' })]);

    const res = await host.handlers['pullRequests.bringIn']({ sessionId: session.id });
    expect(res).toMatchObject({ ok: true, head: theirs });
    expect((await git(['rev-parse', 'HEAD'], { cwd: session.worktreePath! })).trim()).toBe(theirs);
    expect((await git(['rev-parse', `refs/ade/pull-requests/${session.id}/before-bring-in`], { cwd: session.worktreePath! })).trim()).toBe(res.checkpoint);
    expect(host.repos.audit.forSession(session.id, 'session.pull_request.brought_in')[0]!.detail).toMatchObject({ from: head, to: theirs });
    expect(host.pullRequestBoard.tracking.get(session.id)?.pushedHead).toBe(theirs);
    const after = await host.handlers['pullRequests.board']({ workspaceId: ws.id, refresh: true });
    expect(after.rows[0]).toMatchObject({ ahead: 0, unpushedFiles: 0 });
  }, 60_000);

  it('changes nothing when uncommitted changes overlap the incoming files, and lists them', async () => {
    const { session, head } = await withPullRequest();
    const theirs = await pushFromElsewhere(session.branch!, 'feature.txt', 'their version\n');
    gh.pr.headRefOid = theirs;
    // An unrelated uncommitted file does not block a fast-forward; one the commits touch does.
    writeFileSync(join(session.worktreePath!, 'mine.txt'), 'mine\n');
    writeFileSync(join(session.worktreePath!, 'feature.txt'), 'my edit\n');
    const res = await host.handlers['pullRequests.bringIn']({ sessionId: session.id });
    expect(res).toEqual({ ok: false, blocked: ['feature.txt'], checkpoint: null, head: null });
    expect((await git(['rev-parse', 'HEAD'], { cwd: session.worktreePath! })).trim()).toBe(head);

    // Without the overlap, the fast-forward keeps the unrelated uncommitted file (Windows and Linux alike).
    await git(['checkout', '--', 'feature.txt'], { cwd: session.worktreePath! });
    const ok = await host.handlers['pullRequests.bringIn']({ sessionId: session.id });
    expect(ok.ok).toBe(true);
    expect((await git(['status', '--porcelain'], { cwd: session.worktreePath! })).trim()).toBe('?? mine.txt');
  }, 60_000);

  it('sends only the comments that are new, and remembers what was sent', async () => {
    const { ws, session } = await withPullRequest();
    gh.graphql = graphql([{ id: 'C1', body: 'Please add tests.' }, { id: 'C2', body: 'My own note.', mine: true }], [thread([{ id: 'L1', body: 'Resolved already.' }], { isResolved: true })]);
    const first = await host.handlers['pullRequests.commentsPreview']({ sessionId: session.id });
    expect(first.comments.map((c) => [c.body, c.ticked])).toEqual([
      ['Please add tests.', true],
      ['My own note.', false],
    ]);
    const sent = await host.handlers['pullRequests.sendComments']({ sessionId: session.id, ids: [first.comments[0]!.id], prompt: first.prompt });
    expect(sent).toEqual({ count: 1, turn: 2 });
    await ready(session.id, 2);
    expect(prompts(session.id).at(-1)).toContain('> Please add tests.');

    gh.graphql = graphql([{ id: 'C1', body: 'Please add tests.' }, { id: 'C2', body: 'My own note.', mine: true }, { id: 'C3', body: 'And a changelog entry.' }]);
    const board = await host.handlers['pullRequests.board']({ workspaceId: ws.id, refresh: true });
    expect(board.rows[0]!.newComments).toBe(1);
    expect(board.rows[0]!.next.text).toBe('1 new review comment');
    const second = await host.handlers['pullRequests.commentsPreview']({ sessionId: session.id });
    expect(second.comments.filter((c) => c.ticked).map((c) => c.body)).toEqual(['And a changelog entry.']);
    expect(second.prompt).not.toContain('Please add tests.');
    // An edited comment counts as new.
    gh.graphql = graphql([{ id: 'C1', body: 'Please add tests for the parser.' }]);
    expect((await host.handlers['pullRequests.commentsPreview']({ sessionId: session.id })).comments.map((c) => c.body)).toEqual(['Please add tests for the parser.']);
    expect(host.repos.audit.forSession(session.id, 'session.pull_request.sent_comments')).toHaveLength(1);
  }, 60_000);

  it('compares failing checks with the base, leaves those unticked and refuses an older head', async () => {
    const { ws, session, head } = await withPullRequest();
    gh.pr.statusCheckRollup = [run('test', 'FAILURE'), run('lint', 'FAILURE', 'Lint'), { __typename: 'StatusContext', context: 'ci/other', state: 'FAILURE' }];
    gh.baseRuns = { Lint: 'failure', CI: 'success' };
    const board = await host.handlers['pullRequests.board']({ workspaceId: ws.id, refresh: true });
    expect(board.rows[0]!.checks.map((c) => [c.name, c.onBase])).toEqual([
      ['test', 'passes'],
      ['lint', 'fails'],
      ['ci/other', 'not-compared'],
    ]);
    expect(board.rows[0]!.next.text).toBe('3 checks fail');
    const preview = await host.handlers['pullRequests.checksPreview']({ sessionId: session.id });
    expect(preview.head).toBe(head);
    expect(preview.checks.map((c) => [c.name, c.ticked])).toEqual([
      ['test', true],
      ['lint', false],
      ['ci/other', true],
    ]);
    expect(preview.checks[0]!.log).toContain('expected 2 but got 3');
    expect(preview.prompt).toContain('Check "test" (workflow CI) failed');
    expect(preview.prompt).not.toContain('"lint"');

    await expect(host.handlers['pullRequests.sendChecks']({ sessionId: session.id, head: 'a'.repeat(40), names: [preview.checks[0]!.key], prompt: preview.prompt })).rejects.toMatchObject({ code: 'stale' });
    const sent = await host.handlers['pullRequests.sendChecks']({ sessionId: session.id, head, names: [preview.checks[0]!.key], prompt: preview.prompt });
    expect(sent).toEqual({ count: 1, turn: 2 });
    await ready(session.id, 2);
    const again = await host.handlers['pullRequests.board']({ workspaceId: ws.id, refresh: false });
    expect(again.rows[0]!.checks[0]!.sentInTurn).toBe(2);
    expect(again.rows[0]!.next.text).toBe('2 checks fail');
  }, 60_000);

  it('keeps the last snapshot when gh is signed out', async () => {
    const { ws } = await withPullRequest();
    const before = await host.handlers['pullRequests.board']({ workspaceId: ws.id, refresh: true });
    gh.listCode = 4;
    gh.listStderr = 'To get started with GitHub CLI, please run:  gh auth login';
    const after = await host.handlers['pullRequests.board']({ workspaceId: ws.id, refresh: true });
    expect(after.problem).toBe('signed_out');
    expect(after.problemText).toContain('not signed in');
    expect(after.rows).toEqual(before.rows);
    expect(after.checkedAt).toBe(before.checkedAt);
  }, 60_000);

  it('marks ready and merges only when asked, and lands the session when GitHub merged it', async () => {
    const { ws, session, head } = await withPullRequest();
    gh.pr.isDraft = true;
    expect((await host.handlers['pullRequests.board']({ workspaceId: ws.id, refresh: true })).rows[0]!.next.text).toBe('Draft');
    await host.handlers['pullRequests.markReady']({ sessionId: session.id });
    expect(calls.find((c) => c[1] === 'ready')).toEqual(['pr', 'ready', URL]);
    expect(calls.some((c) => c[1] === 'merge')).toBe(false);

    writeFileSync(join(session.worktreePath!, 'later.txt'), 'not pushed\n');
    const preview = await host.handlers['pullRequests.mergePreview']({ sessionId: session.id });
    expect(preview.methods).toEqual(['squash', 'rebase']);
    expect(preview.warnings).toContain('Changes not pushed: 1 file in the worktree is not on GitHub.');

    gh.pr.state = 'MERGED';
    gh.pr.mergedAt = new Date().toISOString();
    await host.handlers['pullRequests.merge']({ sessionId: session.id, method: 'squash', head });
    expect(calls.find((c) => c[1] === 'merge')).toEqual(['pr', 'merge', URL, '--squash', '--match-head-commit', head]);
    expect(host.repos.audit.forSession(session.id, 'session.pull_request.merged')).toHaveLength(1);
    // The file that was never pushed is not in what was merged, so the session stays open for it.
    expect(host.repos.sessions.require(session.id).state).toBe('ready');
    rmSync(join(session.worktreePath!, 'later.txt'));
    const board = await host.handlers['pullRequests.board']({ workspaceId: ws.id, refresh: true });
    expect(host.repos.sessions.require(session.id).state).toBe('landed');
    expect(board.rows[0]!.next.text).toBe('Merged');
  }, 60_000);

  it('removes the tracking row with the session', async () => {
    const { ws, session } = await withPullRequest();
    await host.handlers['pullRequests.board']({ workspaceId: ws.id, refresh: true });
    expect(host.pullRequestBoard.tracking.get(session.id)).not.toBeNull();
    await host.handlers['sessions.discard']({ sessionId: session.id });
    expect((await host.handlers['pullRequests.board']({ workspaceId: ws.id, refresh: false })).rows[0]!.next.text).toBe('Session discarded · pull request still open');
    host.repos.sessions.deleteEnded(ws.id, [session.id]);
    expect(host.pullRequestBoard.tracking.get(session.id)).toBeNull();
  }, 60_000);
});

describe('RV-19 migration', () => {
  it('applies to a version 12 database', () => {
    const db = openDatabase(':memory:');
    db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    db.transaction(() => {
      for (let i = 0; i < 12; i++) db.exec(MIGRATIONS[i]!);
      for (let v = 1; v <= 12; v++) db.run('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', v, 'then');
    });
    expect(MIGRATIONS[12]).toContain('pull_request_tracking');
    expect(migrate(db)).toBe(MIGRATIONS.length);
    expect(db.get<{ name: string }>("SELECT name FROM sqlite_master WHERE name = 'pull_request_tracking'")?.name).toBe('pull_request_tracking');
  });
});
