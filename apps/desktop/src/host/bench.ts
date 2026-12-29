import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative } from 'node:path';
import {
  AGENT_LABELS,
  BENCH_LIMITS,
  BenchRun as BenchRunSchema,
  RpcError,
  type AgentId,
  type AgentStatus,
  type BenchAgentChoice,
  type BenchAttempt,
  type BenchCheck,
  type BenchChoices,
  type BenchCompare,
  type BenchHeldOut,
  type BenchRun,
  type BenchScore,
  type BenchStartInput,
  type BenchTask,
  type ContainmentStatus,
  type PromptBlock,
  type RunConfig,
  type Session,
} from '@ade/contracts';
import { editModels, MODEL_LISTS_SETTING, modelListEdit } from '@ade/contracts'; // ST-09
import { LINKED_REFUSED } from '@ade/contracts'; // ST-12
import { hasLinks } from './linked-repos.ts'; // ST-12
import { copyFiles, deleteRefs, git, snapshot } from '@ade/git';
import {
  attemptDone,
  attemptOutcome,
  baselineProblems,
  closeness,
  commandTexts,
  configLabel,
  foldLandings,
  heldOutClash,
  heldOutFiles,
  LATER_HISTORY_EVENTS,
  laterHistoryHits,
  outsideLanded,
  overLimit,
  parseBenchPatch,
  plannedAttempts,
  SCORECARD_EVENTS,
  sessionFacts,
  taskPrompts,
  attachmentCount,
  USAGE_EVENTS,
  usageTotals,
  usageTurns,
  type LandingRecord,
} from '@ade/session-core';
import { removeWorktree } from './baseline.ts';
import type { EventBus } from './bus.ts';
import type { ChecksService } from './checks.ts';
import { landingRef } from './landing-record.ts';
import type { Repositories } from './repositories.ts';
import { runArgv, type ResolveCommand } from './run-command.ts';
import { BENCH_REFUSED, type SandboxProvider, type SessionService } from './session-service.ts';
import { clearTempWorktrees } from './temp-worktrees.ts';
import { readWorkspaceConfig, toArgv } from './workspace-config.ts';

const AUDIT_WINDOW = 5000;
const CHECK_TIMEOUT_MS = 15 * 60_000;
const PATCH_LIMIT = 1_000_000;
const ADVERTISED_KEY = 'bench.advertised';
/** The isolated copy's only branch. */
export const ISOLATED_BRANCH = 'ade-bench';
/** The attempt's final checkpoint (and, for an isolated copy, its base) kept in the repository after cleanup. */
export const benchRefPrefix = (runId: string) => `refs/ade/bench/${runId}/`;
const finalRef = (runId: string, attemptId: string) => `${benchRefPrefix(runId)}${attemptId}`;
const baseRef = (runId: string, attemptId: string) => `${benchRefPrefix(runId)}${attemptId}-base`;

export interface BenchDeps {
  repos: Repositories;
  bus: EventBus;
  sessions: SessionService;
  checks: ChecksService;
  resolveCommand: ResolveCommand;
  sandbox: () => SandboxProvider | null;
  agents: () => Promise<AgentStatus[]>;
  sandboxStatus: () => Promise<ContainmentStatus>;
  /** Discards a worktree attempt (removes its worktree and branch) through the normal discard. */
  discard: (sessionId: string) => Promise<unknown>;
  receiptsOpen: (sessionId: string) => number;
  sensitiveCount: (sessionId: string) => Promise<number>;
  /** Isolated copies and the temporary worktrees checks run in (`<userData>/bench-tmp`), outside every repository. */
  tmpRoot: string;
  caseInsensitive: boolean;
  checkTimeoutMs?: number;
}

type Advertised = Record<string, { models: { id: string; name: string }[]; modes: { id: string; name: string }[]; version: string | null }>;

interface Row {
  id: string;
  workspace_id: string;
  status: string;
  run_json: string;
}

/**
 * HI-16 Bench. Lists landed sessions as tasks, starts each attempt as an ordinary session (worktree at the task's
 * base, or an isolated one-commit copy) through `SessionService.create` and its PL-02 queue, follows attempts through
 * session events, and scores each one when it ends: checks and held-out tests in a temporary detached worktree,
 * closeness to what landed, steering, receipts, sensitive changes, usage. No model is called and nothing lands.
 */
export class BenchService {
  private readonly offs: (() => void)[] = [];
  private readonly timers = new Map<string, NodeJS.Timeout>();
  /** Ended turns already acted on, per attempt session. */
  private readonly acted = new Map<string, number>();
  private readonly scoring = new Set<string>();
  private readonly finishing = new Set<string>();
  private readonly pending = new Set<Promise<unknown>>();
  private disposed = false;

  constructor(private readonly deps: BenchDeps) {
    this.offs.push(deps.bus.on('session.changed', ({ session }) => session.benchRunId && this.track(this.onSession(session))));
    this.offs.push(
      deps.bus.on('session.event', (e) => {
        if (e.type === 'turn.ended' || e.type === 'quota.reached') this.track(this.onEvent(e.sessionId, e.type));
      }),
    );
  }

  private track(p: Promise<unknown> | false | null | undefined | string) {
    if (!p || typeof p === 'string') return;
    const tracked = p.catch((err) => console.error('[host] bench', err)).finally(() => this.pending.delete(tracked));
    this.pending.add(tracked);
  }

  // ------------------------------------------------------------------ storage

  private save(run: BenchRun) {
    const now = new Date().toISOString();
    this.deps.repos.db.run(
      `INSERT INTO bench_runs (id, workspace_id, status, run_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET status = excluded.status, run_json = excluded.run_json, updated_at = excluded.updated_at`,
      run.id,
      run.workspaceId,
      run.status,
      JSON.stringify(run),
      run.createdAt,
      now,
    );
    if (!this.disposed) this.deps.bus.emit('bench.changed', { workspaceId: run.workspaceId, runId: run.id, run });
  }

  private parse(r: Row): BenchRun | null {
    try {
      return BenchRunSchema.parse(JSON.parse(r.run_json));
    } catch {
      return null;
    }
  }

