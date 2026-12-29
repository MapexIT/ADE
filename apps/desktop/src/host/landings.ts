import { randomUUID } from 'node:crypto';
import { readdir, rm, stat } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import {
  LANDINGS_LIMITS,
  LandingsSettings,
  landingsSettingsKey,
  RpcError,
  type Landing,
  type LandingFile,
  type LandingPatch,
  type LandingsView,
  type RunConfig,
  type Session,
  type TakeBackPreview,
  type TakeBackResult,
  type TakeBackVerdict,
  type TryOutcome,
  type TryRun,
  type TrySide,
} from '@ade/contracts';
import { blobContent, blobsAt, copyFiles, deleteRefs, diffPatch, forgetWorktrees, git, looksBinary, mergeInto, operationInProgress, restorePaths, snapshot, statusPaths, workingBlobs, writeBlob, type BlobId } from '@ade/git';
import { attributeCheckout, baselineProblems, culpritVerdict, fileState, foldLandings, landingSentence, tryRunVerdict, tryVerdict, UNCOMMITTED_STATES, type LandingRecord } from '@ade/session-core';
import { removeWorktree } from './baseline.ts';
import type { EventBus } from './bus.ts';
import type { ChecksService } from './checks.ts';
import { landingRef, landingRefPrefix } from './landing-record.ts';
import { PULL_REQUESTS_KEY } from './pull-requests.ts';
import type { Repositories } from './repositories.ts';
import { runArgv, type ResolveCommand } from './run-command.ts';
import type { SandboxProvider } from './session-service.ts';
import { readWorkspaceConfig, toArgv } from './workspace-config.ts';

const CHECK_TIMEOUT_MS = 15 * 60_000;
const DAY_MS = 86_400_000;
/** Audit rows read to fold the ledger; far more than 200 landings and their actions. */
const AUDIT_WINDOW = 5000;
/** Commits searched for the one that holds a committed file. */
const LOG_LIMIT = 300;

export interface LandingsDeps {
  repos: Repositories;
  bus: EventBus;
  checks: ChecksService;
  resolveCommand: ResolveCommand;
  sandbox: () => SandboxProvider | null;
  /** Temporary detached worktrees for Try without live here (`<userData>/landings-tmp`). */
  tmpRoot: string;
  checkTimeoutMs?: number;
  now?: () => number;
  /** RV-26: throws while the checkout shows a trial (Take back and Land again write there). */
  trialGuard?: (workspaceId: string) => void;
}

class Cancelled extends Error {
  constructor() {
    super('cancelled');
  }
}

interface Job {
  run: TryRun;
  ac: AbortController;
  done: Promise<void>;
}

type Direction = 'back' | 'again';

/**
 * RV-22 Landings. Folds the audit log into landings, reads what became of each landed file from blob identities (at
 * most four `git` calls per view), takes one landing back or lands it again after a confirmation, and runs checks
 * without some landings in a temporary detached worktree outside the repository. Nothing is committed, staged on
 * purpose, pushed or reset, and no agent or model is called.
 */
export class LandingsService {
  private readonly jobs = new Map<string, Job>();
  private readonly runs = new Map<string, TryRun>();
  private disposed = false;

  constructor(private readonly deps: LandingsDeps) {}

  /** CN-14: a warm spare worktree for a temporary worktree, when one is ready; set by the composition root. */
  borrowWarm: (workspaceId: string, commit: string, path: string) => Promise<{ reused: boolean } | null> = async () => null;

  private now() {
    return this.deps.now?.() ?? Date.now();
  }

  private root(workspaceId: string): string {
    const ws = this.deps.repos.workspaces.get(workspaceId);
    if (!ws) throw new RpcError('not_found', 'Unknown workspace');
    return ws.rootPath;
  }

  // ------------------------------------------------------------------ settings

  settings(workspaceId: string): LandingsSettings {
    const parsed = LandingsSettings.safeParse(this.deps.repos.settings.raw(landingsSettingsKey(workspaceId)) ?? {});
    return parsed.success ? parsed.data : { retentionDays: 30 };
  }

  saveSettings(workspaceId: string, settings: LandingsSettings): LandingsSettings {
    this.root(workspaceId);
    this.deps.repos.settings.set(landingsSettingsKey(workspaceId), settings);
    return settings;
  }

  emit(workspaceId: string, run?: TryRun) {
    if (!this.disposed) this.deps.bus.emit('landings.changed', run ? { workspaceId, runId: run.id, run } : { workspaceId });
  }

