import { existsSync } from 'node:fs';
import { readdir, rm, stat } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import {
  RpcError,
  TURN_SEARCH_LIMITS,
  TurnSearchSettings,
  turnSearchSettingsKey,
  type BaselineProblem,
  type PromptBlock,
  type RunConfig,
  type Session,
  type SessionEventOf,
  type TurnCard,
  type TurnPoint,
  type TurnProbe,
  type TurnSearchView,
} from '@ade/contracts';
import { changedFiles, copyFiles, forgetWorktrees, git, snapshot } from '@ade/git';
import {
  baselineProblems,
  estimateTurnSearch,
  foldTurnSearch,
  isTerminal,
  keptProblems,
  lockfileEcosystem,
  manifestEcosystem,
  nextTurnProbe,
  turnPoints,
  turnTargets,
  turnTellAgentPrompt,
} from '@ade/session-core';
import { commandKey } from '@ade/shell-integration/problems';
import { removeWorktree } from './baseline.ts';
import type { EventBus } from './bus.ts';
import type { ChecksService } from './checks.ts';
import type { Repositories } from './repositories.ts';
import { runArgv, type ResolveCommand } from './run-command.ts';
import type { SandboxProvider } from './session-service.ts';
import { readWorkspaceConfig, toArgv } from './workspace-config.ts';

const KEEP_MS = 30 * 60_000;
const CHECK_TIMEOUT_MS = 15 * 60_000;
/** How far back a workspace's probe and base events are read for reuse. */
const REUSE_WINDOW = 2000;
const UNSUPPORTED = 'Not supported: this session has no turn checkpoints.';

type ProbedEvent = SessionEventOf<'turnsearch.probed'>;
type FinishedEvent = SessionEventOf<'turnsearch.finished'>;
type BaselineEvent = SessionEventOf<'baseline.checked'>;
type NewProbed = Omit<ProbedEvent, 'sessionId' | 'seq' | 'ts'>;
type NewFinished = Omit<FinishedEvent, 'sessionId' | 'seq' | 'ts'>;

export interface TurnSearchDeps {
  repos: Repositories;
  bus: EventBus;
  checks: ChecksService;
  /** `SessionService.record`: stores and publishes an event. */
  record(sessionId: string, event: NewProbed | NewFinished): unknown;
  resolveCommand: ResolveCommand;
  sandbox: () => SandboxProvider | null;
  /** Temporary detached worktrees of the probed checkpoints live here (`<userData>/turn-search-tmp`). */
  tmpRoot: string;
  keepMs?: number;
  checkTimeoutMs?: number;
}

interface Job {
  sessionId: string;
  workspaceId: string;
  configId: string;
  ac: AbortController;
  running: boolean;
  runningPoint: number | null;
  runsDone: number;
  expectedRuns: number;
}

interface Copy {
  path: string;
  /** The commit checked out, or null while it is being prepared. */
  commit: string | null;
  timer: ReturnType<typeof setTimeout> | null;
}

class Cancelled extends Error {
  constructor() {
    super('cancelled');
  }
}

const jobKey = (sessionId: string, configId: string) => `${sessionId}:${configId}`;
const promptText = (content: PromptBlock[]) =>
  content
    .filter((b): b is Extract<PromptBlock, { type: 'text' }> => b.type === 'text')
    .map((b) => b.text)
    .join('\n');

/**
 * RV-21 Find the turn. Runs one check (RV-10) on a session's turn checkpoints in a temporary detached worktree
 * outside the repository (`<userData>/turn-search-tmp/<id>`), with the workspace setup (CN-02) and the session's
 * sandbox, choosing the points by halving (`nextTurnProbe`), and records each run as a `turnsearch.probed` event and
 * each finished search as `turnsearch.finished`. Probes are reused by commit and command key, also by later searches;
 * the base commit's result comes from Baseline's `baseline.checked` when there is one. The session's worktree,
 * branch and checkpoint refs are only read. One search per workspace at a time; the copy is kept for 30 minutes after
 * its last use and removed at once after a cancel or a failure. The worktree code is copied from `BaselineService`.
 */
export class TurnSearchService {
  private readonly queues = new Map<string, Job[]>();
  private readonly active = new Map<string, Job>();
  private readonly tails = new Map<string, Promise<void>>();
  private readonly copies = new Map<string, Copy>();
  private readonly pending = new Set<Promise<unknown>>();
  private readonly trees = new Map<string, string | null>();
  /** Searches that ended without placing anything, with the sentence and the newest commit they saw. */
  private readonly notes = new Map<string, { note: string; head: string }>();
  private readonly cancelled = new Set<string>();
  private disposed = false;