  get(runId: string): BenchRun | null {
    const r = this.deps.repos.db.get<Row>('SELECT * FROM bench_runs WHERE id = ?', runId);
    return r ? this.parse(r) : null;
  }

  private require(runId: string): BenchRun {
    const run = this.get(runId);
    if (!run) throw new RpcError('not_found', 'That bench run is no longer kept.');
    return run;
  }

  /** Changes one run; reads it fresh so concurrent updates of other attempts are kept. */
  private update(runId: string, change: (run: BenchRun) => void): BenchRun | null {
    const run = this.get(runId);
    if (!run) return null;
    change(run);
    this.save(run);
    return run;
  }

  list(workspaceId: string): BenchRun[] {
    return this.deps.repos.db
      .all<Row>('SELECT * FROM bench_runs WHERE workspace_id = ? ORDER BY created_at DESC LIMIT ?', workspaceId, BENCH_LIMITS.runs)
      .flatMap((r) => this.parse(r) ?? []);
  }

  private root(workspaceId: string): string {
    const ws = this.deps.repos.workspaces.get(workspaceId);
    if (!ws) throw new RpcError('not_found', 'Unknown workspace');
    return ws.rootPath;
  }

  // ------------------------------------------------------------------ advertised models and modes

  /** Remembers what an agent advertised when ADE started it, so a configuration offers only those. */
  noteAdvertised(agentId: AgentId, advertised: Advertised[string]) {
    const all = this.deps.repos.settings.get<Advertised>(ADVERTISED_KEY, {});
    const prev = all[agentId];
    if (prev && JSON.stringify(prev) === JSON.stringify(advertised)) return;
    this.deps.repos.settings.set(ADVERTISED_KEY, { ...all, [agentId]: advertised });
  }

  // ------------------------------------------------------------------ choices

  private landings(workspaceId: string): LandingRecord[] {
    return foldLandings(this.deps.repos.audit.byActionPrefix(workspaceId, ['session.land.', 'landing.'], AUDIT_WINDOW));
  }

  /** The landed sessions of the repository as tasks, newest first; those that cannot be chosen say why. */
  async tasks(workspaceId: string): Promise<BenchTask[]> {
    const root = this.root(workspaceId);
    const records = this.landings(workspaceId);
    const refs = new Set((await git(['for-each-ref', '--format=%(refname)', 'refs/ade/landings/'], { cwd: root }).catch(() => '')).split(/\r?\n/).filter(Boolean));
    const seen = new Set<string>();
    const out: BenchTask[] = [];
    const bases: { task: BenchTask; base: string }[] = [];
    for (const r of records) {
      if (!r.sessionId || seen.has(r.sessionId)) continue;
      seen.add(r.sessionId);
      const session = this.deps.repos.sessions.get(r.sessionId);
      if (session?.benchRunId) continue;
      const prompts = session ? taskPrompts(this.deps.repos.events.listOfTypes(session.id, ['user.message'])) : { first: null, followUps: [] };
      const patchKept = !!r.to && !r.expired && refs.has(landingRef(r.id, 'to')) && refs.has(landingRef(r.id, 'from'));
      const stats = Object.values(r.stats);
      const turns = session ? this.deps.repos.turns.list(session.id) : [];
      const usage = session ? usageTotals(usageTurns({ id: session.id, agentId: session.agentId, events: this.deps.repos.events.listOfTypes(session.id, USAGE_EVENTS) })) : null;
      let reason: string | null = null;
      if (!session) reason = 'The session was deleted from history, so its prompt is gone.';
      else if (hasLinks(this.deps.repos, session.id)) reason = LINKED_REFUSED; // ST-12
      else if (r.kind === 'keep' || session.inPlace) reason = 'It ran in your checkout (CN-08), so there is no base commit to replay from.';
      else if (r.kind === 'legacy') reason = 'It landed before ADE kept landed patches.';
      else if (!patchKept) reason = 'Its landed patch is no longer kept.';
      else if (!session.baseCommit) reason = 'Its base commit was not recorded.';
      else if (!prompts.first) reason = 'Its first prompt is not stored.';
      const task: BenchTask = {
        sessionId: r.sessionId,
        landingId: r.id,
        title: r.title ?? session?.title ?? 'Untitled session',
        agentId: (session?.agentId ?? (r.agentId as AgentId | null) ?? 'fake') as AgentId,
        identity: r.identity ?? session?.identity ?? null,
        landedAt: r.ts,
        baseCommit: session?.baseCommit ?? r.from,
        paths: r.files,
        added: stats.reduce((n, s) => n + s[0], 0),
        removed: stats.reduce((n, s) => n + s[1], 0),
        patchKept,
        choosable: reason === null,
        reason,
        attachments: prompts.first ? attachmentCount(prompts.first) : 0,
        followUps: prompts.followUps.length,
        workingMs: turns.reduce((n, t) => (t.endedAt ? n + Math.max(0, Date.parse(t.endedAt) - Date.parse(t.startedAt)) : n), 0),
        costUsd: usage?.cost ?? null,
      };
      out.push(task);
      if (task.choosable && task.baseCommit) bases.push({ task, base: task.baseCommit });
      if (out.length >= BENCH_LIMITS.listed) break;
    }
    // A base commit that is no longer in the repository (garbage collected, history rewritten) cannot be replayed.
    if (bases.length) {
      const res = await git(['cat-file', '--batch-check=%(objectname) %(objecttype)'], { cwd: root, input: `${bases.map((b) => b.base).join('\n')}\n` }).catch(() => '');
      const ok = new Set(res.split(/\r?\n/).flatMap((l) => (l.endsWith(' commit') ? [l.split(' ')[0]!] : [])));
      for (const b of bases) {
        if (!ok.has(b.base)) Object.assign(b.task, { choosable: false, reason: 'Its base commit is no longer in the repository.' });
      }
    }
    return out;
  }

