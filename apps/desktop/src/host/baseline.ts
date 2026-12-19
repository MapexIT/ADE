import { existsSync } from 'node:fs';
import { readdir, rm, stat } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import {
  BASELINE_LIMITS,
  BaselineSettings,
  baselineSettingsKey,
  RpcError,
  type BaselineCheck,
  type BaselineCheckState,
  type BaselineStatus,
  type BaselineView,
  type CheckResult,
  type RunConfig,
  type Session,
  type SessionEventOf,
} from '@ade/contracts';
import { copyFiles, forgetWorktrees, git } from '@ade/git';
import { baselineProblems, claimResults, compare, isTerminal, newFailuresPrompt, priorFailureClaims, type BaseSide, type PromptCheck } from '@ade/session-core';
import { commandKey } from '@ade/shell-integration/problems';
import type { EventBus } from './bus.ts';
import type { ChecksService } from './checks.ts';
import type { Repositories } from './repositories.ts';
import { runArgv, type ResolveCommand } from './run-command.ts';
import type { SandboxProvider } from './session-service.ts';
import { readWorkspaceConfig, toArgv } from './workspace-config.ts';

const KEEP_MS = 30 * 60_000;
const CHECK_TIMEOUT_MS = 15 * 60_000;
/** Base copies kept per workspace; the least recently used goes first. */
const MAX_COPIES = 2;
const CLAIM_EVENTS = ['turn.started', 'turn.ended', 'agent.message', 'tool.call', 'command.started'] as const;
/** How far back a workspace's `baseline.checked` events are read for reuse. */
const REUSE_WINDOW = 1000;

type BaselineEvent = SessionEventOf<'baseline.checked'>;
type LiveSession = Session & { worktreePath: string; baseCommit: string };

export interface BaselineDeps {
  repos: Repositories;
  bus: EventBus;
  checks: ChecksService;
  /** RV-07: the session's change set from its base, for "in a file this session changed" and "added". */
  changes(sessionId: string): Promise<{ path: string; status: string }[]>;
  /** `SessionService.record`: stores and publishes an event. */
  record(sessionId: string, event: Omit<BaselineEvent, 'sessionId' | 'seq' | 'ts'> | { type: 'run.finished'; runId: string; exitCode: number | null }): unknown;
  resolveCommand: ResolveCommand;
  sandbox: () => SandboxProvider | null;
  /** Temporary detached worktrees of base commits live here (`<userData>/baseline-tmp`). */
  tmpRoot: string;
  keepMs?: number;
  checkTimeoutMs?: number;
}

interface Job {
  sessionId: string;
  workspaceId: string;
  configIds: string[];
  force: boolean;
  ac: AbortController;
  states: Map<string, BaselineCheckState>;
}

interface Copy {
  commit: string;
  path: string;
  lastUsed: number;
  busy: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

/** A here result: the session's latest run of the check. */
interface Here {
  exitCode: number | null;
  runId: string;
  finishedAt: string;
}

class Cancelled extends Error {
  constructor() {
    super('cancelled');
  }
}

/**
 * RV-20 Baseline. Runs a check (RV-10) at the session's base commit in a temporary detached worktree outside the
 * repository, with the workspace setup (CN-02) and the session's sandbox, and records each run as a
 * `baseline.checked` event. The newest such event in the workspace with the same base commit and command serves
 * every session from that commit. One base run per workspace at a time; base copies are kept for 30 minutes after
 * their last use. The worktree pattern is Integrate's `combinedChecks` (PL-06), copied rather than shared for now.
 */
export class BaselineService {
  private readonly queues = new Map<string, Job[]>();
  private readonly active = new Map<string, Job>();
  private readonly tails = new Map<string, Promise<void>>();
  private readonly copies = new Map<string, Copy[]>();
  private readonly pending = new Set<Promise<unknown>>();
  /** `${sessionId}:${configId}` to the failing here run whose second run passed. */
  private readonly unstable = new Map<string, string>();
  /** `${sessionId}:${configId}` to a failing second run here, newer than the checks' own result. */
  private readonly reruns = new Map<string, Here>();
  private disposed = false;