  constructor(private readonly deps: TurnSearchDeps) {}

  /** CN-14: a warm spare worktree for the copy, when one is ready; set by the composition root. */
  borrowWarm: (workspaceId: string, commit: string, path: string) => Promise<{ reused: boolean } | null> = async () => null;

  // ------------------------------------------------------------------ settings

  settings(workspaceId: string): TurnSearchSettings {
    const parsed = TurnSearchSettings.safeParse(this.deps.repos.settings.raw(turnSearchSettingsKey(workspaceId)) ?? {});
    return parsed.success ? parsed.data : { twice: false };
  }

  saveSettings(workspaceId: string, settings: TurnSearchSettings): TurnSearchSettings {
    this.deps.repos.settings.set(turnSearchSettingsKey(workspaceId), settings);
    return settings;
  }

  // ------------------------------------------------------------------ reading

  private root(workspaceId: string): string {
    const ws = this.deps.repos.workspaces.get(workspaceId);
    if (!ws) throw new RpcError('not_found', 'Unknown workspace');
    return ws.rootPath;
  }

  private config(workspaceId: string, configId: string): RunConfig {
    const config = this.deps.repos.runs.configs(workspaceId).find((c) => c.id === configId);
    if (!config) throw new RpcError('not_found', 'That run configuration no longer exists.');
    return config;
  }

  /** The configuration's folder relative to the repository ('' for the root), as ChecksService places it. */
  private relCwd(config: RunConfig, root: string): string {
    const rel = isAbsolute(config.cwd) ? relative(root, config.cwd) : config.cwd;
    return rel && !rel.startsWith('..') && rel !== '.' ? rel : '';
  }

  /** The same key as Baseline's, so a base result is shared. */
  private key(config: RunConfig, root: string): string {
    const rel = this.relCwd(config, root).replace(/\\/g, '/');
    return commandKey(`${config.command.join(' ')}${rel ? ` @ ${rel}` : ''}`);
  }

  /** Trees of commits, read once each with `git cat-file --batch-check` (commits never change). */
  private async loadTrees(root: string, commits: string[]): Promise<void> {
    const todo = [...new Set(commits)].filter((c) => !this.trees.has(c));
    if (!todo.length) return;
    const out = await git(['cat-file', '--batch-check'], { cwd: root, input: todo.map((c) => `${c}^{tree}\n`).join('') }).catch(() => '');
    const lines = out.split(/\r?\n/);
    todo.forEach((c, i) => {
      const m = /^([0-9a-f]{40,64}) tree /.exec(lines[i] ?? '');
      this.trees.set(c, m ? m[1]! : null);
    });
  }

  private async points(session: Session): Promise<TurnPoint[]> {
    if (!session.baseCommit) return [];
    const turns = this.deps.repos.turns.list(session.id);
    const root = this.root(session.workspaceId);
    await this.loadTrees(root, [session.baseCommit, ...turns.flatMap((t) => [t.startCheckpoint, t.endCheckpoint]).filter((c): c is string => !!c)]);
    return turnPoints(turns, session.baseCommit, (c) => this.trees.get(c) ?? null);
  }

  /** Stored probes for this command, newest per commit. */
  private stored(workspaceId: string, key: string): Map<string, ProbedEvent> {
    const out = new Map<string, ProbedEvent>();
    for (const e of this.deps.repos.events.forWorkspace(workspaceId, ['turnsearch.probed'], REUSE_WINDOW)) {
      if (e.type === 'turnsearch.probed' && e.commandKey === key) out.set(e.commit, e);
    }
    return out;
  }

  /** Baseline's newest run at the base commit with the same command, as a probe of point 0. */
  private baseProbe(workspaceId: string, baseCommit: string, key: string): TurnProbe | null {
    const runs = this.deps.repos.events
      .forWorkspace(workspaceId, ['baseline.checked'], REUSE_WINDOW)
      .filter((e): e is BaselineEvent => e.type === 'baseline.checked' && e.baseCommit === baseCommit && e.commandKey === key);
    const b = runs[runs.length - 1];
    if (!b) return null;
    const kept = keptProblems(b.problems, []);
    const reasons: Record<string, string> = {
      'setup-failed': `setup failed${b.exitCode === null ? '' : ` (exit ${b.exitCode})`}`,
      'not-found': 'the command or its folder is not there',
      'timed-out': 'took longer than 15 minutes',
      cancelled: 'the run was cancelled',
    };
    return {
      pointIndex: 0,
      commit: baseCommit,
      status: b.status === 'ran' ? 'ran' : 'could-not-run',
      reason: b.status === 'ran' ? null : (reasons[b.status] ?? 'it did not finish'),
      exitCode: b.status === 'ran' ? b.exitCode : null,
      problems: kept.problems,
      cut: kept.cut || b.cut,
      durationMs: b.durationMs,
      runs: 1,
      steady: true,
      flaky: [],
    };
  }