  async choices(workspaceId: string): Promise<BenchChoices> {
    const tasks = await this.tasks(workspaceId);
    const advertised = this.deps.repos.settings.get<Advertised>(ADVERTISED_KEY, {});
    const statuses = await this.deps.agents().catch(() => [] as AgentStatus[]);
    const agents: BenchAgentChoice[] = statuses.map((a) => ({
      agentId: a.id,
      label: a.label,
      installed: a.health !== 'not-installed',
      reason: a.health === 'not-installed' ? `${a.label} is not installed.` : a.health === 'needs-sign-in' ? `${a.label} needs you to sign in with its own terminal UI first.` : null,
      version: a.version ?? advertised[a.id]?.version ?? null,
      models: editModels(advertised[a.id]?.models ?? [], modelListEdit(this.deps.repos.settings.raw(MODEL_LISTS_SETTING), a.id)), // ST-09
      modes: advertised[a.id]?.modes ?? [],
    }));
    const { configIds } = this.deps.checks.settings(workspaceId);
    const checks = this.deps.repos.runs.configs(workspaceId).map((c) => ({ id: c.id, name: c.name, chosen: configIds.includes(c.id) }));
    const sandbox = await this.deps.sandboxStatus().catch(() => null);
    return {
      tasks,
      agents,
      checks,
      concurrencyCap: this.deps.sessions.concurrencyCap(),
      sandboxAvailable: !!sandbox?.available && sandbox.kind !== 'none',
      sandboxReason: sandbox?.available ? null : (sandbox?.reason ?? 'The host sandbox is not available on this machine.'),
    };
  }

  // ------------------------------------------------------------------ start

  async start(input: BenchStartInput): Promise<BenchRun> {
    this.root(input.workspaceId);
    const all = await this.tasks(input.workspaceId);
    const tasks = input.taskIds.map((id) => {
      const t = all.find((x) => x.sessionId === id);
      if (!t) throw new RpcError('not_found', 'A chosen task is no longer listed.');
      if (!t.choosable) throw new RpcError('invalid', `"${t.title}" cannot be replayed: ${t.reason}`);
      return t;
    });
    const keys = new Set(input.configs.map((c) => c.key));
    if (keys.size !== input.configs.length) throw new RpcError('invalid', 'Each configuration needs its own key.');
    const n = plannedAttempts(tasks.length, input.configs);
    const over = overLimit(n);
    if (over) throw new RpcError('invalid', over);
    const statuses = await this.deps.agents().catch(() => [] as AgentStatus[]);
    for (const c of input.configs) {
      const st = statuses.find((a) => a.id === c.agentId);
      if (!st || st.health === 'not-installed') throw new RpcError('agent_unavailable', `${AGENT_LABELS[c.agentId]} is not installed.`);
    }
    if (input.options.permissionProfile === 'autonomous') {
      const sandbox = await this.deps.sandboxStatus().catch(() => null);
      if (!sandbox?.available) throw new RpcError('autonomous_requires_sandbox', 'Autonomous is only available when the attempts are sandboxed, and the host sandbox is not available here.');
    }
    const count = this.deps.repos.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM bench_runs WHERE workspace_id = ?', input.workspaceId)?.n ?? 0;
    const runId = randomUUID();
    const attempts: BenchAttempt[] = [];
    for (const t of tasks) {
      for (const c of input.configs) {
        for (let r = 1; r <= c.repeats; r++) {
          attempts.push({ id: randomUUID().slice(0, 13), taskId: t.sessionId, configKey: c.key, repeat: r, sessionId: null, status: 'queued', note: null, laterHistory: [], followUpsSent: 0, score: null, startedAt: null, endedAt: null, removed: false });
        }
      }
    }
    const run: BenchRun = {
      id: runId,
      workspaceId: input.workspaceId,
      title: `Bench ${count + 1}`,
      createdAt: new Date().toISOString(),
      status: 'running',
      note: null,
      tasks,
      configs: input.configs,
      options: input.options,
      attempts,
      agentVersions: Object.fromEntries(input.configs.map((c) => [c.agentId, statuses.find((a) => a.id === c.agentId)?.version ?? null])),
    };
    this.save(run);
    this.deps.repos.audit.append({
      workspaceId: run.workspaceId,
      sessionId: null,
      actor: 'user',
      action: 'bench.started',
      detail: { runId, tasks: tasks.length, configs: input.configs.map((c) => configLabel(c)), attempts: attempts.length, where: input.options.where, profile: input.options.permissionProfile },
    });
    for (const a of attempts) await this.startAttempt(runId, a.id);
    return this.require(runId);
  }

  /** Run again: resumes the unfinished attempts of an interrupted or stopped run; a finished run starts anew. */
  async runAgain(runId: string): Promise<BenchRun> {
    const run = this.require(runId);
    if (run.status === 'running') throw new RpcError('busy', 'This bench is still running.');
    const unfinished = run.attempts.filter((a) => a.status === 'interrupted' || a.status === 'cancelled');
    if (unfinished.length) {
      // The attempt starts anew in a session of its own; the one before would belong to no run and stay for good.
      for (const a of unfinished) {
        const s = a.sessionId ? this.deps.repos.sessions.get(a.sessionId) : null;
        if (s && s.state !== 'landed' && s.state !== 'discarded') await this.deps.discard(s.id).catch((err: unknown) => console.error('[host] bench: run again', err));
      }
      this.update(runId, (r) => {
        r.status = 'running';
        r.note = null;
        for (const a of r.attempts) if (unfinished.some((u) => u.id === a.id)) Object.assign(a, { status: 'queued', note: null, sessionId: null, score: null, laterHistory: [], followUpsSent: 0, startedAt: null, endedAt: null, removed: false });
      });
      for (const a of unfinished) await this.startAttempt(runId, a.id);
      return this.require(runId);
    }
    return this.start({ workspaceId: run.workspaceId, taskIds: run.tasks.map((t) => t.sessionId), configs: run.configs, options: run.options });
  }