  // ------------------------------------------------------------------ reading

  private records(workspaceId: string): LandingRecord[] {
    return foldLandings(this.deps.repos.audit.byActionPrefix(workspaceId, ['session.land.', 'landing.'], AUDIT_WINDOW)).slice(0, LANDINGS_LIMITS.landings);
  }

  private record(workspaceId: string, landingId: string): LandingRecord {
    const r = foldLandings(this.deps.repos.audit.byActionPrefix(workspaceId, ['session.land.', 'landing.'], AUDIT_WINDOW)).find((l) => l.id === landingId);
    if (!r) throw new RpcError('not_found', 'That landing is not in this repository.');
    return r;
  }

  private checkConfigs(workspaceId: string): RunConfig[] {
    const { configIds } = this.deps.checks.settings(workspaceId);
    return this.deps.repos.runs.configs(workspaceId).filter((c) => configIds.includes(c.id));
  }

  private appendAudit(workspaceId: string, sessionId: string | null, action: string, detail: Record<string, unknown>) {
    this.deps.repos.audit.append({ workspaceId, sessionId, actor: action === 'landing.taken-back' || action === 'landing.landed-again' ? 'user' : 'ade', action, detail });
  }

  /**
   * The page: every landing, newest first, with each file's state now. Git is asked at most four times: status (with
   * HEAD and the branch), the HEAD blobs of the landed files, the working blobs of those that changed, and, only when
   * a file was newly seen committed, the log to find its commit.
   */
  async view(workspaceId: string): Promise<LandingsView> {
    const root = this.root(workspaceId);
    const settings = this.settings(workspaceId);
    const records = this.records(workspaceId);
    const status = await statusPaths(root);
    const changed = new Map(status.entries.map((e) => [e.path, e.exists]));
    const tracked = records.filter((r) => r.kind === 'apply' && r.blobs);
    const paths = [...new Set(tracked.flatMap((r) => r.files))];
    const head = status.head && paths.length ? await blobsAt(root, status.head, paths) : new Map<string, BlobId>();
    const hashed = await workingBlobs(root, paths.filter((p) => changed.get(p) === true));
    const working = (p: string): BlobId => (changed.has(p) ? (changed.get(p) ? (hashed.get(p) ?? null) : null) : (head.get(p) ?? null));

    // Per path, the apply landings listing it, oldest first, to name "a later landing".
    const listing = new Map<string, LandingRecord[]>();
    for (const r of [...tracked].reverse()) for (const f of r.files) listing.set(f, [...(listing.get(f) ?? []), r]);

    const states = new Map<string, LandingFile[]>();
    const needCommit: { record: LandingRecord; path: string; after: BlobId }[] = [];
    for (const r of tracked) {
      const files: LandingFile[] = r.files.map((path) => {
        const [before, after] = r.blobs![path] ?? [null, null];
        let state = fileState({ before, after, working: working(path), head: head.get(path) ?? null });
        let commit: string | null = null;
        if (state === 'committed') {
          commit = r.committed[path] ?? null;
          if (!(path in r.committed)) needCommit.push({ record: r, path, after });
        } else if (path in r.committed && !changed.has(path)) {
          // Seen committed before and clean now: later commits moved the file on.
          state = 'committed';
          commit = r.committed[path] ?? null;
        }
        const later = state === 'changed-since' ? (listing.get(path) ?? []).filter((o) => o.ts > r.ts).pop() ?? null : null;
        const [added, removed] = r.stats[path] ?? [0, 0];
        return { path, added, removed, state, laterLandingId: later?.id ?? null, commit, alsoIn: [] };
      });
      states.set(r.id, files);
    }

    // Newly committed files: find the commit that holds each one (one `git log`), and remember it.
    const subjects = new Map<string, string>();
    if (needCommit.length && status.head) {
      const oldest = needCommit.map((n) => n.record.checkoutHead).filter((h): h is string => !!h).pop();
      const found = await this.commitsFor(root, oldest ?? null, needCommit, subjects).catch(() => new Map<string, string>());
      const byRecord = new Map<string, Record<string, string | null>>();
      for (const n of needCommit) {
        const commit = found.get(`${n.record.id}\0${n.path}`) ?? null;
        const file = states.get(n.record.id)?.find((f) => f.path === n.path);
        if (file) file.commit = commit;
        byRecord.set(n.record.id, { ...(byRecord.get(n.record.id) ?? {}), [n.path]: commit });
      }
      this.deps.repos.db.transaction(() => {
        for (const [landingId, files] of byRecord) {
          const r = tracked.find((x) => x.id === landingId)!;
          this.appendAudit(workspaceId, r.sessionId, 'landing.committed', { landingId, files });
        }
      });
    }
    const knownSubjects = new Set(subjects.keys());
    const commitIds = [...new Set([...states.values()].flatMap((fs) => fs.map((f) => f.commit)).filter((c): c is string => !!c && !knownSubjects.has(c)))];
    if (commitIds.length) await this.subjects(root, commitIds, subjects).catch(() => undefined);

    // Attribution of the working tree, over the uncommitted landings.
    const sentences = new Map(tracked.map((r) => [r.id, landingSentence('apply', states.get(r.id)!)]));
    const uncommitted = tracked.filter((r) => UNCOMMITTED_STATES.includes(sentences.get(r.id)!.state));
    const { summary, alsoIn } = attributeCheckout(
      [...changed.keys()],
      uncommitted.map((r) => ({ id: r.id, files: states.get(r.id)! })),
    );
    for (const r of uncommitted) for (const f of states.get(r.id)!) f.alsoIn = alsoIn.get(r.id)?.get(f.path) ?? [];

    this.retain(workspaceId, root, tracked, sentences, settings);

    const prRecords = this.deps.repos.settings.get<Record<string, { number?: number }>>(PULL_REQUESTS_KEY, {});
    const landings: Landing[] = records.map((r) => this.toLanding(r, states.get(r.id) ?? null, sentences.get(r.id) ?? null, subjects, prRecords, settings));
    const checks = this.checkConfigs(workspaceId).map((c) => ({ id: c.id, name: c.name }));
    return { branch: status.branch, summary, landings, checks, run: this.runs.get(workspaceId) ?? null, settings };
  }