  /** The probes the search can use, by point. With `runs` 2, a stored single run is not reused. */
  private probes(session: Session, points: TurnPoint[], key: string, runs: 1 | 2): Map<number, TurnProbe> {
    const stored = this.stored(session.workspaceId, key);
    const out = new Map<number, TurnProbe>();
    for (const p of points) {
      const s = stored.get(p.commit);
      if (s && s.runs >= runs) {
        const { type: _t, configId: _c, commandKey: _k, sessionId: _s, seq: _q, ts: _ts, ...probe } = s;
        out.set(p.index, { ...probe, pointIndex: p.index });
      } else if (p.index === 0 && runs === 1) {
        const base = this.baseProbe(session.workspaceId, p.commit, key);
        if (base) out.set(0, base);
      }
    }
    return out;
  }

  private lastRun(sessionId: string, configId: string) {
    return (
      this.deps.repos.db.get<{ id: string; exit_code: number | null; started_at: string; ended_at: string | null }>(
        'SELECT id, exit_code, started_at, ended_at FROM runs WHERE session_id = ? AND run_config_id = ? ORDER BY started_at DESC LIMIT 1',
        sessionId,
        configId,
      ) ?? null
    );
  }

  private output(runId: string): string {
    return this.deps.repos.db.get<{ output: string | null }>('SELECT output FROM runs WHERE id = ?', runId)?.output ?? '';
  }

  private finished(sessionId: string, configId: string): FinishedEvent | null {
    const list = this.deps.repos.events.listOfTypes(sessionId, ['turnsearch.finished']).filter((e): e is FinishedEvent => e.type === 'turnsearch.finished' && e.configId === configId);
    return list[list.length - 1] ?? null;
  }

  private jobFor(sessionId: string, configId: string, workspaceId: string): Job | null {
    const a = this.active.get(workspaceId);
    if (a && a.sessionId === sessionId && a.configId === configId) return a;
    return this.queues.get(workspaceId)?.find((j) => j.sessionId === sessionId && j.configId === configId) ?? null;
  }

  async get(sessionId: string, configId: string): Promise<TurnSearchView> {
    const session = this.deps.repos.sessions.require(sessionId);
    const config = this.config(session.workspaceId, configId);
    const root = this.root(session.workspaceId);
    const key = this.key(config, root);
    const turnCount = this.deps.repos.turns.list(sessionId).length;
    const readOnly = isTerminal(session.state) || !session.worktreePath;
    const last = this.lastRun(sessionId, configId);
    const lastMs = last?.ended_at ? Math.max(0, Date.parse(last.ended_at) - Date.parse(last.started_at)) : null;
    const empty: TurnSearchView = {
      sessionId,
      configId,
      state: 'unsupported',
      points: [],
      probes: [],
      placements: [],
      expectedRuns: 0,
      expectedMs: null,
      lastMs,
      runningPoint: null,
      runsDone: 0,
      notFollowed: 0,
      command: config.command.join(' ').slice(0, 500),
      turnCount,
      note: UNSUPPORTED,
      readOnly,
    };
    if (session.inPlace || !session.baseCommit) return empty;
    const points = await this.points(session);
    if (points.length < 2) {
      const any = this.deps.repos.turns.list(sessionId).some((t) => t.endCheckpoint);
      return any ? { ...empty, state: 'idle', note: null, points } : empty;
    }
    const twice = this.settings(session.workspaceId).twice;
    const probes = this.probes(session, points, key, twice ? 2 : 1);
    const head = points[points.length - 1]!.commit;
    const job = this.jobFor(sessionId, configId, session.workspaceId);
    const newestKnown = probes.has(points.length - 1) || (!!last && this.hereFresh(last, sessionId, points));
    const expectedRuns = job ? job.expectedRuns : estimateTurnSearch(points.length, newestKnown);
    const view: TurnSearchView = {
      ...empty,
      state: 'idle',
      note: null,
      points,
      probes: [...probes.values()].sort((a, b) => a.pointIndex - b.pointIndex),
      expectedRuns,
      expectedMs: lastMs === null ? null : expectedRuns * lastMs * (twice ? 2 : 1),
    };
    const newest = probes.get(points.length - 1);
    const followed = newest && newest.status === 'ran' && newest.exitCode !== 0 ? turnTargets(newest) : null;
    const k = jobKey(sessionId, configId);
    if (job) {
      return {
        ...view,
        state: job.running ? 'running' : 'queued',
        runningPoint: job.runningPoint,
        runsDone: job.runsDone,
        placements: followed ? foldTurnSearch(points, probes, followed.targets) : [],
        notFollowed: followed?.notFollowed ?? 0,
      };
    }
    const note = this.notes.get(k);
    if (note) return { ...view, state: note.head === head ? 'finished' : 'stale', note: note.head === head ? note.note : 'The session has moved on since. Search again' };
    const done = this.finished(sessionId, configId);
    if (done) {
      const fresh = done.headCommit === head;
      return {
        ...view,
        state: fresh ? 'finished' : 'stale',
        placements: done.placements,
        notFollowed: followed?.notFollowed ?? 0,
        note: fresh ? null : 'The session has moved on since. Search again',
      };
    }
    const own = this.deps.repos.events.listOfTypes(sessionId, ['turnsearch.probed']).some((e) => e.type === 'turnsearch.probed' && e.configId === configId);
    if (this.cancelled.has(k) || own) {
      return { ...view, state: 'cancelled', placements: followed ? foldTurnSearch(points, probes, followed.targets) : [], notFollowed: followed?.notFollowed ?? 0 };
    }
    return view;
  }