  private async startAttempt(runId: string, attemptId: string): Promise<void> {
    const run = this.require(runId);
    if (run.status !== 'running') return;
    const attempt = run.attempts.find((a) => a.id === attemptId)!;
    const task = run.tasks.find((t) => t.sessionId === attempt.taskId)!;
    const config = run.configs.find((c) => c.key === attempt.configKey)!;
    const prompts = taskPrompts(this.deps.repos.events.listOfTypes(task.sessionId, ['user.message']));
    let isolated: string | null = null;
    try {
      if (!prompts.first || !task.baseCommit) throw new Error('the task’s first prompt or base commit is gone');
      if (run.options.where === 'isolated') isolated = await this.isolatedCopy(run, attempt, task.baseCommit);
      const session = await this.deps.sessions.create(
        {
          workspaceId: run.workspaceId,
          agentId: config.agentId,
          title: `${task.title} · bench ${configLabel(config)}${config.repeats > 1 ? ` · run ${attempt.repeat}` : ''}`.slice(0, 200),
          prompt: prompts.first,
          permissionProfile: run.options.permissionProfile,
          bringChanges: false,
          ...(isolated ? {} : { baseRef: task.baseCommit }),
          ...(config.modelId ? { modelId: config.modelId } : {}),
          ...(config.modeId ? { modeId: config.modeId } : {}),
          ...(config.lessons ? {} : { lessonIds: [] }),
        },
        { benchRunId: runId, ...(isolated ? { isolatedRepo: isolated } : {}) },
      );
      const now = this.get(runId);
      const mine = now?.attempts.find((a) => a.id === attemptId);
      if (now?.status !== 'running' || !mine || attemptDone(mine)) {
        // The bench was stopped while this session was made: its agent must not go on working.
        if (mine) this.update(runId, (r) => void (r.attempts.find((x) => x.id === attemptId)!.sessionId = session.id));
        await this.halt(session.id);
        await this.maybeFinish(runId);
        return;
      }
      this.update(runId, (r) => {
        const a = r.attempts.find((x) => x.id === attemptId)!;
        a.sessionId = session.id;
        a.status = session.state === 'queued' ? 'queued' : 'running';
        if (a.status === 'running') a.startedAt = new Date().toISOString();
      });
      if (session.state !== 'queued') this.arm(runId, attemptId, session.id);
      // A start that already failed before this saw the session.
      await this.onSession(this.deps.repos.sessions.get(session.id) ?? session);
    } catch (err) {
      if (isolated) await rm(isolated, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined);
      const message = ((err as Error).message || 'the start failed').slice(0, 300);
      this.update(runId, (r) => {
        const a = r.attempts.find((x) => x.id === attemptId)!;
        Object.assign(a, { status: 'failed', note: `Could not run: ${message}`, endedAt: new Date().toISOString() });
      });
      await this.maybeFinish(runId);
    }
  }

  /**
   * An isolated copy: a temporary repository outside the repository folder holding the base commit's files as one
   * commit. The files are checked out with a temporary index, so the user's index is never touched.
   */
  private async isolatedCopy(run: BenchRun, attempt: BenchAttempt, base: string): Promise<string> {
    const root = this.root(run.workspaceId);
    const dir = join(this.deps.tmpRoot, `i${run.id.slice(0, 4)}${attempt.id.slice(0, 8)}`);
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    await mkdir(dir, { recursive: true });
    const index = join(this.deps.tmpRoot, `${attempt.id}.index`);
    try {
      await git(['--work-tree', dir, 'checkout', base, '--', '.'], { cwd: root, env: { GIT_INDEX_FILE: index } });
    } finally {
      await rm(index, { force: true }).catch(() => undefined);
    }
    const id = { GIT_AUTHOR_NAME: 'ADE bench', GIT_AUTHOR_EMAIL: 'bench@ade.invalid', GIT_COMMITTER_NAME: 'ADE bench', GIT_COMMITTER_EMAIL: 'bench@ade.invalid' };
    await git(['init', '-q', '-b', ISOLATED_BRANCH], { cwd: dir });
    await git(['add', '-A'], { cwd: dir });
    await git(['commit', '-q', '--no-verify', '--allow-empty', '-m', 'Bench task base'], { cwd: dir, env: id });
    return dir;
  }

  /** The per-attempt time limit, from when the attempt leaves the queue. */
  private arm(runId: string, attemptId: string, sessionId: string) {
    if (this.timers.has(sessionId)) return;
    const run = this.get(runId);
    if (!run) return;
    const t = setTimeout(() => this.track(this.timeUp(runId, attemptId, sessionId)), run.options.minutes * 60_000);
    t.unref?.();
    this.timers.set(sessionId, t);
  }

  private disarm(sessionId: string) {
    const t = this.timers.get(sessionId);
    if (t) clearTimeout(t);
    this.timers.delete(sessionId);
  }

  private async timeUp(runId: string, attemptId: string, sessionId: string) {
    this.timers.delete(sessionId);
    const run = this.update(runId, (r) => {
      const a = r.attempts.find((x) => x.id === attemptId);
      if (a && !attemptDone(a) && a.status !== 'scoring') a.note = 'Stopped: time limit';
    });
    const a = run?.attempts.find((x) => x.id === attemptId);
    if (!a || attemptDone(a) || a.status === 'scoring') return;
    await this.halt(sessionId);
    await this.score(runId, attemptId);
  }

  /** Stops an attempt's session where it is: a queued one never starts; a working one is cancelled. */
  private async halt(sessionId: string) {
    const s = this.deps.repos.sessions.get(sessionId);
    if (!s) return;
    if (s.state === 'queued') {
      this.deps.sessions.cancelQueued(sessionId);
      return;
    }
    if (this.deps.sessions.hasActiveTurn(sessionId)) await this.deps.sessions.cancel(sessionId).catch(() => undefined);
    await this.deps.sessions.stopAgent(sessionId).catch(() => undefined);
  }

  // ------------------------------------------------------------------ following attempts

  private find(sessionId: string): { run: BenchRun; attempt: BenchAttempt } | null {
    const s = this.deps.repos.sessions.get(sessionId);
    if (!s?.benchRunId) return null;
    const run = this.get(s.benchRunId);
    const attempt = run?.attempts.find((a) => a.sessionId === sessionId);
    return run && attempt ? { run, attempt } : null;
  }

