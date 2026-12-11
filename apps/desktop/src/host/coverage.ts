import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative } from 'node:path';
import {
  COVERAGE_REPORT_PATHS,
  RpcError,
  type CoverageFormat,
  type CoverageJobState,
  type CoverageMode,
  type CoveragePlan,
  type CoverageSetting,
  type CoverageView,
  type FileChange,
  type RunConfig,
  type Session,
  type SessionEventOf,
  type TraceFile,
} from '@ade/contracts';
import { changedFiles, copyFiles, git } from '@ade/git';
import {
  addedLines,
  askForTestsText,
  coverageLandWarning,
  hitsByPath,
  isTerminal,
  latestCoverage,
  measure,
  oldTestPlan,
  parseReport,
  reportExtensions,
  turnSplit,
  type CoverageEvent,
  type TurnOrigin,
} from '@ade/session-core';
import { removeWorktree } from './baseline.ts';
import type { EventBus } from './bus.ts';
import type { ChecksService } from './checks.ts';
import type { Repositories } from './repositories.ts';
import { runArgv, type ResolveCommand } from './run-command.ts';
import type { SandboxProvider } from './session-service.ts';
import { readWorkspaceConfig, toArgv } from './workspace-config.ts';

const RUN_TIMEOUT_MS = 15 * 60_000;
/** Reports larger than this are not read. */
const MAX_REPORT_BYTES = 64 * 1024 * 1024;
const MAX_PATCH_BYTES = 32 * 1024 * 1024;
/** Names and commands that look like a test run, for the guessed plan. */
const TESTY = /test|spec|coverage|pytest|jest|vitest/i;

type MeasuredEvent = Omit<SessionEventOf<'coverage.measured'>, 'sessionId' | 'seq' | 'ts'>;
type LiveSession = Session & { worktreePath: string; baseCommit: string };
type Wrapper = Awaited<ReturnType<SandboxProvider['wrapperFor']>> | null;

export interface CoverageDeps {
  repos: Repositories;
  bus: EventBus;
  checks: Pick<ChecksService, 'settings'>;
  /** `SessionService.record`: stores and publishes an event. */
  record(sessionId: string, event: MeasuredEvent): unknown;
  /** `ReviewService.allTurnsRange`: base commit to a fresh snapshot of the worktree. */
  allTurnsRange(sessionId: string): Promise<{ from: string; to: string; worktree: string }>;
  /** RV-17: line origins at a snapshot, for the split by turn. */
  traceMany(sessionId: string, paths: readonly string[], at: string): Promise<Map<string, TraceFile>>;
  resolveCommand: ResolveCommand;
  sandbox: () => SandboxProvider | null;
  /** Temporary detached worktrees live here (`<userData>/coverage-tmp`). */
  tmpRoot: string;
  runTimeoutMs?: number;
  caseInsensitive?: boolean;
}

interface Job {
  sessionId: string;
  workspaceId: string;
  mode: CoverageMode;
  state: CoverageJobState;
  ac: AbortController;
}

interface Resolved {
  plan: CoveragePlan | null;
  note: string | null;
  config: RunConfig | null;
  setting: CoverageSetting | null;
}

class Cancelled extends Error {
  constructor() {
    super('cancelled');
  }
}

/** A run that could not produce a report: recorded as `could-not-run` with the reason. */
class CouldNotRun extends Error {
  constructor(
    reason: string,
    readonly exitCode: number | null = null,
  ) {
    super(reason);
  }
}

/**
 * RV-25 Untested changes. Runs the repository's own coverage command at a snapshot of the session in a temporary
 * detached worktree outside the repository, with the workspace setup (CN-02) and the session's sandbox, reads the
 * report it writes, and records which added lines no test ran as a `coverage.measured` event. "Check against old
 * tests" does the same with the base versions of the test files put back (HI-16's held-out trick, the other way
 * round). One run per workspace at a time; the session's worktree is never touched, so the agent keeps working. The
 * worktree pattern follows RV-20's `BaselineService`, without keeping copies (every run is a new snapshot).
 */
export class CoverageService {
  private readonly jobs = new Map<string, Job>();
  private readonly tails = new Map<string, Promise<void>>();
  private readonly pending = new Set<Promise<unknown>>();
  private disposed = false;

  constructor(private readonly deps: CoverageDeps) {}

  // ------------------------------------------------------------------ reading

  private root(workspaceId: string): string {
    const ws = this.deps.repos.workspaces.get(workspaceId);
    if (!ws) throw new RpcError('not_found', 'Unknown workspace');
    return ws.rootPath;
  }