  /** The session's last run of the check is newer than the newest checkpoint (the worktree is compared when starting). */
  private hereFresh(last: { started_at: string }, sessionId: string, points: TurnPoint[]): boolean {
    const newest = points[points.length - 1]!;
    if (newest.turnIndex === null) return false;
    const turn = this.deps.repos.turns.byIndex(sessionId, newest.turnIndex);
    return !!turn?.endedAt && last.started_at >= turn.endedAt;
  }

  /** What the panel shows for a placed failure: the turn's words, the files it changed and the point before it. */
  async card(sessionId: string, configId: string, placement: number): Promise<TurnCard> {
    const { point, previous, group } = await this.placed(sessionId, configId, placement);
    const session = this.deps.repos.sessions.require(sessionId);
    const root = this.root(session.workspaceId);
    const changed = (await changedFiles(root, previous.commit, point.commit).catch(() => [])).map((c) => c.path);
    const named = new Set(group.map((p) => p.target?.path).filter((p): p is string => !!p));
    const words = point.kind === 'turn-end' ? this.turnWords(sessionId, point.turnIndex!) : { prompt: '', closing: '' };
    return {
      turnIndex: point.turnIndex!,
      kind: point.kind === 'user-edit' ? 'user-edit' : 'turn',
      prompt: words.prompt.slice(0, TURN_SEARCH_LIMITS.text),
      closing: words.closing.slice(0, TURN_SEARCH_LIMITS.text),
      namedFiles: changed.filter((p) => named.has(p)).slice(0, TURN_SEARCH_LIMITS.files),
      otherFiles: changed.filter((p) => !named.has(p)).slice(0, TURN_SEARCH_LIMITS.files),
      previousCommit: previous.commit,
      canUndo: point.kind === 'turn-end' && !!this.deps.repos.turns.byIndex(sessionId, point.turnIndex!)?.startCheckpoint,
    };
  }

  /** Tell the agent: the drafted message; nothing is sent from here. */
  async prompt(sessionId: string, configId: string, placement: number): Promise<{ text: string }> {
    const { point, previous, group } = await this.placed(sessionId, configId, placement);
    const session = this.deps.repos.sessions.require(sessionId);
    const config = this.config(session.workspaceId, configId);
    const words = point.kind === 'turn-end' ? this.turnWords(sessionId, point.turnIndex!) : { prompt: '', closing: '' };
    return {
      text: turnTellAgentPrompt({
        name: config.name,
        command: config.command.join(' '),
        targets: group.map((p) => p.target),
        point,
        previous,
        prompt: words.prompt.slice(0, TURN_SEARCH_LIMITS.text),
      }),
    };
  }

  private async placed(sessionId: string, configId: string, placement: number) {
    const view = await this.get(sessionId, configId);
    const p = view.placements[placement];
    if (!p || (p.kind !== 'turn' && p.kind !== 'user-edit') || p.pointIndex === null) throw new RpcError('not_found', 'That failure is not placed in a turn.');
    const point = view.points[p.pointIndex];
    const previous = view.points[p.pointIndex - 1];
    if (!point || !previous || point.turnIndex === null) throw new RpcError('not_found', 'The session has moved on since. Search again');
    const group = view.placements.filter((q) => q.kind === p.kind && q.pointIndex === p.pointIndex);
    return { view, point, previous, group };
  }