  private async onSession(session: Session) {
    if (this.disposed) return;
    const found = this.find(session.id);
    if (!found) return;
    const { run, attempt } = found;
    if (attemptDone(attempt) || attempt.status === 'scoring' || this.scoring.has(attempt.id)) return;
    if (['starting', 'working', 'waiting-on-user'].includes(session.state)) {
      if (attempt.status !== 'running') {
        this.update(run.id, (r) => {
          const a = r.attempts.find((x) => x.id === attempt.id)!;
          a.status = 'running';
          a.startedAt ??= new Date().toISOString();
        });
      }
      this.arm(run.id, attempt.id, session.id);
      return;
    }
    if (session.state === 'interrupted' || session.state === 'discarded') {
      if (attempt.note?.startsWith('Stopped')) return void (await this.score(run.id, attempt.id));
      const reason = this.deps.repos.events
        .listOfTypes(session.id, ['session.state_changed'])
        .flatMap((e) => (e.type === 'session.state_changed' && (e.to === 'interrupted' || e.to === 'discarded') ? [e.reason] : []))
        .at(-1);
      const note = reason?.startsWith('Setup') ? 'Could not run: setup failed' : `Could not run: ${reason ?? 'the session stopped'}`;
      this.disarm(session.id);
      this.update(run.id, (r) => {
        const a = r.attempts.find((x) => x.id === attempt.id)!;
        Object.assign(a, { status: session.state === 'discarded' ? 'cancelled' : 'failed', note: session.state === 'discarded' ? (a.note ?? 'Cancelled before it started') : note, endedAt: new Date().toISOString() });
      });
      await this.maybeFinish(run.id);
      return;
    }
    if (session.state !== 'ready' || this.deps.sessions.hasActiveTurn(session.id)) return;
    const ended = this.deps.repos.turns.list(session.id).filter((t) => t.endedAt).length;
    if (ended === 0 || (this.acted.get(session.id) ?? 0) >= ended) return;
    this.acted.set(session.id, ended);
    // "Replay my follow-ups too": the next later prompt, once the attempt's previous turn ended.
    if (run.options.followUps && !attempt.note?.startsWith('Stopped')) {
      const followUps = taskPrompts(this.deps.repos.events.listOfTypes(attempt.taskId, ['user.message'])).followUps;
      const next = followUps[attempt.followUpsSent];
      if (next) {
        this.update(run.id, (r) => {
          r.attempts.find((x) => x.id === attempt.id)!.followUpsSent++;
        });
        await this.deps.sessions.prompt(session.id, next, 'composer');
        return;
      }
    }
    await this.score(run.id, attempt.id);
  }

  private async onEvent(sessionId: string, type: 'turn.ended' | 'quota.reached') {
    const found = this.find(sessionId);
    if (!found) return;
    const { run, attempt } = found;
    if (type === 'quota.reached') {
      this.update(run.id, (r) => {
        const a = r.attempts.find((x) => x.id === attempt.id)!;
        if (!attemptDone(a)) a.note = 'Stopped: usage limit';
      });
      return;
    }
    const limit = run.options.costLimitUsd;
    if (limit === null || run.status !== 'running') return;
    const spent = this.reportedCost(run);
    if (spent >= limit) await this.stopRun(run.id, `Stopped: the cost limit of $${limit.toFixed(2)} was reached (reported cost only).`);
  }

  /** The reported cost of every attempt so far; unreported cost counts as nothing. */
  private reportedCost(run: BenchRun): number {
    let total = 0;
    for (const a of run.attempts) {
      if (!a.sessionId) continue;
      const s = this.deps.repos.sessions.get(a.sessionId);
      if (!s) continue;
      total += usageTotals(usageTurns({ id: s.id, agentId: s.agentId, events: this.deps.repos.events.listOfTypes(s.id, USAGE_EVENTS) })).cost ?? 0;
    }
    return total;
  }

  async stop(runId: string): Promise<BenchRun> {
    const run = this.require(runId);
    if (run.status !== 'running') return run;
    await this.stopRun(runId, 'Stopped by you.');
    return this.require(runId);
  }

  private async stopRun(runId: string, note: string) {
    const run = this.update(runId, (r) => {
      r.status = 'stopped';
      r.note = note;
      for (const a of r.attempts) {
        if (attemptDone(a) || a.status === 'scoring') continue;
        if (a.status === 'queued') Object.assign(a, { status: 'cancelled', note: 'Cancelled: the bench stopped', endedAt: new Date().toISOString() });
        else a.note = note.startsWith('Stopped: the cost') ? 'Stopped: cost limit' : 'Stopped by you';
      }
    });
    if (!run) return;
    this.deps.repos.audit.append({ workspaceId: run.workspaceId, sessionId: null, actor: note === 'Stopped by you.' ? 'user' : 'ade', action: 'bench.stopped', detail: { runId, note } });
    for (const a of run.attempts) if (a.sessionId && a.status === 'cancelled') this.deps.sessions.cancelQueued(a.sessionId);
    const working = run.attempts.filter((a) => a.sessionId && !attemptDone(a) && a.status !== 'scoring');
    // Every agent first: scoring one attempt runs its checks, and the others would work and spend on meanwhile.
    await Promise.all(
      working.map((a) => {
        this.disarm(a.sessionId!);
        return this.halt(a.sessionId!);
      }),
    );
    for (const a of working) await this.score(runId, a.id);
    await this.maybeFinish(runId);
  }

  // ------------------------------------------------------------------ scoring

  private async score(runId: string, attemptId: string): Promise<void> {
    if (this.scoring.has(attemptId) || this.disposed) return;
    const run = this.get(runId);
    const attempt = run?.attempts.find((a) => a.id === attemptId);
    if (!run || !attempt?.sessionId || attemptDone(attempt)) return;
    this.scoring.add(attemptId);
    this.disarm(attempt.sessionId);
    this.update(runId, (r) => {
      r.attempts.find((x) => x.id === attemptId)!.status = 'scoring';
    });
    try {
      const { score, laterHistory } = await this.measure(run, attempt);
      this.update(runId, (r) => {
        const a = r.attempts.find((x) => x.id === attemptId)!;
        Object.assign(a, { status: a.note?.startsWith('Stopped') ? 'stopped' : 'scored', score, laterHistory, endedAt: new Date().toISOString() });
      });
    } catch (err) {
      const message = ((err as Error).message || 'scoring failed').slice(0, 300);
      this.update(runId, (r) => {
        const a = r.attempts.find((x) => x.id === attemptId)!;
        Object.assign(a, { status: 'failed', note: a.note ?? `Could not score: ${message}`, endedAt: new Date().toISOString() });
      });
    } finally {
      this.scoring.delete(attemptId);
    }
    // The agent is done with this attempt; its process is not needed for reading the result.
    await this.deps.sessions.stopAgent(attempt.sessionId).catch(() => undefined);
    await this.maybeFinish(runId);
  }