  constructor(private readonly deps: BaselineDeps) {}

  /** CN-14: a warm spare worktree for a temporary worktree, when one is ready; set by the composition root. */
  borrowWarm: (workspaceId: string, commit: string, path: string) => Promise<{ reused: boolean } | null> = async () => null;

  // ------------------------------------------------------------------ settings

  settings(workspaceId: string): BaselineSettings {
    const parsed = BaselineSettings.safeParse(this.deps.repos.settings.raw(baselineSettingsKey(workspaceId)) ?? {});
    return parsed.success ? parsed.data : { auto: false };
  }

  saveSettings(workspaceId: string, settings: BaselineSettings): BaselineSettings {
    this.deps.repos.settings.set(baselineSettingsKey(workspaceId), settings);
    return settings;
  }

  /** Told about every finished run of the checks (fanned out by the composition root). */
  onChecks(sessionId: string, results: CheckResult[]): void {
    if (this.disposed || !results.some((r) => r.exitCode !== 0)) return;
    const session = this.deps.repos.sessions.get(sessionId);
    if (!session || !this.settings(session.workspaceId).auto) return;
    void this.run(sessionId, [], false).catch(() => undefined);
  }

  // ------------------------------------------------------------------ reading

  private configs(workspaceId: string): RunConfig[] {
    const { configIds } = this.deps.checks.settings(workspaceId);
    return this.deps.repos.runs.configs(workspaceId).filter((c) => configIds.includes(c.id));
  }

  private root(workspaceId: string): string {
    const ws = this.deps.repos.workspaces.get(workspaceId);
    if (!ws) throw new RpcError('not_found', 'Unknown workspace');
    return ws.rootPath;
  }

  /** The configuration's folder relative to the repository ('' for the root), as ChecksService places it. */
  private relCwd(config: RunConfig, root: string): string {
    const rel = isAbsolute(config.cwd) ? relative(root, config.cwd) : config.cwd;
    return rel && !rel.startsWith('..') && rel !== '.' ? rel : '';
  }

  private key(config: RunConfig, root: string): string {
    const rel = this.relCwd(config, root).replace(/\\/g, '/');
    return commandKey(`${config.command.join(' ')}${rel ? ` @ ${rel}` : ''}`);
  }

  /** The session's latest result of a check: a failing second run here, the checks' result, or the run history. */
  private here(sessionId: string, configId: string): Here | null {
    const own = this.deps.checks.last(sessionId).find((r) => r.configId === configId);
    const rerun = this.reruns.get(`${sessionId}:${configId}`);
    if (own && (!rerun || rerun.finishedAt < own.finishedAt)) return { exitCode: own.exitCode, runId: own.runId, finishedAt: own.finishedAt };
    if (rerun) return rerun;
    const row = this.deps.repos.db.get<{ id: string; exit_code: number | null; ended_at: string | null; started_at: string }>(
      'SELECT id, exit_code, ended_at, started_at FROM runs WHERE session_id = ? AND run_config_id = ? ORDER BY started_at DESC LIMIT 1',
      sessionId,
      configId,
    );
    return row ? { exitCode: row.exit_code, runId: row.id, finishedAt: row.ended_at ?? row.started_at } : null;
  }

  private output(runId: string | null): string {
    if (!runId) return '';
    return this.deps.repos.db.get<{ output: string | null }>('SELECT output FROM runs WHERE id = ?', runId)?.output ?? '';
  }

  /** The base runs for one base commit and command in the workspace, oldest first. */
  private baseRuns(workspaceId: string, baseCommit: string, key: string): BaselineEvent[] {
    return this.deps.repos.events
      .forWorkspace(workspaceId, ['baseline.checked'], REUSE_WINDOW)
      .filter((e): e is BaselineEvent => e.type === 'baseline.checked' && e.baseCommit === baseCommit && e.commandKey === key);
  }