  /** A turn's first prompt and the agent's last message in it, from the event log. */
  private turnWords(sessionId: string, turnIndex: number): { prompt: string; closing: string } {
    let lastUser = '';
    let current: number | null = null;
    let prompt = '';
    let closing = '';
    for (const e of this.deps.repos.events.listOfTypes(sessionId, ['user.message', 'turn.started', 'turn.ended', 'agent.message'])) {
      if (e.type === 'user.message') lastUser = promptText(e.content);
      else if (e.type === 'turn.started') {
        current = e.index;
        if (e.index === turnIndex) prompt = lastUser;
      } else if (e.type === 'turn.ended') current = null;
      else if (e.type === 'agent.message' && current === turnIndex && !e.parentToolCallId) closing = e.text;
    }
    return { prompt: prompt.trim(), closing: closing.trim() };
  }

  // ------------------------------------------------------------------ running

  private emit(sessionId: string, configId: string) {
    if (!this.disposed) this.deps.bus.emit('turnSearch.changed', { sessionId, configId });
  }

  private track(work: Promise<unknown>) {
    const p = work.catch(() => undefined).finally(() => this.pending.delete(p));
    this.pending.add(p);
  }

  /** Queues a search (or continues a cancelled one, reusing its probes). Returns at once. */
  async start(sessionId: string, configId: string): Promise<TurnSearchView> {
    const s = this.deps.repos.sessions.require(sessionId);
    if (this.disposed) throw new RpcError('busy', 'ADE is closing.');
    if (isTerminal(s.state)) throw new RpcError('session_ended', 'This session has ended.');
    if (s.inPlace || !s.baseCommit) throw new RpcError('unsupported', UNSUPPORTED);
    this.config(s.workspaceId, configId);
    if (this.jobFor(sessionId, configId, s.workspaceId)) throw new RpcError('busy', 'The turn is already being found for this check.');
    const points = await this.points(s);
    if (points.length < 2) throw new RpcError('unsupported', 'This session has fewer than two checkpoints to search.');
    const before = await this.get(sessionId, configId);
    const k = jobKey(sessionId, configId);
    this.notes.delete(k);
    this.cancelled.delete(k);
    const job: Job = { sessionId, workspaceId: s.workspaceId, configId, ac: new AbortController(), running: false, runningPoint: null, runsDone: 0, expectedRuns: before.expectedRuns };
    const queue = this.queues.get(s.workspaceId) ?? [];
    queue.push(job);
    this.queues.set(s.workspaceId, queue);
    const next = (this.tails.get(s.workspaceId) ?? Promise.resolve()).then(() => this.execute(job));
    const tail = next.catch(() => undefined);
    this.tails.set(s.workspaceId, tail);
    this.track(tail);
    this.emit(sessionId, configId);
    return this.get(sessionId, configId);
  }

  /** Stops the running probe (its process tree is killed) and keeps every probe already recorded. */
  async cancel(sessionId: string, configId: string): Promise<void> {
    const s = this.deps.repos.sessions.require(sessionId);
    const k = jobKey(sessionId, configId);
    const queue = this.queues.get(s.workspaceId) ?? [];
    const queued = queue.find((j) => j.sessionId === sessionId && j.configId === configId);
    if (queued) {
      queued.ac.abort();
      this.queues.set(s.workspaceId, queue.filter((j) => j !== queued));
      this.cancelled.add(k);
    }
    const active = this.active.get(s.workspaceId);
    if (active && active.sessionId === sessionId && active.configId === configId) {
      active.ac.abort();
      this.cancelled.add(k);
      await this.tails.get(s.workspaceId);
    }
    this.emit(sessionId, configId);
  }