  /** The configuration's folder relative to the repository ('' for the root), as ChecksService places it. */
  private relCwd(config: RunConfig, root: string): string {
    const rel = isAbsolute(config.cwd) ? relative(root, config.cwd) : config.cwd;
    return rel && !rel.startsWith('..') && rel !== '.' ? rel.replace(/\\/g, '/') : '';
  }

  /**
   * What Run coverage uses: the run configuration named under `coverage` in `.ade/workspace.yaml`, else a chosen check
   * (RV-10) that runs tests, else any configuration that does. ADE never adds coverage flags to a command.
   */
  async resolve(workspaceId: string): Promise<Resolved> {
    const root = this.root(workspaceId);
    const configs = this.deps.repos.runs.configs(workspaceId);
    const { config: ws, error } = await readWorkspaceConfig(root);
    if (error) return { plan: null, note: `.ade/workspace.yaml is invalid: ${error}`, config: null, setting: null };
    const named = Object.entries(ws.coverage);
    for (const [name, setting] of named) {
      const config = configs.find((c) => c.name === name);
      if (config) return { plan: { configId: config.id, name: config.name, report: setting.report ?? null, format: setting.format ?? null, source: 'workspace' }, note: null, config, setting };
    }
    if (named.length) {
      return { plan: null, note: `.ade/workspace.yaml names ${named.map(([n]) => `"${n}"`).join(', ')} under coverage, but no run configuration has that name.`, config: null, setting: null };
    }
    const chosen = new Set(this.deps.checks.settings(workspaceId).configIds);
    const testy = (c: RunConfig) => TESTY.test(`${c.name} ${c.command.join(' ')}`);
    const config = configs.find((c) => chosen.has(c.id) && testy(c)) ?? configs.find(testy) ?? null;
    if (!config) return { plan: null, note: 'No run configuration runs the tests. Add one on the Run page; to choose it, name it under coverage in .ade/workspace.yaml.', config: null, setting: null };
    return { plan: { configId: config.id, name: config.name, report: null, format: null, source: 'guessed' }, note: null, config, setting: null };
  }

  private events(sessionId: string): CoverageEvent[] {
    return this.deps.repos.events.listOfTypes(sessionId, ['coverage.measured']).flatMap((e) => (e.type === 'coverage.measured' ? [e] : []));
  }

  private async currentTree(sessionId: string): Promise<{ tree: string; changes: FileChange[] } | null> {
    try {
      const { from, to, worktree } = await this.deps.allTurnsRange(sessionId);
      const [tree, changes] = await Promise.all([git(['rev-parse', `${to}^{tree}`], { cwd: worktree }).then((t) => t.trim()), changedFiles(worktree, from, to)]);
      return { tree, changes };
    } catch {
      return null;
    }
  }

  async get(sessionId: string): Promise<CoverageView> {
    const session = this.deps.repos.sessions.require(sessionId);
    const readOnly = isTerminal(session.state) || !session.worktreePath || !session.baseCommit;
    const now = readOnly ? null : await this.currentTree(sessionId);
    const { plan, note } = await this.resolve(session.workspaceId).catch(() => ({ plan: null, note: null }));
    const { coverage, oldTests } = latestCoverage(this.events(sessionId), now?.tree ?? null);
    const tests = now ? oldTestPlan(now.changes) : { restore: [], remove: [] };
    const job = this.jobs.get(sessionId);
    return {
      plan,
      planNote: note,
      coverage,
      oldTests,
      sessionTests: [...tests.restore, ...tests.remove].sort(),
      state: job?.state ?? 'idle',
      running: job?.mode ?? null,
      readOnly,
    };
  }

  /** "Ask for tests": the text for the message box; nothing is sent from here (rule 4). */
  async prompt(sessionId: string): Promise<{ text: string }> {
    return { text: askForTestsText(await this.get(sessionId)) };
  }

  /** One sentence for the land audit entry, or none. Never fails a landing. */
  async landWarning(sessionId: string): Promise<string[]> {
    const { coverage, oldTests } = latestCoverage(this.events(sessionId), (await this.currentTree(sessionId))?.tree ?? null);
    const line = coverageLandWarning({ coverage, oldTests });
    return line ? [line] : [];
  }

  // ------------------------------------------------------------------ running