  private toLanding(
    r: LandingRecord,
    files: LandingFile[] | null,
    sentence: { state: Landing['state']; sentence: string } | null,
    subjects: Map<string, string>,
    prRecords: Record<string, { number?: number }>,
    settings: LandingsSettings,
  ): Landing {
    const session = r.sessionId ? this.deps.repos.sessions.get(r.sessionId) : null;
    const prNumber = (r.sessionId && typeof prRecords[r.sessionId]?.number === 'number' ? prRecords[r.sessionId]!.number! : null) ?? (r.pullRequestUrl ? Number(/\/pull\/(\d+)/.exec(r.pullRequestUrl)?.[1]) || null : null);
    const fileRows: LandingFile[] =
      files ?? r.files.map((path) => ({ path, added: r.stats[path]?.[0] ?? 0, removed: r.stats[path]?.[1] ?? 0, state: null, laterLandingId: null, commit: null, alsoIn: [] }));
    const s = sentence ?? landingSentence(r.kind, [], { branch: r.branch ?? session?.branch ?? null, pullRequest: prNumber });
    const patchKept = !!r.to && !r.expired;
    const applied = r.kind === 'apply';
    const readOnlyReason =
      r.kind === 'legacy'
        ? 'Landed before Landings existed; cannot be taken back.'
        : r.kind === 'keep'
          ? 'Kept in place; the changes never left your checkout.'
          : r.kind === 'commit' || r.kind === 'merged'
            ? 'On its own branch; nothing landed in your checkout.'
            : r.expired
              ? `Patch no longer kept (older than ${settings.retentionDays} days).`
              : null;
    const commits = [...new Set(fileRows.map((f) => f.commit).filter((c): c is string => !!c))];
    const commit = r.kind === 'commit' ? r.commit : s.state === 'committed' && commits.length === 1 ? commits[0]! : null;
    return {
      id: r.id,
      kind: r.kind,
      sessionId: r.sessionId,
      sessionExists: !!session,
      title: r.title ?? session?.title ?? 'Untitled session',
      identity: r.identity ?? session?.identity ?? null,
      agentId: r.agentId ?? session?.agentId ?? null,
      ts: r.ts,
      how: r.how,
      checkoutBranch: r.checkoutBranch,
      state: s.state,
      sentence: s.sentence,
      files: fileRows,
      carried: r.carried,
      canTakeBack: applied && patchKept && fileRows.some((f) => f.state !== 'taken-back'),
      canLandAgain: applied && patchKept && fileRows.some((f) => f.state === 'taken-back'),
      readOnlyReason,
      branch: r.kind === 'commit' || r.kind === 'merged' ? (r.branch ?? session?.branch ?? null) : null,
      commit,
      commitSubject: commit ? (subjects.get(commit) ?? null) : null,
      pullRequest: r.kind === 'commit' || r.kind === 'merged' ? prNumber : null,
      patchKept: patchKept && r.kind !== 'legacy' && r.kind !== 'keep',
    };
  }