  private async execute(job: Job): Promise<void> {
    const queue = this.queues.get(job.workspaceId) ?? [];
    this.queues.set(job.workspaceId, queue.filter((j) => j !== job));
    if (job.ac.signal.aborted || this.disposed) return;
    this.active.set(job.workspaceId, job);
    job.running = true;
    this.emit(job.sessionId, job.configId);
    let failed = false;
    try {
      const session = this.deps.repos.sessions.get(job.sessionId);
      if (!session?.baseCommit || isTerminal(session.state)) return;
      const root = this.root(job.workspaceId);
      const config = this.config(job.workspaceId, job.configId);
      const key = this.key(config, root);
      const twice = this.settings(job.workspaceId).twice;
      const runs: 1 | 2 = twice ? 2 : 1;
      const points = await this.points(session);
      const n = points.length;
      if (n < 2) return;
      const probes = this.probes(session, points, key, runs);
      const run = new Runner(this, job, session, config, root, runs);

      // The newest point: the session's own last run when it is newer and the worktree is the same, else a probe.
      if (!probes.has(n - 1)) {
        const here = runs === 1 ? await this.hereProbe(session, config, root, points) : null;
        const probe = here ?? (await run.probe(points[n - 1]!, []));
        this.recordProbe(job, key, probe);
        probes.set(n - 1, probe);
      }
      const newest = probes.get(n - 1)!;
      const head = points[n - 1]!.commit;
      if (newest.status !== 'ran') {
        this.notes.set(jobKey(job.sessionId, job.configId), { note: `Could not run at the last checkpoint: ${newest.reason ?? 'it did not finish'}.`, head });
        return;
      }
      if (newest.exitCode === 0) {
        this.notes.set(jobKey(job.sessionId, job.configId), { note: 'It passes at the last checkpoint. Run the check again.', head });
        return;
      }
      const { targets } = turnTargets(newest);
      for (;;) {
        const next = nextTurnProbe(n, probes, targets);
        if (next === null) break;
        if (job.ac.signal.aborted) throw new Cancelled();
        job.runningPoint = next;
        this.emit(job.sessionId, job.configId);
        const probe = await run.probe(points[next]!, targets);
        if (job.ac.signal.aborted) throw new Cancelled();
        this.recordProbe(job, key, probe);
        probes.set(next, probe);
        job.runsDone++;
      }
      job.runningPoint = null;
      this.deps.record(job.sessionId, { type: 'turnsearch.finished', configId: job.configId, commandKey: key, headCommit: head, placements: foldTurnSearch(points, probes, targets) });
    } catch (err) {
      failed = true;
      if (!(err instanceof Cancelled) && !job.ac.signal.aborted) {
        console.error('[host] turn search failed', err);
        this.notes.set(jobKey(job.sessionId, job.configId), { note: `The search stopped: ${err instanceof Error ? err.message.slice(0, 200) : 'an error'}.`, head: '' });
      }
    } finally {
      // A cancelled or failed search takes its copy with it: a killed setup or check may have left it in any state.
      const copy = this.copies.get(job.workspaceId);
      if (copy) {
        if (failed) await this.drop(job.workspaceId);
        else this.release(job.workspaceId, copy);
      }
      if (this.active.get(job.workspaceId) === job) this.active.delete(job.workspaceId);
      this.emit(job.sessionId, job.configId);
    }
  }

  private recordProbe(job: Job, key: string, probe: TurnProbe) {
    this.deps.record(job.sessionId, { ...probe, type: 'turnsearch.probed', configId: job.configId, commandKey: key });
  }

  /**
   * The session's last run of the check as the newest point's probe, when it started after the newest checkpoint and
   * the worktree still has that checkpoint's tree. The snapshot writes objects only; no ref, index or file changes.
   */
  private async hereProbe(session: Session, config: RunConfig, root: string, points: TurnPoint[]): Promise<TurnProbe | null> {
    const last = this.lastRun(session.id, config.id);
    if (!last?.ended_at || !session.worktreePath || !this.hereFresh(last, session.id, points)) return null;
    const newest = points[points.length - 1]!;
    const now = await snapshot(session.worktreePath, null, 'ADE turn search', false).catch(() => null);
    if (!now) return null;
    await this.loadTrees(root, [now]);
    if (this.trees.get(now) !== this.trees.get(newest.commit)) return null;
    const rel = this.relCwd(config, root);
    const parsed = baselineProblems(this.output(last.id), { cwd: rel ? join(session.worktreePath, rel) : session.worktreePath, root: session.worktreePath });
    const kept = keptProblems(parsed.problems, turnTargets({ problems: parsed.problems, exitCode: last.exit_code }).targets);
    return {
      pointIndex: newest.index,
      commit: newest.commit,
      status: 'ran',
      reason: null,
      exitCode: last.exit_code,
      problems: kept.problems,
      cut: kept.cut || parsed.cut,
      durationMs: Math.max(0, Date.parse(last.ended_at) - Date.parse(last.started_at)),
      runs: 1,
      steady: true,
      flaky: [],
    };
  }

  // ------------------------------------------------------------------ the copy