  /** Everything ADE measures about one ended attempt, without any model call. */
  private async measure(run: BenchRun, attempt: BenchAttempt): Promise<{ score: BenchScore; laterHistory: string[] }> {
    const root = this.root(run.workspaceId);
    const session = this.deps.repos.sessions.require(attempt.sessionId!);
    const task = run.tasks.find((t) => t.sessionId === attempt.taskId)!;
    const isolated = run.options.where === 'isolated';
    // The final checkpoint, kept in the repository under refs/ade/bench/ so it outlives the worktree.
    const turns = this.deps.repos.turns.list(session.id);
    const there = !!session.worktreePath && existsSync(session.worktreePath);
    // Stopped in the middle of a turn: there is no checkpoint of its end, so the files count as they are now.
    const cutOff = there && turns.length > 0 && !turns.at(-1)!.endCheckpoint ? await snapshot(session.worktreePath!, null, 'ADE bench').catch(() => null) : null;
    let final = cutOff ?? [...turns].reverse().find((t) => t.endCheckpoint)?.endCheckpoint ?? null;
    if (!final && there) {
      final = (await git(['rev-parse', 'HEAD'], { cwd: session.worktreePath! }).catch(() => '')).trim() || null;
    }
    let base = session.baseCommit;
    if (!final || !base) throw new Error('the attempt has no checkpoint');
    if (isolated) {
      await git(['update-ref', 'refs/ade/bench-final', final], { cwd: session.worktreePath! });
      await git(['fetch', '-q', '--no-tags', session.worktreePath!, `refs/ade/bench-final:${finalRef(run.id, attempt.id)}`, `refs/heads/${ISOLATED_BRANCH}:${baseRef(run.id, attempt.id)}`], { cwd: root });
    } else {
      await git(['update-ref', finalRef(run.id, attempt.id), final], { cwd: root });
    }
    final = finalRef(run.id, attempt.id);
    base = isolated ? baseRef(run.id, attempt.id) : base;

    const attemptPatch = await git(['diff', '--no-renames', '--no-color', base, final], { cwd: root });
    const attemptFiles = parseBenchPatch(attemptPatch);
    const landed = await this.landedPatch(run.workspaceId, task);
    const landedFiles = parseBenchPatch(landed.text);
    const ci = this.deps.caseInsensitive;
    const changed = attemptFiles.map((f) => f.path);
    const held = heldOutFiles(landedFiles);
    const clash = heldOutClash(held, changed, ci);

    const configs = this.checkConfigs(run);
    const { checks, heldOut } = await this.runChecks(run, session, final, configs, held, clash, landed.to);

    // Steering, receipts, loops: the same facts the Scorecard reads.
    const facts = sessionFacts({ session, turns, events: this.deps.repos.events.listOfTypes(session.id, SCORECARD_EVENTS), undone: 0, workspaceRoot: root });
    const refused = this.deps.repos.events.listOfTypes(session.id, ['permission.decided']).filter((e) => e.type === 'permission.decided' && e.decidedBy === BENCH_REFUSED).length;
    const usage = usageTotals(usageTurns({ id: session.id, agentId: session.agentId, events: this.deps.repos.events.listOfTypes(session.id, USAGE_EVENTS) }));
    const tokens = usage.input === null && usage.output === null ? null : (usage.input ?? 0) + (usage.output ?? 0);
    let sensitive = 0;
    try {
      sensitive = await this.deps.sensitiveCount(session.id);
    } catch {
      sensitive = 0;
    }
    let receiptOpen = 0;
    try {
      receiptOpen = this.deps.receiptsOpen(session.id);
    } catch {
      receiptOpen = 0;
    }

    // Worktree attempts can see the repository's later commits; say when one named them.
    let laterHistory: string[] = [];
    if (!isolated && session.baseCommit) {
      const laterShas = (await git(['rev-list', '--all', '-n', '5000', '--not', session.baseCommit], { cwd: root }).catch(() => '')).split(/\r?\n/).filter(Boolean);
      const branches = (await git(['for-each-ref', '--format=%(refname:short)', 'refs/heads/'], { cwd: root }).catch(() => '')).split(/\r?\n/).filter((b) => b.startsWith('agent/'));
      laterHistory = laterHistoryHits(commandTexts(this.deps.repos.events.listOfTypes(session.id, LATER_HISTORY_EVENTS)), { laterShas, branches, ownBranch: session.branch });
    }

    const score: BenchScore = {
      checks,
      heldOut,
      closeness: closeness(landedFiles, attemptFiles, ci),
      size: { files: attemptFiles.length, added: attemptFiles.reduce((n, f) => n + f.added, 0), removed: attemptFiles.reduce((n, f) => n + f.removed, 0) },
      steering: { turns: facts.turns, asked: Math.max(0, facts.asked - refused), refused, loops: facts.loops },
      receiptOpen,
      sensitive,
      outsideFence: outsideLanded(changed, task.paths, ci).slice(0, 50),
      durationMs: facts.workingMs,
      tokens,
      costUsd: usage.cost,
      tokensPartial: usage.partialTokens,
      costPartial: usage.partialCost,
    };
    return { score, laterHistory };
  }

  /** The landed patch of a task, from the refs RV-22 keeps. */
  private async landedPatch(workspaceId: string, task: BenchTask): Promise<{ text: string; to: string }> {
    const root = this.root(workspaceId);
    if (!task.landingId) throw new Error('the landed patch is no longer kept');
    const from = landingRef(task.landingId, 'from');
    const to = landingRef(task.landingId, 'to');
    const text = await git(['--literal-pathspecs', 'diff', '--no-renames', '--no-color', from, to, '--', ...task.paths], { cwd: root }).catch(() => {
      throw new Error('the landed patch is no longer kept');
    });
    return { text, to };
  }