  private live(sessionId: string): LiveSession {
    const s = this.deps.repos.sessions.require(sessionId);
    if (isTerminal(s.state)) throw new RpcError('session_ended', 'This session has ended.');
    if (!s.worktreePath || !s.baseCommit) throw new RpcError('no_worktree', 'This session has no worktree.');
    return s as LiveSession;
  }

  private emit(workspaceId: string, sessionId: string) {
    if (!this.disposed) this.deps.bus.emit('coverage.changed', { workspaceId, sessionId });
  }

  /** Queues a run (one per workspace at a time) and returns at once. */
  async run(sessionId: string, mode: CoverageMode): Promise<CoverageView> {
    const s = this.live(sessionId);
    if (this.disposed) throw new RpcError('busy', 'ADE is closing.');
    if (this.jobs.has(sessionId)) throw new RpcError('busy', 'Coverage is already running for this session.');
    const { plan, note } = await this.resolve(s.workspaceId);
    if (!plan) throw new RpcError('no_config', note ?? 'No run configuration runs the tests.');
    if (mode === 'old-tests') {
      const now = await this.currentTree(sessionId);
      const tests = now ? oldTestPlan(now.changes) : { restore: [], remove: [] };
      if (!tests.restore.length && !tests.remove.length) {
        throw new RpcError('no_tests', 'This session added or changed no test file, so the old tests are the only tests.');
      }
    }
    const job: Job = { sessionId, workspaceId: s.workspaceId, mode, state: 'queued', ac: new AbortController() };
    this.jobs.set(sessionId, job);
    const next = (this.tails.get(s.workspaceId) ?? Promise.resolve()).then(() => this.execute(job));
    const tail = next.catch(() => undefined);
    this.tails.set(s.workspaceId, tail);
    const p = tail.finally(() => this.pending.delete(p));
    this.pending.add(p);
    this.emit(s.workspaceId, sessionId);
    return this.get(sessionId);
  }

  /** Stops the session's run, or takes it out of the queue. No event is written. */
  async cancel(sessionId: string): Promise<CoverageView> {
    const job = this.jobs.get(sessionId);
    if (job) {
      job.ac.abort();
      if (job.state !== 'queued') await this.tails.get(job.workspaceId);
    }
    return this.get(sessionId);
  }