  private jobFor(sessionId: string, workspaceId: string): Job | null {
    const a = this.active.get(workspaceId);
    if (a?.sessionId === sessionId) return a;
    return this.queues.get(workspaceId)?.find((j) => j.sessionId === sessionId) ?? null;
  }

  async get(sessionId: string): Promise<BaselineView> {
    const session = this.deps.repos.sessions.require(sessionId);
    const readOnly = isTerminal(session.state) || !session.worktreePath;
    if (!session.baseCommit) return { baseCommit: null, checks: [], claims: [], waiting: false, readOnly: true };
    const root = this.root(session.workspaceId);
    const job = this.jobFor(sessionId, session.workspaceId);
    const active = this.active.get(session.workspaceId);
    const rows: { check: BaselineCheck; config: RunConfig }[] = [];
    let paths: { changed: Set<string>; added: Set<string> } | null = null;
    const changeSets = async () => {
      if (paths) return paths;
      const list = await this.deps.changes(sessionId).catch(() => []);
      paths = { changed: new Set(list.map((c) => c.path)), added: new Set(list.filter((c) => c.status === 'added').map((c) => c.path)) };
      return paths;
    };
    for (const config of this.configs(session.workspaceId)) {
      const here = this.here(sessionId, config.id);
      if (!here) continue;
      const runs = this.baseRuns(session.workspaceId, session.baseCommit, this.key(config, root));
      const newest = runs[runs.length - 1] ?? null;
      const previous = runs[runs.length - 2] ?? null;
      const unstableBase = !!newest && !!previous && newest.status === 'ran' && previous.status === 'ran' && (newest.exitCode === 0) !== (previous.exitCode === 0);
      const unstable = this.unstable.get(`${sessionId}:${config.id}`) === here.runId;
      let fresh: BaselineCheck['fresh'] = { added: [], before: [], fixed: [] };
      let verdict: BaselineCheck['verdict'] = unstable ? 'unstable' : null;
      let cut = false;
      if (newest && here.exitCode !== 0) {
        const rel = this.relCwd(config, root);
        const worktree = session.worktreePath ?? root;
        const mine = baselineProblems(this.output(here.runId), { cwd: rel ? join(worktree, rel) : worktree, root: worktree });
        const base: BaseSide = { status: newest.status, exitCode: newest.exitCode, problems: newest.problems, cut: newest.cut };
        const sets = await changeSets();
        const r = compare({ exitCode: here.exitCode, problems: mine.problems, cut: mine.cut }, base, { changedPaths: sets.changed, addedPaths: sets.added, unstable, unstableBase });
        ({ fresh, verdict, cut } = r);
      }
      const detail = newest && newest.status !== 'ran' ? (newest.runId ? this.output(newest.runId).slice(-BASELINE_LIMITS.detail) : 'This folder is not on the base.') || null : null;
      rows.push({
        config,
        check: {
          configId: config.id,
          name: config.name,
          here,
          base: newest
            ? { status: newest.status, exitCode: newest.exitCode, runId: newest.runId, checkedAt: newest.ts, fromSessionId: newest.sessionId === sessionId ? null : newest.sessionId, detail }
            : null,
          verdict,
          fresh,
          cut,
          state: job?.states.get(config.id) ?? 'idle',
        },
      });
    }
    const checks = rows.map((r) => r.check);
    const claims = priorFailureClaims(this.deps.repos.events.listOfTypes(sessionId, CLAIM_EVENTS)).map((c) => ({ ...c, results: claimResults(c.quote, checks) }));
    return { baseCommit: session.baseCommit, checks, claims, waiting: !!job && !!active && active !== job, readOnly };
  }