  /** The workspace's search copy at `commit`: created on first use, else checked out there and cleaned. */
  async checkout(workspaceId: string, root: string, commit: string): Promise<{ path: string; created: boolean; previous: string | null; setupReused?: boolean }> {
    const copy = this.copies.get(workspaceId);
    if (copy && existsSync(copy.path)) {
      if (copy.timer) clearTimeout(copy.timer);
      copy.timer = null;
      const previous = copy.commit;
      copy.commit = null;
      await git(['checkout', '--detach', '--force', commit], { cwd: copy.path });
      // Untracked files of the previous point go; ignored ones (installed packages, caches) stay for the next run.
      await git(['clean', '-fdq'], { cwd: copy.path });
      copy.commit = commit;
      return { path: copy.path, created: false, previous };
    }
    if (copy) await this.drop(workspaceId);
    const id = `${workspaceId.replace(/[^A-Za-z0-9]/g, '').slice(0, 4)}${Math.random().toString(36).slice(2, 8)}`;
    const path = join(this.deps.tmpRoot, id);
    const fresh: Copy = { path, commit: null, timer: null };
    this.copies.set(workspaceId, fresh);
    const warm = await this.borrowWarm(workspaceId, commit, path).catch(() => null);
    if (!warm) await git(['worktree', 'add', '--detach', path, commit], { cwd: root });
    fresh.commit = commit;
    return { path, created: true, previous: null, setupReused: warm?.reused === true };
  }

  /** Done for now: the copy is removed after 30 minutes without use. */
  private release(workspaceId: string, copy: Copy) {
    if (copy.timer) clearTimeout(copy.timer);
    copy.timer = setTimeout(() => this.track(this.drop(workspaceId)), this.deps.keepMs ?? KEEP_MS);
    copy.timer.unref?.();
  }

  private async drop(workspaceId: string) {
    const copy = this.copies.get(workspaceId);
    if (!copy) return;
    if (copy.timer) clearTimeout(copy.timer);
    this.copies.delete(workspaceId);
    const ws = this.deps.repos.workspaces.get(workspaceId);
    if (ws) await removeWorktree(ws.rootPath, copy.path);
    else await rm(copy.path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined);
  }

  /** For the runner: the session's sandbox wrapper for a path, or null. */
  async wrapperFor(session: Session, path: string, root: string) {
    return session.containment !== 'none' ? ((await this.deps.sandbox()?.wrapperFor({ ...session, worktreePath: path }, root)) ?? null) : null;
  }

  recordRun(workspaceId: string, row: Parameters<Repositories['runs']['record']>[0]) {
    return this.deps.repos.runs.record(row, workspaceId);
  }

  get resolveCommand() {
    return this.deps.resolveCommand;
  }

  get timeoutMs() {
    return this.deps.checkTimeoutMs ?? CHECK_TIMEOUT_MS;
  }

  // ------------------------------------------------------------------ lifecycle

  /** Copies left by a search that ADE quit during are removed at start-up. */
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
    for (const workspaceId of [...this.copies.keys()]) await this.drop(workspaceId);
  }
}

/** Is a changed path a dependency manifest or lock file (RV-18's lists)? Then setup runs again. */
const isDependencyFile = (path: string) => manifestEcosystem(path) !== null || lockfileEcosystem(path) !== null;

/** One search's probes: the copy, setup when needed, the check (once or twice), and the parsed result. */
class Runner {
  private setupDone = false;
  private lastCommit: string | null = null;

  constructor(
    private readonly svc: TurnSearchService,
    private readonly job: Job,
    private readonly session: Session,
    private readonly config: RunConfig,
    private readonly root: string,
    private readonly runs: 1 | 2,
  ) {}

  private signal(extra?: AbortSignal) {
    return extra ? AbortSignal.any([this.job.ac.signal, extra]) : this.job.ac.signal;
  }

  private couldNot(point: TurnPoint, reason: string, durationMs = 0): TurnProbe {
    return { pointIndex: point.index, commit: point.commit, status: 'could-not-run', reason, exitCode: null, problems: [], cut: false, durationMs, runs: this.runs, steady: true, flaky: [] };
  }