  private checkConfigs(run: BenchRun): RunConfig[] {
    return this.deps.repos.runs.configs(run.workspaceId).filter((c) => run.options.checkIds.includes(c.id));
  }

  /**
   * Each chosen check on the attempt's final checkpoint in a temporary detached worktree outside the repository,
   * then the held-out tests copied onto it and the test checks run again. The attempt's own worktree and the
   * user's checkout are never touched.
   */
  private async runChecks(
    run: BenchRun,
    session: Session,
    final: string,
    configs: RunConfig[],
    held: string[],
    clash: string | null,
    landedTo: string,
  ): Promise<{ checks: BenchCheck[]; heldOut: BenchHeldOut }> {
    const noHeld: BenchHeldOut = { status: 'none', files: [], failed: 0, clash: null };
    const heldBase = { files: held, failed: 0, clash: null };
    if (!configs.length) return { checks: [], heldOut: held.length ? { ...heldBase, status: 'could-not-run' } : noHeld };
    const root = this.root(run.workspaceId);
    await mkdir(this.deps.tmpRoot, { recursive: true });
    const path = join(this.deps.tmpRoot, `c${randomUUID().slice(0, 8)}`);
    await git(['worktree', 'add', '--detach', path, final], { cwd: root });
    try {
      const wrapper = session.containment !== 'none' ? ((await this.deps.sandbox()?.wrapperFor({ ...session, worktreePath: path }, root).catch(() => null)) ?? null) : null;
      const setup = await this.setup(root, path, wrapper);
      if (!setup.ok) {
        const reason = 'setup failed';
        return { checks: configs.map((c) => ({ configId: c.id, name: c.name, status: 'could-not-run', problems: 0, reason })), heldOut: held.length ? { ...heldBase, status: 'could-not-run' } : noHeld };
      }
      const checks: BenchCheck[] = [];
      for (const c of configs) checks.push(await this.runOne(run.workspaceId, root, path, c, wrapper));
      if (!held.length) return { checks, heldOut: noHeld };
      if (clash) return { checks, heldOut: { files: held, failed: 0, clash, status: 'could-not-apply' } };
      for (const file of held) {
        const content = await git(['show', `${landedTo}:${file}`], { cwd: root, binary: true });
        const target = join(path, ...file.split('/'));
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, content);
      }
      const testy = configs.filter((c) => /test|spec/i.test(`${c.name} ${c.command.join(' ')}`));
      const again: BenchCheck[] = [];
      for (const c of testy.length ? testy : configs) again.push(await this.runOne(run.workspaceId, root, path, c, wrapper));
      if (again.some((c) => c.status === 'could-not-run')) return { checks, heldOut: { ...heldBase, status: 'could-not-run' } };
      const failed = again.filter((c) => c.status === 'fails');
      return { checks, heldOut: failed.length ? { ...heldBase, status: 'fail', failed: failed.reduce((n, c) => n + Math.max(1, c.problems), 0) } : { ...heldBase, status: 'pass' } };
    } finally {
      await removeWorktree(root, path);
    }
  }

  private async setup(root: string, path: string, wrapper: Awaited<ReturnType<SandboxProvider['wrapperFor']>> | null): Promise<{ ok: boolean }> {
    const { config, error, exists } = await readWorkspaceConfig(root);
    if (error) return { ok: false };
    if (!exists) return { ok: true };
    if (config.copy.length) await copyFiles(root, path, config.copy).catch(() => undefined);
    for (const raw of config.setup) {
      const argv = toArgv(raw);
      if (!argv.length) continue;
      const res = await runArgv(argv, { cwd: path, resolve: this.deps.resolveCommand, wrapper, signal: AbortSignal.timeout(config.setupTimeoutSeconds * 1000) });
      if (!res || res.code !== 0) return { ok: false };
    }
    return { ok: true };
  }

  private async runOne(workspaceId: string, root: string, path: string, c: RunConfig, wrapper: Awaited<ReturnType<SandboxProvider['wrapperFor']>> | null): Promise<BenchCheck> {
    const rel = isAbsolute(c.cwd) ? relative(root, c.cwd) : c.cwd;
    const cwd = rel && !rel.startsWith('..') ? join(path, rel) : path;
    if (!(await stat(cwd).then((s) => s.isDirectory()).catch(() => false))) return { configId: c.id, name: c.name, status: 'could-not-run', problems: 0, reason: 'its folder does not exist in the attempt' };
    const timeout = AbortSignal.timeout(this.deps.checkTimeoutMs ?? CHECK_TIMEOUT_MS);
    const startedAt = new Date().toISOString();
    const res = await runArgv(c.command, { cwd, resolve: this.deps.resolveCommand, wrapper, signal: timeout });
    this.deps.repos.runs.record({ runConfigId: c.id, sessionId: null, worktreePath: path, command: c.command, startedAt, endedAt: new Date().toISOString(), exitCode: res?.code ?? null, output: res?.output ?? '' }, workspaceId);
    if (!res) return { configId: c.id, name: c.name, status: 'could-not-run', problems: 0, reason: `${c.command[0]} was not found on the PATH` };
    if (timeout.aborted) return { configId: c.id, name: c.name, status: 'could-not-run', problems: 0, reason: 'it timed out' };
    if (res.code === 0) return { configId: c.id, name: c.name, status: 'passes', problems: 0, reason: null };
    const problems = baselineProblems(res.output, { cwd, root: path }).problems.length;
    return { configId: c.id, name: c.name, status: 'fails', problems, reason: null };
  }

  // ------------------------------------------------------------------ finishing

  private async maybeFinish(runId: string) {
    // Two attempts can end at once; one finishes the run.
    if (this.finishing.has(runId)) return;
    const run = this.get(runId);
    if (!run || !run.attempts.every(attemptDone)) return;
    this.finishing.add(runId);
    try {
      await this.finish(run);
    } finally {
      this.finishing.delete(runId);
    }
  }

  private async finish(run: BenchRun) {
    const runId = run.id;
    if (run.status === 'running') {
      this.update(runId, (r) => {
        r.status = 'done';
      });
      this.deps.repos.audit.append({ workspaceId: run.workspaceId, sessionId: null, actor: 'ade', action: 'bench.finished', detail: { runId, outcomes: run.attempts.map((a) => attemptOutcome(a)) } });
    }
    if (!run.options.keepWorktrees) await this.cleanup(runId);
  }

  /** Removes every attempt's worktree (or isolated copy); the sessions stay in history, read-only. */
  private async cleanup(runId: string) {
    const run = this.get(runId);
    if (!run) return;
    const removed: string[] = [];
    for (const a of run.attempts) {
      if (!a.sessionId || a.removed) continue;
      const s = this.deps.repos.sessions.get(a.sessionId);
      if (!s || s.state === 'landed' || s.state === 'discarded') {
        removed.push(a.id);
        continue;
      }
      try {
        await this.deps.discard(s.id);
        removed.push(a.id);
      } catch (err) {
        console.error('[host] bench cleanup', err);
      }
    }
    if (removed.length) {
      this.update(runId, (r) => {
        for (const a of r.attempts) if (removed.includes(a.id)) a.removed = true;
      });
    }
  }

  // ------------------------------------------------------------------ results

  async compare(runId: string, attemptId: string): Promise<BenchCompare> {
    const run = this.require(runId);
    const attempt = run.attempts.find((a) => a.id === attemptId);
    if (!attempt?.score) throw new RpcError('not_available', 'This attempt has no result to compare yet.');
    const root = this.root(run.workspaceId);
    const task = run.tasks.find((t) => t.sessionId === attempt.taskId)!;
    const base = run.options.where === 'isolated' ? baseRef(runId, attemptId) : task.baseCommit!;
    const mine = await git(['diff', '--no-color', base, finalRef(runId, attemptId)], { cwd: root }).catch(() => {
      throw new RpcError('not_available', 'The attempt’s result is no longer kept.');
    });
    const landed = (await this.landedPatch(run.workspaceId, task).catch(() => ({ text: '' }))).text;
    const truncated = mine.length > PATCH_LIMIT || landed.length > PATCH_LIMIT;
    return { attempt: mine.slice(0, PATCH_LIMIT), landed: landed.slice(0, PATCH_LIMIT), truncated };
  }

  /** Fork as a session: a normal session started from the attempt's final checkpoint, after the user's press. */
  async fork(runId: string, attemptId: string, prompt: string): Promise<Session> {
    const run = this.require(runId);
    const attempt = run.attempts.find((a) => a.id === attemptId);
    if (!attempt?.score) throw new RpcError('not_available', 'Only a scored attempt can be forked.');
    const config = run.configs.find((c) => c.key === attempt.configKey)!;
    const task = run.tasks.find((t) => t.sessionId === attempt.taskId)!;
    const root = this.root(run.workspaceId);
    const sha = (await git(['rev-parse', '--verify', '--quiet', finalRef(runId, attemptId)], { cwd: root, okCodes: [1] })).trim();
    if (!sha) throw new RpcError('not_available', 'The attempt’s result is no longer kept.');
    const content: PromptBlock[] = [{ type: 'text', text: prompt }];
    const session = await this.deps.sessions.create({
      workspaceId: run.workspaceId,
      agentId: config.agentId,
      title: `${task.title} (forked from ${run.title})`.slice(0, 200),
      prompt: content,
      permissionProfile: 'ask',
      bringChanges: false,
      baseRef: sha,
      ...(config.modelId ? { modelId: config.modelId } : {}),
    });
    this.deps.repos.audit.append({ workspaceId: run.workspaceId, sessionId: session.id, actor: 'user', action: 'bench.forked', detail: { runId, attemptId, from: sha } });
    return session;
  }

  /** Deletes a finished run, its attempts' ended sessions (HI-13) and its refs. */
  async remove(runId: string): Promise<void> {
    const run = this.require(runId);
    if (run.status === 'running') throw new RpcError('busy', 'Stop the bench before deleting it.');
    const root = this.root(run.workspaceId);
    await this.cleanup(runId);
    const ids = run.attempts.flatMap((a) => (a.sessionId ? [a.sessionId] : []));
    const deleted = ids.length ? this.deps.repos.sessions.deleteEnded(run.workspaceId, ids) : [];
    for (const id of deleted) await deleteRefs(root, `refs/ade/checkpoints/${id}/`).catch(() => undefined);
    await deleteRefs(root, benchRefPrefix(runId)).catch(() => undefined);
    this.deps.repos.db.run('DELETE FROM bench_runs WHERE id = ?', runId);
    this.deps.repos.audit.append({ workspaceId: run.workspaceId, sessionId: null, actor: 'user', action: 'bench.deleted', detail: { runId, sessions: deleted.length } });
    if (!this.disposed) this.deps.bus.emit('bench.changed', { workspaceId: run.workspaceId, runId, run: null });
  }

  // ------------------------------------------------------------------ lifecycle

  /** At start-up: runs that were running read "Interrupted"; Run again resumes their unfinished attempts. */
  async recover(): Promise<void> {
    const rows = this.deps.repos.db.all<Row>("SELECT * FROM bench_runs WHERE status = 'running'");
    for (const row of rows) {
      const run = this.parse(row);
      if (!run) continue;
      run.status = 'interrupted';
      run.note = 'ADE closed while this bench ran.';
      const cut = run.attempts.filter((a) => !attemptDone(a));
      for (const a of cut) Object.assign(a, { status: 'interrupted', note: 'Interrupted: ADE closed' });
      this.save(run);
      // Before the first await, so before sessions are recovered: one that waited for a slot never starts by itself.
      for (const a of cut) if (a.sessionId && this.deps.repos.sessions.get(a.sessionId)) this.deps.sessions.cancelQueued(a.sessionId);
    }
    // Temporary check worktrees and isolated copies of runs that cannot continue.
    await clearTempWorktrees(this.deps.tmpRoot, this.deps.repos.workspaces.list().map((ws) => ws.rootPath));
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    for (const off of this.offs.splice(0)) off();
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    await Promise.all([...this.pending]);
  }
}