  /** "Send only the new failures": the text for the message box; nothing is sent from here. */
  async prompt(sessionId: string): Promise<{ text: string }> {
    const view = await this.get(sessionId);
    if (!view.baseCommit) return { text: '' };
    const session = this.deps.repos.sessions.require(sessionId);
    const configs = new Map(this.configs(session.workspaceId).map((c) => [c.id, c]));
    const checks: PromptCheck[] = view.checks.map((c) => ({
      name: c.name,
      command: configs.get(c.configId)?.command.join(' ') ?? c.name,
      exitCode: c.here.exitCode,
      verdict: c.verdict,
      added: c.fresh.added,
      before: c.fresh.before.length,
      output: c.verdict === 'new' && !c.fresh.added.length ? this.output(c.here.runId).slice(-4000) : '',
    }));
    return { text: newFailuresPrompt(view.baseCommit, checks) };
  }

  // ------------------------------------------------------------------ running

  private live(sessionId: string): LiveSession {
    const s = this.deps.repos.sessions.require(sessionId);
    if (isTerminal(s.state)) throw new RpcError('session_ended', 'This session has ended.');
    if (!s.worktreePath || !s.baseCommit) throw new RpcError('no_worktree', 'This session has no worktree.');
    return s as LiveSession;
  }

  private emit(workspaceId: string, sessionId: string) {
    if (!this.disposed) this.deps.bus.emit('baseline.changed', { workspaceId, sessionId });
  }

  private track(work: Promise<unknown>) {
    const p = work.catch(() => undefined).finally(() => this.pending.delete(p));
    this.pending.add(p);
  }

  /**
   * Queues a base run of the given checks (every failing one when none are given). Without `force`, a check that
   * already has a result for this base commit and command is not run again. Returns at once.
   */
  async run(sessionId: string, configIds: string[], force: boolean): Promise<BaselineView> {
    const s = this.live(sessionId);
    if (this.disposed) throw new RpcError('busy', 'ADE is closing.');
    if (this.jobFor(sessionId, s.workspaceId)) throw new RpcError('busy', 'The base is already being checked for this session.');
    const root = this.root(s.workspaceId);
    const all = this.configs(s.workspaceId);
    if (!all.length) throw new RpcError('no_checks', 'Choose which run configurations are checks first.');
    const failing = all.filter((c) => {
      const h = this.here(sessionId, c.id);
      return h && h.exitCode !== 0;
    });
    const chosen = configIds.length ? all.filter((c) => configIds.includes(c.id)) : failing;
    if (!chosen.length) throw new RpcError('no_failures', 'No check fails here, so there is nothing to compare.');
    const todo = force ? chosen : chosen.filter((c) => !this.baseRuns(s.workspaceId, s.baseCommit, this.key(c, root)).length);
    if (todo.length) {
      const job: Job = { sessionId, workspaceId: s.workspaceId, configIds: todo.map((c) => c.id), force, ac: new AbortController(), states: new Map(todo.map((c) => [c.id, 'queued'])) };
      const queue = this.queues.get(s.workspaceId) ?? [];
      queue.push(job);
      this.queues.set(s.workspaceId, queue);
      const next = (this.tails.get(s.workspaceId) ?? Promise.resolve()).then(() => this.execute(job));
      const tail = next.catch(() => undefined);
      this.tails.set(s.workspaceId, tail);
      this.track(tail);
      this.emit(s.workspaceId, sessionId);
    }
    return this.get(sessionId);
  }

  /** Stops the session's base run (or takes it out of the queue). The copy it used is removed; no event is written. */
  async cancel(sessionId: string): Promise<void> {
    const s = this.deps.repos.sessions.require(sessionId);
    const queue = this.queues.get(s.workspaceId) ?? [];
    const queued = queue.find((j) => j.sessionId === sessionId);
    if (queued) {
      queued.ac.abort();
      this.queues.set(s.workspaceId, queue.filter((j) => j !== queued));
    }
    const active = this.active.get(s.workspaceId);
    if (active?.sessionId === sessionId) {
      active.ac.abort();
      await this.tails.get(s.workspaceId);
    }
    this.emit(s.workspaceId, sessionId);
  }