  /** One `git log --raw` from the oldest landing's HEAD: the oldest commit whose new blob is each file's after-blob. */
  private async commitsFor(root: string, since: string | null, needed: { record: LandingRecord; path: string; after: BlobId }[], subjects: Map<string, string>): Promise<Map<string, string>> {
    const range = since ? [`${since}..HEAD`] : ['HEAD'];
    // `-z`: without it Git quotes a path with `"`, `\\` or a control character, and the path would never match.
    const out = await git(['log', '-z', '--format=%x01%H%x1f%s', '--raw', '--no-abbrev', '--no-renames', `-n${LOG_LIMIT}`, ...range, '--'], { cwd: root });
    const wanted = new Map<string, { key: string; after: BlobId }[]>();
    for (const n of needed) wanted.set(n.path, [...(wanted.get(n.path) ?? []), { key: `${n.record.id}\0${n.path}`, after: n.after }]);
    const found = new Map<string, string>();
    for (const c of parseRawLog(out)) {
      subjects.set(c.sha, c.subject);
      // Newest first, so the last match is the oldest commit that brought the blob in.
      for (const f of c.files) for (const w of wanted.get(f.path) ?? []) if (w.after === f.newSha) found.set(w.key, c.sha);
    }
    return found;
  }

  private async subjects(root: string, commits: string[], into: Map<string, string>) {
    const out = await git(['log', '--no-walk=unsorted', '--format=%H%x1f%s', ...commits.slice(0, 50)], { cwd: root });
    for (const line of out.split('\n')) {
      const [sha, subject] = line.split('\x1f');
      if (sha && subject !== undefined) into.set(sha, subject);
    }
  }

  /**
   * Retention: a landing seen fully committed or fully taken back is marked settled once; its refs are removed when
   * it has stayed settled longer than the setting. Uncommitted landings are never touched.
   */
  private retain(workspaceId: string, root: string, tracked: LandingRecord[], sentences: Map<string, { state: string }>, settings: LandingsSettings) {
    const settledNow = tracked.filter((r) => ['committed', 'taken-back'].includes(sentences.get(r.id)?.state ?? ''));
    const toSettle = settledNow.filter((r) => !r.settledAt && !r.expired);
    const toExpire = settledNow.filter((r) => r.settledAt && !r.expired && this.now() - Date.parse(r.settledAt) > settings.retentionDays * DAY_MS);
    if (!toSettle.length && !toExpire.length) return;
    this.deps.repos.db.transaction(() => {
      for (const r of toSettle) this.appendAudit(workspaceId, r.sessionId, 'landing.settled', { landingId: r.id, state: sentences.get(r.id)!.state });
      for (const r of toExpire) this.appendAudit(workspaceId, r.sessionId, 'landing.expired', { landingId: r.id, retentionDays: settings.retentionDays });
    });
    for (const r of toExpire) void deleteRefs(root, landingRefPrefix(r.id)).catch(() => undefined);
  }

  /** Open diff and Copy patch: the landing's patch, and one file as it was before and after landing. */
  async patch(workspaceId: string, landingId: string, path?: string): Promise<LandingPatch> {
    const root = this.root(workspaceId);
    const r = this.record(workspaceId, landingId);
    if (r.kind === 'legacy' || r.kind === 'keep' || !r.to || !r.from || r.expired) throw new RpcError('not_available', 'The patch of this landing is no longer kept.');
    const from = landingRef(r.id, 'from');
    const to = landingRef(r.id, 'to');
    const files = r.files.join('\0').length < 20_000 ? r.files : undefined;
    const buf = await diffPatch(root, from, to, files).catch(() => {
      throw new RpcError('not_available', 'The patch of this landing is no longer kept.');
    });
    const text = buf.toString('utf8');
    const truncated = text.length > LANDINGS_LIMITS.patch;
    let diff: LandingPatch['diff'] = null;
    if (path) {
      if (!r.files.includes(path)) throw new RpcError('not_found', 'That file is not part of this landing.');
      const [before, after] = r.blobs?.[path] ?? [null, null];
      const [oldBuf, newBuf] = r.blobs
        ? await Promise.all([before ? blobContent(root, before) : null, after ? blobContent(root, after) : null])
        : await Promise.all([git(['show', `${from}:${path}`], { cwd: root, binary: true }).catch(() => null), git(['show', `${to}:${path}`], { cwd: root, binary: true }).catch(() => null)]);
      const binary = looksBinary(oldBuf) || looksBinary(newBuf);
      diff = { path, oldText: binary ? '' : (oldBuf?.toString('utf8') ?? ''), newText: binary ? '' : (newBuf?.toString('utf8') ?? ''), binary };
    }
    return { patch: truncated ? text.slice(0, LANDINGS_LIMITS.patch) : text, truncated, diff };
  }