  private async execute(job: Job): Promise<void> {
    if (job.ac.signal.aborted || this.disposed) {
      this.finishJob(job);
      return;
    }
    const started = Date.now();
    let path: string | null = null;
    let root = '';
    let snap: { from: string; to: string; tree: string } | null = null;
    let resolved: Resolved | null = null;
    try {
      const s = this.deps.repos.sessions.get(job.sessionId);
      if (!s?.worktreePath || !s.baseCommit || isTerminal(s.state)) return;
      const session = s as LiveSession;
      root = this.root(job.workspaceId);
      job.state = 'setup';
      this.emit(job.workspaceId, job.sessionId);
      const { from, to, worktree } = await this.deps.allTurnsRange(job.sessionId);
      const tree = (await git(['rev-parse', `${to}^{tree}`], { cwd: worktree })).trim();
      snap = { from, to, tree };
      resolved = { plan: null, note: null, config: null, setting: null };
      resolved = await this.resolve(job.workspaceId);
      if (!resolved.plan || !resolved.config) throw new CouldNotRun(resolved.note ?? 'no run configuration runs the tests');
      const config = resolved.config;
      const changes = await changedFiles(worktree, from, to);
      await mkdir(this.deps.tmpRoot, { recursive: true });
      // Short, for Windows path lengths.
      path = join(this.deps.tmpRoot, `v${randomUUID().slice(0, 8)}`);
      await git(['worktree', 'add', '--detach', path, to], { cwd: root });
      const copy = path;
      const wrapper: Wrapper = session.containment !== 'none' ? ((await this.deps.sandbox()?.wrapperFor({ ...session, worktreePath: copy }, root).catch(() => null)) ?? null) : null;
      await this.setup(root, copy, wrapper, job);

      const tests = oldTestPlan(changes);
      if (job.mode === 'old-tests') await this.putBackOldTests(root, copy, from, tests);

      const rel = this.relCwd(config, root);
      const cwd = rel ? join(copy, rel) : copy;
      if (!(await isDir(cwd))) throw new CouldNotRun(`the folder ${rel} of ${config.name} is not in this snapshot`);
      const candidates = resolved.setting?.report ? [{ path: resolved.setting.report, format: resolved.setting.format ?? null }] : COVERAGE_REPORT_PATHS.map((p) => ({ path: p.path, format: resolved!.setting?.format ?? p.format }));
      // A report that came with the snapshot would be read as if this run wrote it.
      for (const c of candidates) await rm(join(cwd, ...c.path.split(/[\\/]/)), { force: true }).catch(() => undefined);

      job.state = 'running';
      this.emit(job.workspaceId, job.sessionId);
      const timeout = AbortSignal.timeout(this.deps.runTimeoutMs ?? RUN_TIMEOUT_MS);
      const startedAt = new Date().toISOString();
      const res = await runArgv(config.command, { cwd, resolve: this.deps.resolveCommand, wrapper, signal: AbortSignal.any([job.ac.signal, timeout]) });
      if (job.ac.signal.aborted) throw new Cancelled();
      this.deps.repos.runs.record(
        { runConfigId: config.id, sessionId: null, worktreePath: copy, command: config.command, startedAt, endedAt: new Date().toISOString(), exitCode: res?.code ?? null, output: res?.output ?? '' },
        job.workspaceId,
      );
      if (!res) throw new CouldNotRun(`${config.command[0]} was not found on the PATH`);
      if (timeout.aborted) throw new CouldNotRun(`${config.name} timed out after ${Math.round((this.deps.runTimeoutMs ?? RUN_TIMEOUT_MS) / 60_000)} min`, null);

      const repoRel = (p: string) => [rel, p.replace(/\\/g, '/')].filter(Boolean).join('/');
      let found: { path: string; format: CoverageFormat | null; text: string } | null = null;
      for (const c of candidates) {
        const full = join(cwd, ...c.path.split(/[\\/]/));
        const st = await stat(full).catch(() => null);
        if (!st?.isFile()) continue;
        if (st.size > MAX_REPORT_BYTES) {
          this.recordMeasured(job, snap, resolved, { status: 'unreadable', report: repoRel(c.path), format: c.format, reason: `it is larger than ${MAX_REPORT_BYTES / 1024 / 1024} MB`, exitCode: res.code, durationMs: Date.now() - started, tests });
          return;
        }
        found = { path: c.path, format: c.format, text: await readFile(full, 'utf8') };
        break;
      }
      if (!found) {
        const reason = res.code !== 0 ? `${config.name} exited with code ${res.code}` : null;
        this.recordMeasured(job, snap, resolved, { status: 'not-found', report: repoRel(candidates[0]!.path), format: resolved.setting?.format ?? null, reason, exitCode: res.code, durationMs: Date.now() - started, tests });
        return;
      }
      const parsed = parseReport(found.text, resolved.setting?.format ?? null, found.path);
      if ('error' in parsed) {
        this.recordMeasured(job, snap, resolved, { status: 'unreadable', report: repoRel(found.path), format: found.format, reason: parsed.error, exitCode: res.code, durationMs: Date.now() - started, tests });
        return;
      }
      const raw = await git(['diff', '-U0', '-M', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', from, to, '--', '.'], { cwd: root, binary: true });
      const added = addedLines(raw.subarray(0, MAX_PATCH_BYTES).toString('utf8'));
      const roots = [copy];
      try {
        const real = realpathSync.native(copy);
        if (real !== copy) roots.push(real);
      } catch {
        // the copy is there; Git just made it
      }
      const known = new Set(changes.filter((c) => c.status !== 'deleted').map((c) => c.path));
      const hits = hitsByPath(parsed.report, { roots, cwd: rel, known, caseInsensitive: this.deps.caseInsensitive ?? process.platform === 'win32' });
      const m = measure(added, hits, reportExtensions(parsed.report));
      let turns: SessionEventOf<'coverage.measured'>['turns'] = [];
      const untestedPaths = m.files.filter((f) => f.untested.length).map((f) => f.path);
      if (job.mode === 'coverage' && untestedPaths.length) {
        const traces = await this.deps.traceMany(job.sessionId, untestedPaths, to).catch(() => new Map<string, TraceFile>());
        const origins = new Map<string, TurnOrigin[]>([...traces].map(([p, t]) => [p, t.lines]));
        turns = turnSplit(m.files, origins);
      }
      this.recordMeasured(job, snap, resolved, {
        status: 'measured',
        report: repoRel(found.path),
        format: parsed.format,
        reason: null,
        exitCode: res.code,
        durationMs: Date.now() - started,
        tests,
        files: m.files,
        notInReport: m.notInReport,
        turns,
      });
    } catch (err) {
      if (err instanceof Cancelled || job.ac.signal.aborted) return;
      const reason = err instanceof CouldNotRun ? err.message : `ADE could not run it: ${(err as Error).message}`.slice(0, 900);
      if (!(err instanceof CouldNotRun)) console.error('[host] coverage run failed', err);
      if (snap && resolved) this.recordMeasured(job, snap, resolved, { status: 'could-not-run', report: null, format: null, reason, exitCode: err instanceof CouldNotRun ? err.exitCode : null, durationMs: Date.now() - started, tests: { restore: [], remove: [] } });
    } finally {
      if (path) await removeWorktree(root, path);
      this.finishJob(job);
    }
  }

  private finishJob(job: Job) {
    if (this.jobs.get(job.sessionId) === job) this.jobs.delete(job.sessionId);
    this.emit(job.workspaceId, job.sessionId);
  }

  /** The workspace setup (CN-02) in the copy: untracked files to copy, then each setup command. */
  private async setup(root: string, path: string, wrapper: Wrapper, job: Job): Promise<void> {
    const { config, error, exists } = await readWorkspaceConfig(root);
    if (error) throw new CouldNotRun(`.ade/workspace.yaml is invalid: ${error}`);
    if (!exists) return;
    if (config.copy.length) await copyFiles(root, path, config.copy).catch(() => undefined);
    for (const raw of config.setup) {
      const argv = toArgv(raw);
      if (!argv.length) continue;
      const res = await runArgv(argv, { cwd: path, resolve: this.deps.resolveCommand, wrapper, signal: AbortSignal.any([job.ac.signal, AbortSignal.timeout(config.setupTimeoutSeconds * 1000)]) });
      if (job.ac.signal.aborted) throw new Cancelled();
      if (!res) throw new CouldNotRun(`setup failed: ${argv[0]} was not found on the PATH`);
      if (res.code !== 0) throw new CouldNotRun(`setup failed (${argv.join(' ')} exited with code ${res.code})`, res.code);
    }
  }

  /** HI-16's held-out trick the other way round: the base versions of the test files, and none the session added. */
  private async putBackOldTests(root: string, copy: string, base: string, tests: { restore: string[]; remove: string[] }) {
    for (const file of tests.remove) await rm(join(copy, ...file.split('/')), { force: true });
    for (const file of tests.restore) {
      const content = await git(['show', `${base}:${file}`], { cwd: root, binary: true }).catch(() => null);
      if (!content) continue;
      const target = join(copy, ...file.split('/'));
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content);
    }
  }

  private recordMeasured(
    job: Job,
    snap: { to: string; tree: string },
    resolved: Resolved,
    r: Pick<MeasuredEvent, 'status' | 'report' | 'format' | 'reason' | 'exitCode' | 'durationMs'> & {
      tests: { restore: string[]; remove: string[] };
      files?: MeasuredEvent['files'];
      notInReport?: string[];
      turns?: MeasuredEvent['turns'];
    },
  ) {
    const old = job.mode === 'old-tests';
    this.deps.record(job.sessionId, {
      type: 'coverage.measured',
      mode: job.mode,
      commit: snap.to,
      tree: snap.tree,
      configId: resolved.config?.id ?? null,
      name: (resolved.config?.name ?? '').slice(0, 1000),
      report: r.report?.slice(0, 1000) ?? null,
      format: r.format,
      status: r.status,
      reason: r.reason?.slice(0, 1000) ?? null,
      exitCode: r.exitCode,
      durationMs: Math.max(0, Math.round(r.durationMs)),
      files: r.files ?? [],
      notInReport: r.notInReport ?? [],
      turns: r.turns ?? [],
      restored: old ? r.tests.restore.slice(0, 500) : [],
      removed: old ? r.tests.remove.slice(0, 500) : [],
    });
  }

  // ------------------------------------------------------------------ lifecycle

  /** Copies left by a run that ADE quit during are removed at start-up; no event was written for them. */
  async recover(): Promise<void> {
    const names = await readdir(this.deps.tmpRoot).catch(() => [] as string[]);
    for (const name of names) await rm(join(this.deps.tmpRoot, name), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined);
    if (!names.length) return;
    for (const ws of this.deps.repos.workspaces.list()) await git(['worktree', 'prune'], { cwd: ws.rootPath }).catch(() => undefined);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    for (const j of this.jobs.values()) j.ac.abort();
    await Promise.all([...this.pending]);
  }
}

const isDir = (p: string) =>
  stat(p)
    .then((s) => s.isDirectory())
    .catch(() => false);