  private async execute(job: Job): Promise<void> {
    const queue = this.queues.get(job.workspaceId) ?? [];
    this.queues.set(job.workspaceId, queue.filter((j) => j !== job));
    if (job.ac.signal.aborted || this.disposed) return;
    this.active.set(job.workspaceId, job);
    let copy: Copy | null = null;
    try {
      const s = this.deps.repos.sessions.get(job.sessionId);
      if (!s?.worktreePath || !s.baseCommit || isTerminal(s.state)) return;
      const session = s as LiveSession;
      const root = this.root(job.workspaceId);
      const configs = this.configs(job.workspaceId).filter((c) => job.configIds.includes(c.id));
      for (const c of configs) job.states.set(c.id, 'setup');
      this.emit(job.workspaceId, job.sessionId);
      const wrapperFor = async (path: string) =>
        session.containment !== 'none' ? ((await this.deps.sandbox()?.wrapperFor({ ...session, worktreePath: path }, root)) ?? null) : null;
      const prepared = await this.acquire(job, session.baseCommit, root, wrapperFor);
      if ('failed' in prepared) {
        for (const c of configs) this.recordResult(job, c, root, session.baseCommit, { status: 'setup-failed', exitCode: prepared.failed.exitCode, runId: prepared.failed.runId, durationMs: 0, output: null });
        return;
      }
      copy = prepared.copy;
      const wrapper = await wrapperFor(copy.path);
      for (const c of configs) {
        if (job.ac.signal.aborted) throw new Cancelled();
        job.states.set(c.id, 'running');
        this.emit(job.workspaceId, job.sessionId);
        const rel = this.relCwd(c, root);
        const cwd = rel ? join(copy.path, rel) : copy.path;
        const started = Date.now();
        if (!(await stat(cwd).then((st) => st.isDirectory()).catch(() => false))) {
          this.recordResult(job, c, root, session.baseCommit, { status: 'not-found', exitCode: null, runId: null, durationMs: 0, output: null });
          job.states.delete(c.id);
          continue;
        }
        const timeout = AbortSignal.timeout(this.deps.checkTimeoutMs ?? CHECK_TIMEOUT_MS);
        const startedAt = new Date().toISOString();
        const res = await runArgv(c.command, { cwd, resolve: this.deps.resolveCommand, wrapper, signal: AbortSignal.any([job.ac.signal, timeout]) });
        if (job.ac.signal.aborted) throw new Cancelled();
        const output = res ? res.output : `${c.command[0]} was not found on the PATH.`;
        const status: BaselineStatus = !res ? 'not-found' : timeout.aborted ? 'timed-out' : 'ran';
        const run = this.deps.repos.runs.record(
          { runConfigId: c.id, sessionId: null, worktreePath: copy.path, command: c.command, startedAt, endedAt: new Date().toISOString(), exitCode: res?.code ?? null, output },
          job.workspaceId,
        );
        this.recordResult(job, c, root, session.baseCommit, {
          status,
          exitCode: status === 'ran' ? (res?.code ?? null) : null,
          runId: run.id,
          durationMs: Date.now() - started,
          // Paths are made relative to the copy's own root, so they compare with the session's.
          output: status === 'ran' ? { text: output, ctx: { cwd, root: copy.path } } : null,
        });
        job.states.delete(c.id);
      }
    } catch (err) {
      if (!(err instanceof Cancelled) && !job.ac.signal.aborted) {
        console.error('[host] baseline run failed', err);
      }
      // A cancelled run takes its copy with it: a half-run setup or a killed command may have left it in any state.
      if (copy) {
        await this.drop(job.workspaceId, copy);
        copy = null;
      }
    } finally {
      if (copy) this.release(job.workspaceId, copy);
      if (this.active.get(job.workspaceId) === job) this.active.delete(job.workspaceId);
      this.emit(job.workspaceId, job.sessionId);
    }
  }