  // ------------------------------------------------------------------ Take back and Land again

  private takeable(workspaceId: string, landingId: string): LandingRecord & { blobs: Record<string, [BlobId, BlobId]> } {
    const r = this.record(workspaceId, landingId);
    if (r.kind === 'legacy') throw new RpcError('read_only', 'Landed before Landings existed; cannot be taken back.');
    if (r.kind === 'keep') throw new RpcError('read_only', 'Kept in place; the changes never left your checkout.');
    if (r.kind !== 'apply' || !r.blobs) throw new RpcError('read_only', 'On its own branch; nothing landed in your checkout.');
    if (r.expired) throw new RpcError('read_only', 'The patch of this landing is no longer kept.');
    return r as LandingRecord & { blobs: Record<string, [BlobId, BlobId]> };
  }

  private verdictFor(direction: Direction, before: BlobId, after: BlobId, working: BlobId): TakeBackVerdict {
    const [from, to] = direction === 'back' ? [after, before] : [before, after];
    if (working === to) return 'already';
    if (working === from) return 'clean';
    return 'changed-since';
  }

  async takeBackPreview(workspaceId: string, landingId: string, direction: Direction): Promise<TakeBackPreview> {
    const root = this.root(workspaceId);
    const r = this.takeable(workspaceId, landingId);
    const [working, head, blocked] = await Promise.all([workingBlobs(root, r.files), blobsAt(root, 'HEAD', r.files).catch(() => new Map<string, BlobId>()), operationInProgress(root).catch(() => null)]);
    const headSha = (await git(['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: root, okCodes: [1] }).catch(() => '')).trim();
    return {
      direction,
      blocked,
      files: r.files.map((path) => {
        const [before, after] = r.blobs[path] ?? [null, null];
        const committed = head.get(path) === after && after !== before ? (r.committed[path] ?? headSha) || null : null;
        return { path, verdict: this.verdictFor(direction, before, after, working.get(path) ?? null), committed };
      }),
    };
  }

  /**
   * Takes the ticked files of one landing back out of the checkout (`back`) or puts them in again (`again`), as
   * uncommitted changes. A file exactly as landed is put to its other blob; a ticked file that changed since is
   * merged with `git merge-file` (markers on conflict, never staged). A snapshot of the checkout is kept first.
   */
  async apply(workspaceId: string, landingId: string, paths: string[], direction: Direction): Promise<TakeBackResult> {
    const root = this.root(workspaceId);
    const r = this.takeable(workspaceId, landingId);
    this.deps.trialGuard?.(workspaceId); // RV-26
    const blocked = await operationInProgress(root);
    if (blocked) throw new RpcError('busy', blocked);
    const wanted = [...new Set(paths)].filter((p) => r.files.includes(p));
    if (!wanted.length) throw new RpcError('invalid', 'None of those files are part of this landing.');
    await snapshot(root, landingRef(r.id, direction === 'back' ? 'before-take-back' : 'before-land-again'), direction === 'back' ? 'ADE before take back' : 'ADE before land again');
    const working = await workingBlobs(root, wanted);
    const files: TakeBackResult['files'] = [];
    for (const path of wanted) {
      const [before, after] = r.blobs[path] ?? [null, null];
      const [from, to] = direction === 'back' ? [after, before] : [before, after];
      const verdict = this.verdictFor(direction, before, after, working.get(path) ?? null);
      try {
        if (verdict === 'already') continue;
        if (verdict === 'clean') {
          await writeBlob(root, path, to, { like: landingRef(r.id, direction === 'back' ? 'from' : 'to') });
          files.push({ path, how: 'clean', message: null });
          continue;
        }
        const conflicts = await mergeInto(root, path, from, to);
        if (conflicts === null) files.push({ path, how: 'failed', message: 'The file was added or deleted on one side, so it cannot be merged. Left as it was.' });
        else files.push({ path, how: conflicts ? 'conflict' : 'three-way', message: conflicts ? `${conflicts} ${conflicts === 1 ? 'conflict' : 'conflicts'} left as markers in the file.` : null });
      } catch (err) {
        files.push({ path, how: 'failed', message: `${(err as Error).message.slice(0, 300)} Left as it was.` });
      }
    }
    this.appendAudit(workspaceId, r.sessionId, direction === 'back' ? 'landing.taken-back' : 'landing.landed-again', { landingId: r.id, files });
    this.emit(workspaceId);
    return { files };
  }

  // ------------------------------------------------------------------ Try without

  private relCwd(config: RunConfig, root: string): string {
    const rel = isAbsolute(config.cwd) ? relative(root, config.cwd) : config.cwd;
    return rel && !rel.startsWith('..') && rel !== '.' ? rel : '';
  }

  async tryWithout(workspaceId: string, landingIds: string[], configIds: string[]): Promise<TryRun> {
    return this.start(workspaceId, 'try', [landingIds], configIds);
  }

  /** "Which landing broke it?": every uncommitted landing in turn, newest first, at most eight, one shared "with" run. */
  async findCulprit(workspaceId: string, configIds: string[]): Promise<TryRun> {
    const view = await this.view(workspaceId);
    const ids = view.landings.filter((l) => l.kind === 'apply' && l.patchKept && UNCOMMITTED_STATES.includes(l.state)).slice(0, LANDINGS_LIMITS.tryLandings).map((l) => l.id);
    if (!ids.length) throw new RpcError('no_landings', 'No uncommitted landings.');
    return this.start(workspaceId, 'culprit', ids.map((id) => [id]), configIds);
  }

  private async start(workspaceId: string, kind: TryRun['kind'], sets: string[][], configIds: string[]): Promise<TryRun> {
    const root = this.root(workspaceId);
    if (this.disposed) throw new RpcError('busy', 'ADE is closing.');
    if (this.jobs.has(workspaceId)) throw new RpcError('busy', 'Another Try without is running in this repository. Wait for it or cancel it.');
    const configs = this.checkConfigs(workspaceId).filter((c) => configIds.includes(c.id));
    if (!configs.length) throw new RpcError('no_checks', 'No checks are set up; add one on the Run page.');
    const records = sets.flat().map((id) => this.takeable(workspaceId, id));
    const run: TryRun = {
      id: randomUUID(),
      workspaceId,
      kind,
      status: 'running',
      step: 'Taking a snapshot of your checkout',
      startedAt: new Date(this.now()).toISOString(),
      landingIds: sets.flat(),
      with: [],
      outcomes: [],
      verdict: '',
      sandboxed: false,
      error: null,
    };
    this.runs.set(workspaceId, run);
    const ac = new AbortController();
    const job: Job = { run, ac, done: Promise.resolve() };
    job.done = this.execute(root, job, sets, records, configs).finally(() => {
      this.jobs.delete(workspaceId);
      this.emit(workspaceId, run);
    });
    this.jobs.set(workspaceId, job);
    this.emit(workspaceId, run);
    return run;
  }

  async cancel(workspaceId: string): Promise<void> {
    const job = this.jobs.get(workspaceId);
    if (!job) return;
    job.ac.abort();
    await job.done;
  }

  private name(r: LandingRecord): string {
    const session = r.sessionId ? this.deps.repos.sessions.get(r.sessionId) : null;
    return r.identity?.name ?? session?.identity?.name ?? r.title ?? session?.title ?? 'a session';
  }

  private async execute(root: string, job: Job, sets: string[][], records: LandingRecord[], configs: RunConfig[]): Promise<void> {
    const { run, ac } = job;
    const step = (text: string) => {
      run.step = text;
      this.emit(run.workspaceId, run);
    };
    const check = () => {
      if (ac.signal.aborted) throw new Cancelled();
    };
    const byId = new Map(records.map((r) => [r.id, r]));
    let path: string | null = null;
    let end: Pick<TryRun, 'status' | 'error' | 'verdict'> = { status: 'failed', error: 'The run stopped.', verdict: '' };
    try {
      // The snapshot uses a temporary index, so the user's index and files stay exactly as they are.
      const snap = await snapshot(root, null, 'ADE landings');
      check();
      path = join(this.deps.tmpRoot, run.id.slice(0, 8));
      // CN-14: a warm spare when one is ready, else a new worktree.
      const warm = await this.borrowWarm(run.workspaceId, snap, path).catch(() => null);
      if (!warm) await git(['worktree', 'add', '--detach', path, snap], { cwd: root });
      const tmp = path;
      // Checks borrow the sandbox of the first landing's session, as Integrate borrows its first member's.
      const first = records.map((r) => (r.sessionId ? this.deps.repos.sessions.get(r.sessionId) : null)).find((s): s is Session => !!s) ?? null;
      const wrapper = first && first.containment !== 'none' ? ((await this.deps.sandbox()?.wrapperFor({ ...first, worktreePath: tmp }, root)) ?? null) : null;
      run.sandboxed = !!wrapper;
      step('Running workspace setup');
      const { config, error, exists } = await readWorkspaceConfig(root);
      if (error) throw new Error(`.ade/workspace.yaml is invalid: ${error}`);
      if (exists) {
        if (config.copy.length) await copyFiles(root, tmp, config.copy);
        for (const raw of warm?.reused ? [] : config.setup) {
          const argv = toArgv(raw);
          if (!argv.length) continue;
          check();
          const res = await runArgv(argv, { cwd: tmp, resolve: this.deps.resolveCommand, wrapper, signal: AbortSignal.any([ac.signal, AbortSignal.timeout(config.setupTimeoutSeconds * 1000)]) });
          check();
          if (!res || res.code !== 0) throw new Error(`Setup command failed: ${argv.join(' ')}${res ? `\n${res.output.slice(-2000)}` : ' was not found on the PATH.'}`);
        }
      }
      const runCheck = async (c: RunConfig): Promise<TrySide> => {
        const rel = this.relCwd(c, root);
        const cwd = rel ? join(tmp, rel) : tmp;
        if (!(await stat(cwd).then((s) => s.isDirectory()).catch(() => false))) return { exitCode: null, problems: [], cut: false };
        const startedAt = new Date().toISOString();
        check();
        const res = await runArgv(c.command, { cwd, resolve: this.deps.resolveCommand, wrapper, signal: AbortSignal.any([ac.signal, AbortSignal.timeout(this.deps.checkTimeoutMs ?? CHECK_TIMEOUT_MS)]) });
        check();
        const output = res ? res.output : `${c.command[0]} was not found on the PATH.`;
        this.deps.repos.runs.record({ runConfigId: c.id, sessionId: null, worktreePath: tmp, command: c.command, startedAt, endedAt: new Date().toISOString(), exitCode: res?.code ?? null, output }, run.workspaceId);
        const { problems, cut } = res ? baselineProblems(output, { cwd, root: tmp }) : { problems: [], cut: false };
        return { exitCode: res?.code ?? null, problems, cut };
      };
      for (const c of configs) {
        step(`Running ${c.name} with every landing`);
        run.with.push({ configId: c.id, name: c.name, side: await runCheck(c) });
        this.emit(run.workspaceId, run);
      }
      const withSides = run.with.map((w) => w.side);
      for (const set of sets) {
        check();
        const rs = set.map((id) => byId.get(id)!);
        const who = rs.length === 1 ? `${this.name(rs[0]!)}'s landing` : `${rs.length} landings`;
        step(`Taking out ${who}`);
        const { touched, unclean } = await this.takeOut(tmp, rs);
        const outcome: TryOutcome = { landingIds: set, checks: [], unclean, verdict: '' };
        if (unclean.length) {
          outcome.verdict = 'Cannot be taken out cleanly';
        } else {
          const what = run.kind === 'culprit' || rs.length === 1 ? 'this landing' : 'these landings';
          for (const c of configs) {
            step(`Running ${c.name} without ${who}`);
            const side = await runCheck(c);
            const w = run.with.find((x) => x.configId === c.id)!.side;
            outcome.checks.push(tryVerdict(c.name, c.id, w, side, what));
          }
          outcome.verdict = run.kind === 'culprit' ? culpritVerdict(withSides, outcome.checks) : tryRunVerdict(outcome.checks, rs.length);
        }
        run.outcomes.push(outcome);
        await restorePaths(tmp, snap, touched);
        this.emit(run.workspaceId, run);
      }
      end = { status: 'done', error: null, verdict: this.overall(run, byId) };
    } catch (err) {
      const cancelled = err instanceof Cancelled || ac.signal.aborted;
      end = cancelled
        ? { status: 'cancelled', error: null, verdict: run.outcomes.length ? 'Cancelled. The results so far stay.' : 'Cancelled.' }
        : { status: 'failed', error: (err as Error).message.slice(0, 2000), verdict: '' };
    } finally {
      // The run reads as finished only once its temporary worktree is gone.
      if (path) await removeWorktree(root, path);
      Object.assign(run, end, { step: '' });
    }
  }

  private overall(run: TryRun, byId: Map<string, LandingRecord>): string {
    if (run.kind === 'try') return run.outcomes[0]?.verdict ?? '';
    const culprits = run.outcomes.filter((o) => o.verdict === 'Passes without it');
    if (culprits.length === 1) return `${this.name(byId.get(culprits[0]!.landingIds[0]!)!)}'s landing explains it: every failure goes away without it.`;
    if (culprits.length > 1) return `${culprits.length} landings each explain it on their own.`;
    if (run.outcomes.some((o) => /go away without it$/.test(o.verdict))) return 'Some failures go away without single landings; none explains all of them.';
    if (!run.with.some((w) => w.side.exitCode !== 0)) return 'Every check passes with every landing in.';
    return 'No single landing explains it. Tick two and try again.';
  }

  /**
   * Takes landings out of the temporary worktree: a file as landed goes to its before-blob, one that changed since
   * is merged back. A landing with a file that does not come out cleanly is reported with its files.
   */
  private async takeOut(tmp: string, records: LandingRecord[]): Promise<{ touched: string[]; unclean: { landingId: string; files: string[] }[] }> {
    const touched = new Set<string>();
    const unclean: { landingId: string; files: string[] }[] = [];
    for (const r of records) {
      const bad: string[] = [];
      const now = await blobsAt(tmp, 'HEAD', r.files);
      // Earlier landings in this set may have changed a shared file already: read those from disk.
      const disk = await workingBlobs(tmp, r.files.filter((f) => touched.has(f)));
      for (const path of r.files) {
        const [before, after] = r.blobs?.[path] ?? [null, null];
        const current = touched.has(path) ? (disk.get(path) ?? null) : (now.get(path) ?? null);
        if (current === before) continue;
        touched.add(path);
        try {
          if (current === after) await writeBlob(tmp, path, before, { like: landingRef(r.id, 'from') });
          else {
            const conflicts = await mergeInto(tmp, path, after, before);
            if (conflicts !== 0) bad.push(path);
          }
        } catch {
          bad.push(path);
        }
      }
      if (bad.length) unclean.push({ landingId: r.id, files: bad });
    }
    return { touched: [...touched], unclean };
  }

  // ------------------------------------------------------------------ lifecycle

  /** Temporary worktrees left by a run that ADE quit during are removed at start-up. */
  async recover(): Promise<void> {
    const names = await readdir(this.deps.tmpRoot).catch(() => [] as string[]);
    for (const name of names) await rm(join(this.deps.tmpRoot, name), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined);
    if (!names.length) return;
    for (const ws of this.deps.repos.workspaces.list()) await forgetWorktrees(ws.rootPath, [this.deps.tmpRoot]);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    for (const j of this.jobs.values()) j.ac.abort();
    await Promise.all([...this.jobs.values()].map((j) => j.done.catch(() => undefined)));
  }
}

/**
 * `git log -z --format=%x01%H%x1f%s --raw --no-abbrev`: each commit with the new blob of every file it changed
 * (null for a deletion). Fields are NUL-separated, so paths come exactly as stored. Pure; exported for tests.
 */
export function parseRawLog(out: string): { sha: string; subject: string; files: { path: string; newSha: string | null }[] }[] {
  const commits: { sha: string; subject: string; files: { path: string; newSha: string | null }[] }[] = [];
  const parts = out.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!.replace(/^\n+/, '');
    if (part.startsWith('\x01')) {
      const [sha = '', subject = ''] = part.slice(1).split('\x1f');
      commits.push({ sha, subject, files: [] });
    } else if (part.startsWith(':') && commits.length) {
      const sha = part.slice(1).split(' ')[3] ?? '';
      const path = parts[++i];
      if (path) commits.at(-1)!.files.push({ path, newSha: !sha || /^0+$/.test(sha) ? null : sha });
    }
  }
  return commits;
}