  async probe(point: TurnPoint, targets: readonly (BaselineProblem | null)[]): Promise<TurnProbe> {
    const started = Date.now();
    const { path, created, previous, setupReused } = await this.svc.checkout(this.job.workspaceId, this.root, point.commit);
    if (this.job.ac.signal.aborted) throw new Cancelled();
    const from = this.lastCommit ?? previous;
    this.lastCommit = point.commit;
    let needSetup = created || !this.setupDone;
    if (!needSetup && from) {
      const changed = await changedFiles(this.root, from, point.commit).catch(() => null);
      needSetup = !changed || changed.some((c) => isDependencyFile(c.path) || (c.oldPath ? isDependencyFile(c.oldPath) : false));
    }
    const wrapper = await this.svc.wrapperFor(this.session, path, this.root);
    if (needSetup) {
      this.setupDone = false;
      const failure = await this.setup(path, wrapper, created && setupReused === true);
      if (failure) return this.couldNot(point, failure, Date.now() - started);
      this.setupDone = true;
    }
    const rel = (() => {
      const r = isAbsolute(this.config.cwd) ? relative(this.root, this.config.cwd) : this.config.cwd;
      return r && !r.startsWith('..') && r !== '.' ? r : '';
    })();
    const cwd = rel ? join(path, rel) : path;
    if (!(await stat(cwd).then((st) => st.isDirectory()).catch(() => false))) return this.couldNot(point, `the folder ${rel.replace(/\\/g, '/')} is not there at this point`);
    const first = await this.once(path, cwd, wrapper);
    if ('reason' in first) return this.couldNot(point, first.reason, Date.now() - started);
    let flaky: string[] = [];
    if (this.runs === 2) {
      const second = await this.once(path, cwd, wrapper);
      if ('reason' in second) return this.couldNot(point, second.reason, Date.now() - started);
      const a = new Set(first.problems.map((p) => p.fingerprint));
      const b = new Set(second.problems.map((p) => p.fingerprint));
      flaky = [...a, ...b].filter((f) => a.has(f) !== b.has(f));
      if ((first.code === 0) !== (second.code === 0)) flaky.push('#exit');
      flaky = [...new Set(flaky)].slice(0, TURN_SEARCH_LIMITS.problems);
    }
    const kept = keptProblems(first.problems, targets);
    return {
      pointIndex: point.index,
      commit: point.commit,
      status: 'ran',
      reason: null,
      exitCode: first.code,
      problems: kept.problems,
      cut: kept.cut || first.cut,
      durationMs: Math.max(0, Date.now() - started),
      runs: this.runs,
      steady: flaky.length === 0,
      flaky,
    };
  }

  private async once(path: string, cwd: string, wrapper: Awaited<ReturnType<TurnSearchService['wrapperFor']>>): Promise<{ code: number | null; problems: BaselineProblem[]; cut: boolean } | { reason: string }> {
    const timeout = AbortSignal.timeout(this.svc.timeoutMs);
    const startedAt = new Date().toISOString();
    const res = await runArgv(this.config.command, { cwd, resolve: this.svc.resolveCommand, wrapper, signal: this.signal(timeout) });
    if (this.job.ac.signal.aborted) throw new Cancelled();
    const output = res ? res.output : `${this.config.command[0]} was not found on the PATH.`;
    this.svc.recordRun(this.job.workspaceId, { runConfigId: this.config.id, sessionId: null, worktreePath: path, command: this.config.command, startedAt, endedAt: new Date().toISOString(), exitCode: res?.code ?? null, output });
    if (!res) return { reason: `${this.config.command[0]} was not found on the PATH` };
    if (timeout.aborted) return { reason: 'took longer than 15 minutes and was stopped' };
    // Paths are made relative to the copy's own root, so they compare with the session's.
    const { problems, cut } = baselineProblems(res.output, { cwd, root: path });
    return { code: res.code, problems, cut };
  }

  /** CN-02 in the copy: the copy list, then each setup command. Returns why it failed, or null. */
  private async setup(path: string, wrapper: Awaited<ReturnType<TurnSearchService['wrapperFor']>>, commandsDone = false): Promise<string | null> {
    const { config, error, exists } = await readWorkspaceConfig(this.root);
    if (error) return `.ade/workspace.yaml is invalid: ${error}`.slice(0, 300);
    if (!exists) return null;
    if (config.copy.length) await copyFiles(this.root, path, config.copy);
    // CN-14: a warm spare's setup still fits; only the copy list was needed.
    for (const raw of commandsDone ? [] : config.setup) {
      const argv = toArgv(raw);
      if (!argv.length) continue;
      const startedAt = new Date().toISOString();
      const res = await runArgv(argv, { cwd: path, resolve: this.svc.resolveCommand, wrapper, signal: this.signal(AbortSignal.timeout(config.setupTimeoutSeconds * 1000)) });
      if (this.job.ac.signal.aborted) throw new Cancelled();
      if (!res || res.code !== 0) {
        this.svc.recordRun(this.job.workspaceId, { runConfigId: null, sessionId: null, worktreePath: path, command: argv, startedAt, endedAt: new Date().toISOString(), exitCode: res?.code ?? null, output: res ? res.output : `${argv[0]} was not found on the PATH.` });
        return !res ? `setup could not start: ${argv[0]} was not found on the PATH` : `setup failed (${res.code === null ? 'no exit code' : `exit ${res.code}`})`;
      }
    }
    return null;
  }
}