  private recordResult(
    job: Job,
    config: RunConfig,
    root: string,
    baseCommit: string,
    r: { status: BaselineStatus; exitCode: number | null; runId: string | null; durationMs: number; output: { text: string; ctx: { cwd: string; root: string } } | null },
  ) {
    const { status, exitCode, runId, durationMs } = r;
    const { problems, cut } = r.output ? baselineProblems(r.output.text, r.output.ctx) : { problems: [], cut: false };
    this.deps.record(job.sessionId, {
      type: 'baseline.checked',
      configId: config.id,
      name: config.name.slice(0, 200),
      baseCommit,
      commandKey: this.key(config, root),
      status,
      exitCode,
      runId,
      problems,
      cut,
      durationMs: Math.max(0, Math.round(durationMs)),
    });
  }

  /** A ready copy of the base commit: reused when one exists, else created and set up (CN-02). */
  private async acquire(
    job: Job,
    commit: string,
    root: string,
    wrapperFor: (path: string) => Promise<Awaited<ReturnType<SandboxProvider['wrapperFor']>>>,
  ): Promise<{ copy: Copy } | { failed: { exitCode: number | null; runId: string | null } }> {
    const list = this.copies.get(job.workspaceId) ?? [];
    const found = list.find((c) => c.commit === commit && !c.busy && existsSync(c.path));
    if (found) {
      if (found.timer) clearTimeout(found.timer);
      found.timer = null;
      found.busy = true;
      return { copy: found };
    }
    // Make room first: at most two copies per workspace.
    for (const old of [...list].filter((c) => !c.busy).sort((a, b) => a.lastUsed - b.lastUsed).slice(0, Math.max(0, list.length - MAX_COPIES + 1))) await this.drop(job.workspaceId, old);
    // Short, for Windows path lengths: four characters of the workspace and eight of the commit.
    const path = join(this.deps.tmpRoot, `${job.workspaceId.replace(/[^A-Za-z0-9]/g, '').slice(0, 4)}${commit.slice(0, 8)}`);
    if (existsSync(path)) await removeWorktree(root, path);
    const copy: Copy = { commit, path, lastUsed: Date.now(), busy: true, timer: null };
    // CN-14: a warm spare when one is ready, else a new worktree.
    const warm = await this.borrowWarm(job.workspaceId, commit, path).catch(() => null);
    if (!warm) await git(['worktree', 'add', '--detach', path, commit], { cwd: root });
    this.copies.set(job.workspaceId, [...(this.copies.get(job.workspaceId) ?? []), copy]);
    try {
      const wrapper = await wrapperFor(path);
      const { config, error, exists } = await readWorkspaceConfig(root);
      if (error) {
        const run = this.deps.repos.runs.record(
          { runConfigId: null, sessionId: null, worktreePath: path, command: ['.ade/workspace.yaml'], startedAt: new Date().toISOString(), endedAt: new Date().toISOString(), exitCode: null, output: `.ade/workspace.yaml is invalid: ${error}` },
          job.workspaceId,
        );
        await this.drop(job.workspaceId, copy);
        return { failed: { exitCode: null, runId: run.id } };
      }
      if (exists) {
        if (config.copy.length) await copyFiles(root, path, config.copy);
        for (const raw of warm?.reused ? [] : config.setup) {
          const argv = toArgv(raw);
          if (!argv.length) continue;
          const startedAt = new Date().toISOString();
          const res = await runArgv(argv, { cwd: path, resolve: this.deps.resolveCommand, wrapper, signal: AbortSignal.any([job.ac.signal, AbortSignal.timeout(config.setupTimeoutSeconds * 1000)]) });
          if (job.ac.signal.aborted) throw new Cancelled();
          if (!res || res.code !== 0) {
            const run = this.deps.repos.runs.record(
              { runConfigId: null, sessionId: null, worktreePath: path, command: argv, startedAt, endedAt: new Date().toISOString(), exitCode: res?.code ?? null, output: res ? res.output : `${argv[0]} was not found on the PATH.` },
              job.workspaceId,
            );
            await this.drop(job.workspaceId, copy);
            return { failed: { exitCode: res?.code ?? null, runId: run.id } };
          }
        }
      }
      return { copy };
    } catch (err) {
      await this.drop(job.workspaceId, copy);
      throw err;
    }
  }

  /** Done with a copy for now: it is removed after 30 minutes without use. */
  private release(workspaceId: string, copy: Copy) {
    copy.busy = false;
    copy.lastUsed = Date.now();
    if (copy.timer) clearTimeout(copy.timer);
    copy.timer = setTimeout(() => this.track(this.drop(workspaceId, copy)), this.deps.keepMs ?? KEEP_MS);
    copy.timer.unref?.();
  }

  private async drop(workspaceId: string, copy: Copy) {
    if (copy.timer) clearTimeout(copy.timer);
    copy.timer = null;
    this.copies.set(workspaceId, (this.copies.get(workspaceId) ?? []).filter((c) => c !== copy));
    const ws = this.deps.repos.workspaces.get(workspaceId);
    if (ws) await removeWorktree(ws.rootPath, copy.path);
    else await rm(copy.path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined);
  }

  /** "Run again here": the one check in the session's worktree. A pass marks the failing result as unstable. */
  async rerunHere(sessionId: string, configId: string): Promise<BaselineView> {
    const s = this.live(sessionId);
    const config = this.configs(s.workspaceId).find((c) => c.id === configId);
    if (!config) throw new RpcError('not_found', 'That check is no longer chosen.');
    const before = this.here(sessionId, configId);
    const root = this.root(s.workspaceId);
    const rel = this.relCwd(config, root);
    const cwd = rel ? join(s.worktreePath, rel) : s.worktreePath;
    const wrapper = s.containment !== 'none' ? ((await this.deps.sandbox()?.wrapperFor(s, root)) ?? null) : null;
    const startedAt = new Date().toISOString();
    const res = (await runArgv(config.command, { cwd, resolve: this.deps.resolveCommand, wrapper, signal: AbortSignal.timeout(this.deps.checkTimeoutMs ?? CHECK_TIMEOUT_MS) })) ?? {
      code: null,
      output: `${config.command[0]} was not found on the PATH.`,
    };
    const finishedAt = new Date().toISOString();
    const run = this.deps.repos.runs.record(
      { runConfigId: config.id, sessionId, worktreePath: s.worktreePath, command: config.command, startedAt, endedAt: finishedAt, exitCode: res.code, output: res.output },
      s.workspaceId,
    );
    this.deps.record(sessionId, { type: 'run.finished', runId: run.id, exitCode: res.code });
    const key = `${sessionId}:${configId}`;
    if (res.code === 0 && before && before.exitCode !== 0) this.unstable.set(key, before.runId);
    else if (res.code !== 0) {
      this.reruns.set(key, { exitCode: res.code, runId: run.id, finishedAt });
      this.unstable.delete(key);
    }
    this.emit(s.workspaceId, sessionId);
    return this.get(sessionId);
  }

  // ------------------------------------------------------------------ lifecycle

  /** Copies left by a run that ADE quit during are removed at start-up; no event was written for them. */
  async recover(): Promise<void> {
    const names = await readdir(this.deps.tmpRoot).catch(() => [] as string[]);
    for (const name of names) await rm(join(this.deps.tmpRoot, name), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined);
    if (!names.length) return;
    for (const ws of this.deps.repos.workspaces.list()) await forgetWorktrees(ws.rootPath, [this.deps.tmpRoot]);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    for (const q of this.queues.values()) for (const j of q) j.ac.abort();
    for (const j of this.active.values()) j.ac.abort();
    await Promise.all([...this.pending]);
    for (const [workspaceId, list] of [...this.copies]) for (const c of [...list]) await this.drop(workspaceId, c);
  }
}

/**
 * Removes a temporary worktree. On Windows a just-killed process can still hold a file for a moment, so a failed
 * `git worktree remove` falls back to deleting the folder with retries, then Git forgets that worktree.
 */
export async function removeWorktree(root: string, path: string): Promise<void> {
  try {
    await git(['worktree', 'remove', '--force', path], { cwd: root });
  } catch {
    await rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined);
    await forgetWorktrees(root, [path]);
  }
}
