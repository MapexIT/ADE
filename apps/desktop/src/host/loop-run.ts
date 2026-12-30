import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  AGENT_LABELS,
  editModels,
  LOOP_LIMITS,
  LoopRun as LoopRunSchema,
  MODEL_LISTS_SETTING,
  modelListEdit,
  RpcError,

  type AgentStatus,
  type ContainmentStatus,
  type LessonOccasion,
  type LessonRoute,
  type LessonScope,
  type LoopAgent,
  type LoopChoices,
  type LoopReason,
  type LoopRecipe,
  type LoopRound,
  type LoopRun,
  type LoopStep,
  type LoopStepResult,
  type NeedsYouItem,
  type Session,
  type SessionEvent,
} from '@ade/contracts';
import { changedFiles, deleteRefs, git, restorePaths, restoreSnapshot, revParse, snapshot } from '@ade/git';
import {
  activeMs,
  addNotes,
  agentFor,
  baselineReason,
  checkFilesAmong,
  conversationKey,
  countBacklog,
  inFence,
  isAgentStep,
  isTerminal,
  judgeRound,
  limitReached,
  loopPrompt,
  plainOutput,
  reachesTarget,
  readLearned,
  readMetric,
  readVerdict,
  recipeProblems,
  USAGE_EVENTS,
  usageTurns,
  type AgentLoopStep,
  type CheckLoopStep,
} from '@ade/session-core';
import type { EventBus } from './bus.ts';
import type { ChecksService } from './checks.ts';
import { lastMessage } from './executors.ts';
import type { LessonService } from './lessons.ts';
import type { Repositories } from './repositories.ts';
import { runArgv, type ResolveCommand } from './run-command.ts';
import type { SandboxProvider, SessionService } from './session-service.ts';

/** What agents advertised, remembered by Bench (HI-16) whenever ADE starts one. */
const ADVERTISED_KEY = 'bench.advertised';
export const loopRefPrefix = (runId: string) => `refs/ade/loops/${runId}/`;
const roundRef = (runId: string, n: number) => `${loopRefPrefix(runId)}round-${n}`;

export interface LoopRunDeps {
  repos: Repositories;
  bus: EventBus;
  sessions: SessionService;
  checks: ChecksService;
  lessons: () => LessonService;
  resolveCommand: ResolveCommand;
  sandbox: () => SandboxProvider | null;
  agents: () => Promise<AgentStatus[]>;
  sandboxStatus: () => Promise<ContainmentStatus>;
  discard: (sessionId: string) => Promise<unknown>;
  caseInsensitive: boolean;
  /** Before a turn that failed is tried once more. */
  retryDelayMs?: number;
  /** One "minute" of the time limits; tests make it short. */
  minuteMs?: number;
}

interface Row {
  id: string;
  workspace_id: string;
  status: string;
  run_json: string;
}

/** Ends the driver: the loop pauses with this reason, and the round at work is not kept. */
class Halt extends Error {
  constructor(readonly reason: LoopReason) {
    super(reason.text);
  }
}

type TurnEnd = { kind: 'ended'; stopReason: string; /** Why ADE ended the turn itself. */ limit: string | null } | { kind: 'quota'; text: string; /** Overloaded or too many requests at once: worth another try soon. */ passing: boolean } | { kind: 'gone'; text: string };

const nowIso = () => new Date().toISOString();
const tailText = (t: string, n: number) => (t.length > n ? t.slice(-n) : t);

/**
 * PL-22 Loops: drives a run. Each CLI of each agent step has one session with its own worktree for the whole loop; a
 * round puts the kept work into it, sends the prompt, snapshots what came out, puts protected files back and runs the
 * checks there. What a round means is decided by `judgeRound` and `limitReached` in session-core. Nothing lands: the end
 * leaves one ordinary session whose diff is the whole loop.
 */
export class LoopRunService {
  private readonly active = new Map<string, { abort: AbortController; done: Promise<void> }>();
  /** Runs whose user action is being carried out, so two of them never touch one worktree at once. */
  private readonly acting = new Set<string>();
  /** Sessions whose turn the loop is waiting for; only then may the user add a message. */
  private readonly turning = new Set<string>();
  private disposed = false;

  constructor(private readonly deps: LoopRunDeps) {}

  // ------------------------------------------------------------------ storage

  private save(run: LoopRun) {
    this.deps.repos.db.run(
      `INSERT INTO loop_runs (id, workspace_id, status, run_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET status = excluded.status, run_json = excluded.run_json, updated_at = excluded.updated_at`,
      run.id,
      run.workspaceId,
      run.status,
      JSON.stringify(run),
      run.createdAt,
      nowIso(),
    );
    if (!this.disposed) this.deps.bus.emit('loops.changed', { workspaceId: run.workspaceId, runId: run.id, run });
  }

  private parse(r: Row): LoopRun | null {
    try {
      return LoopRunSchema.parse(JSON.parse(r.run_json));
    } catch {
      return null;
    }
  }

  get(runId: string): LoopRun | null {
    const r = this.deps.repos.db.get<Row>('SELECT * FROM loop_runs WHERE id = ?', runId);
    return r ? this.parse(r) : null;
  }

  private require(runId: string): LoopRun {
    const run = this.get(runId);
    if (!run) throw new RpcError('not_found', 'That loop is no longer kept.');
    return run;
  }

  /** Changes one run, read fresh, so the driver and the user's edits never overwrite each other. */
  private update(runId: string, change: (run: LoopRun) => void): LoopRun {
    const run = this.require(runId);
    change(run);
    this.save(run);
    return run;
  }

  /** Live runs always, then the newest ended ones. */
  list(workspaceId: string): LoopRun[] {
    return this.deps.repos.db
      .all<Row>("SELECT * FROM loop_runs WHERE workspace_id = ? ORDER BY status IN ('running', 'paused') DESC, created_at DESC LIMIT ?", workspaceId, LOOP_LIMITS.runs)
      .flatMap((r) => this.parse(r) ?? []);
  }

  private root(workspaceId: string): string {
    const ws = this.deps.repos.workspaces.get(workspaceId);
    if (!ws) throw new RpcError('not_found', 'Unknown workspace');
    if (ws.remote) throw new RpcError('remote_unsupported', 'Loops do not run on remote workspaces yet.');
    return ws.rootPath;
  }

  private audit(run: LoopRun, action: string, detail: Record<string, unknown> = {}) {
    this.deps.repos.audit.append({ workspaceId: run.workspaceId, sessionId: run.keptSessionId, actor: 'user', action, detail: { runId: run.id, name: run.recipe.name, ...detail } });
  }

  async choices(workspaceId: string): Promise<LoopChoices> {
    const advertised = this.deps.repos.settings.get<Record<string, { models: { id: string; name: string }[]; version: string | null }>>(ADVERTISED_KEY, {});
    const statuses = await this.deps.agents().catch(() => [] as AgentStatus[]);
    const { configIds } = this.deps.checks.settings(workspaceId);
    const sandbox = await this.deps.sandboxStatus().catch(() => null);
    return {
      agents: statuses.map((a) => ({
        agentId: a.id,
        label: a.label,
        reason: a.health === 'not-installed' ? 'not installed' : a.health === 'needs-sign-in' ? 'needs you to sign in' : null,
        version: a.version ?? advertised[a.id]?.version ?? null,
        models: editModels(advertised[a.id]?.models ?? [], modelListEdit(this.deps.repos.settings.raw(MODEL_LISTS_SETTING), a.id)),
        fullAccess: a.fullAccessWithoutSandbox === true,
      })),
      checks: this.deps.repos.runs.configs(workspaceId).map((c) => ({ id: c.id, name: c.name, command: c.command, cwd: c.cwd, chosen: configIds.includes(c.id) })),
      concurrencyCap: this.deps.sessions.concurrencyCap(),
      sandboxAvailable: !!sandbox?.available && sandbox.kind !== 'none',
    };
  }

  // ------------------------------------------------------------------ what the user does

  async start(input: { workspaceId: string; recipe: LoopRecipe }): Promise<LoopRun> {
    const root = this.root(input.workspaceId);
    const { recipe } = input;
    const problems = recipeProblems(recipe);
    if (problems.length) throw new RpcError('invalid', problems.join(' '));
    await this.installed(recipe.steps);
    const base = await revParse(root, 'HEAD').catch(() => {
      throw new RpcError('no_commit', 'The repository needs at least one commit before a loop can start.');
    });
    const run: LoopRun = {
      id: randomUUID(),
      workspaceId: input.workspaceId,
      recipe,
      status: 'running',
      reason: null,
      createdAt: nowIso(),
      endedAt: null,
      baseCommit: base,
      headCommit: base,
      protectCommit: base,
      keptSessionId: null,
      baseline: null,
      best: null,
      rounds: [],
      stuckRounds: 0,
      handovers: 0,
      notes: [],
      steer: null,
      pauseAfter: false,
      activeMs: 0,
      runningSince: nowIso(),
      nextAt: null,
      conversations: {},
    };
    this.save(run);
    this.audit(run, 'loop.started', { steps: recipe.steps.map((s) => s.kind), rounds: recipe.stop.rounds, minutes: recipe.stop.minutes, profile: recipe.permissionProfile });
    this.drive(run.id);
    return run;
  }

  private async installed(steps: readonly LoopStep[]) {
    const statuses = await this.deps.agents().catch(() => [] as AgentStatus[]);
    for (const a of steps.flatMap((s) => (isAgentStep(s) ? s.agents : []))) {
      const st = statuses.find((x) => x.id === a.agentId);
      if (!st || st.health === 'not-installed') throw new RpcError('agent_unavailable', `${AGENT_LABELS[a.agentId]} is not installed.`);
    }
  }

  /** Other steps, CLIs or checks from the next round on; the rounds and the work stay. */
  async change(runId: string, steps: LoopStep[]): Promise<LoopRun> {
    return this.whilePaused(runId, async (run) => {
      const metric = (all: readonly LoopStep[]) => all.find((s) => s.kind === 'check' && s.metric);
      const recipe: LoopRecipe = { ...run.recipe, steps, keep: metric(steps) ? run.recipe.keep : 'always' };
      const problems = recipeProblems(recipe);
      if (problems.length) throw new RpcError('invalid', problems.join(' '));
      await this.installed(steps);
      const updated = this.update(runId, (r) => {
        // A number measured another way cannot be compared with the old best.
        if (JSON.stringify(metric(steps)) !== JSON.stringify(metric(r.recipe.steps))) r.best = null;
        r.recipe = recipe;
        if (!r.rounds.length) r.baseline = null;
        r.reason = { kind: 'user', text: 'You changed the steps. Resume runs the next round with them.' };
      });
      this.audit(updated, 'loop.changed', { steps: steps.map((s) => s.kind) });
      this.deps.sessions.refreshInbox();
      return updated;
    });
  }

  /** While the loop works between a session's turns (snapshots, checks), a message there would change files under it. */
  guardPrompt(sessionId: string): void {
    const runId = this.deps.repos.sessions.get(sessionId)?.loopRunId;
    if (runId && this.get(runId)?.status === 'running' && !this.turning.has(sessionId)) throw new RpcError('busy', 'This session belongs to a loop that is at another step. Tell the next round on the Loops page, or pause the loop first.');
  }

  async pause(runId: string, now: boolean): Promise<LoopRun> {
    const run = this.require(runId);
    if (run.status !== 'running') return run;
    if (!now && !run.nextAt) return this.update(runId, (r) => void (r.pauseAfter = !r.pauseAfter));
    await this.halt(runId, { kind: 'user', text: 'You paused it.' });
    return this.require(runId);
  }

  /** Stops the driver and waits until it has put the work back to the last kept round. */
  private async halt(runId: string, reason: LoopReason) {
    const driver = this.active.get(runId);
    if (!driver) return;
    driver.abort.abort(new Halt(reason));
    await driver.done;
  }

  /** One user action at a time on a run that is not running. */
  private async whilePaused<T>(runId: string, act: (run: LoopRun) => Promise<T>): Promise<T> {
    if (this.acting.has(runId)) throw new RpcError('busy', 'The loop is still busy with what you asked before.');
    this.acting.add(runId);
    try {
      const run = this.require(runId);
      if (run.status !== 'paused') throw new RpcError('busy', run.status === 'running' ? 'Pause the loop first.' : 'This loop has ended.');
      const busy = Object.values(run.conversations).find((id) => this.deps.sessions.isBusy(id));
      if (busy) throw new RpcError('busy', 'One of the loop’s sessions is still working. Wait for its turn to end or cancel it.');
      return await act(run);
    } finally {
      this.acting.delete(runId);
    }
  }

  async resume(input: { runId: string; rounds: number; minutes: number; costUsd: number; tokens: number; fresh: boolean; steer: string | null }): Promise<LoopRun> {
    return this.whilePaused(input.runId, async (before) => {
      const stop = { ...before.recipe.stop };
      stop.rounds = Math.min(LOOP_LIMITS.rounds, stop.rounds + input.rounds);
      stop.minutes = Math.min(LOOP_LIMITS.minutes, stop.minutes + input.minutes);
      if (stop.costUsd !== null) stop.costUsd = Math.min(10_000, stop.costUsd + input.costUsd);
      if (stop.tokens !== null) stop.tokens = Math.min(1_000_000_000, stop.tokens + input.tokens);
      const limit = this.limit({ ...before, recipe: { ...before.recipe, stop } }, true);
      if (limit) throw new RpcError('invalid', `${limit.text} Give the loop more before it goes on.`);
      await this.takeUserEdits(input.runId);
      if (input.fresh) {
        const kept = this.require(input.runId).keptSessionId;
        for (const id of Object.values(before.conversations)) if (id !== kept) await this.drop(id);
      }
      const run = this.update(input.runId, (r) => {
        r.recipe.stop = stop;
        r.status = 'running';
        r.reason = null;
        r.stuckRounds = 0;
        r.pauseAfter = false;
        r.runningSince = nowIso();
        if (input.fresh) r.conversations = {};
        if (input.steer?.trim()) r.steer = input.steer.trim();
      });
      this.audit(run, 'loop.resumed', { rounds: input.rounds, minutes: input.minutes, fresh: input.fresh });
      this.drive(run.id);
      return run;
    });
  }

  /** What the user changed in the kept session's worktree while the loop was paused becomes part of the work. */
  private async takeUserEdits(runId: string): Promise<void> {
    const run = this.require(runId);
    const kept = this.worktreeOf(run.keptSessionId);
    if (!kept) return;
    const now = await snapshot(kept, null, 'ADE loop: edits while paused');
    if ((await this.tree(kept, now)) === (await this.tree(kept, run.headCommit))) return;
    await git(['update-ref', `${loopRefPrefix(runId)}edits-${Date.now()}`, now], { cwd: kept });
    this.update(runId, (r) => {
      r.headCommit = now;
      r.protectCommit = now;
    });
  }

  steer(runId: string, text: string | null): LoopRun {
    const run = this.require(runId);
    if (run.status !== 'running' && run.status !== 'paused') throw new RpcError('busy', 'This loop has ended.');
    return this.update(runId, (r) => void (r.steer = text?.trim() || null));
  }

  async goBack(runId: string, n: number): Promise<LoopRun> {
    return this.whilePaused(runId, async (run) => {
      const target = n === 0 ? run.baseCommit : run.rounds.find((r) => r.n === n)?.commit;
      if (!target) throw new RpcError('not_found', `Round ${n} has no kept files.`);
      await this.takeUserEdits(runId); // kept under a ref, so nothing the user wrote is lost
      const kept = this.worktreeOf(run.keptSessionId);
      if (kept) await restoreSnapshot(kept, target);
      const updated = this.update(runId, (r) => {
        r.headCommit = target;
        r.protectCommit = target;
        // The best number is the one the kept rounds up to here reached.
        const metric = r.recipe.steps.find((s): s is CheckLoopStep => s.kind === 'check' && !!s.metric);
        if (metric) {
          const value = n === 0 ? r.baseline?.find((s) => s.stepId === metric.id)?.value : r.rounds[n - 1]?.steps.find((s) => s.stepId === metric.id)?.value;
          r.best = value ?? null;
        }
        for (const x of r.rounds) {
          if (x.n > n) x.dropped = true;
          else if (x.n === n) delete x.dropped;
        }
        r.reason = { kind: 'user', text: n === 0 ? 'You went back to the start.' : `You went back to the files of round ${n}.` };
      });
      this.audit(updated, 'loop.wentBack', { round: n });
      return updated;
    });
  }

  notes(runId: string, notes: { id: string | null; text: string; carried: boolean }[]): LoopRun {
    return this.update(runId, (r) => {
      r.notes = notes
        .filter((n) => n.text.trim())
        .slice(0, LOOP_LIMITS.notes)
        .map((n) => {
          const known = r.notes.find((x) => x.id === n.id);
          const text = n.text.trim();
          return known ? { ...known, text, carried: n.carried } : { id: randomUUID(), text, by: 'user', agentId: null, sessionId: null, rounds: [], carried: n.carried, lessonId: null };
        });
    });
  }

  /** PL-23: only the user turns a note into a lesson, with the words and the route they chose. */
  addLesson(input: { runId: string; noteId: string; text: string; route: LessonRoute; scope?: LessonScope }): LoopRun {
    const run = this.require(input.runId);
    const note = run.notes.find((n) => n.id === input.noteId);
    if (!note) throw new RpcError('not_found', 'That note is no longer in the loop.');
    if (note.lessonId) throw new RpcError('invalid', 'This note is a lesson already.');
    const session = note.sessionId ? this.deps.repos.sessions.get(note.sessionId) : null;
    const occasions: LessonOccasion[] = session
      ? note.rounds.slice(0, 5).map((n) => ({ sessionId: session.id, sessionTitle: `${run.recipe.name}, round ${n}`, agentId: note.agentId ?? session.agentId, ts: run.rounds[n - 1]?.endedAt ?? run.createdAt, origin: 'loop', text: note.text }))
      : [];
    const lesson = this.deps.lessons().adopt(run.workspaceId, 'manual', { text: input.text, scope: input.scope, route: input.route, pattern: null }, occasions);
    return this.update(input.runId, (r) => {
      const n = r.notes.find((x) => x.id === input.noteId);
      if (n) n.lessonId = lesson.id;
    });
  }

  /** The user takes the work as it is: the kept session becomes an ordinary one to review and land. */
  async finish(runId: string): Promise<LoopRun> {
    return this.whilePaused(runId, async () => {
      await this.takeUserEdits(runId);
      const now = this.require(runId);
      if (now.headCommit !== now.baseCommit && !this.worktreeOf(now.keptSessionId)) {
        // Its session was discarded by hand; the work itself is still under the loop's refs, so it gets a new one.
        const first = now.recipe.steps.find((s): s is AgentLoopStep => s.kind === 'work')!;
        const session = await this.sessionFor(now, first, agentFor(first, now.rounds.length, now.handovers), new AbortController().signal);
        this.update(runId, (r) => void (r.keptSessionId = session.id));
      }
      await this.end(runId, 'done', { kind: 'user', text: 'You took the work as it is.' });
      const run = this.require(runId);
      this.audit(run, 'loop.finished');
      return run;
    });
  }

  /** Gives up: every session of the loop is discarded (each keeps its patch), and the rounds stay until the loop is deleted. */
  async stop(runId: string): Promise<LoopRun> {
    const reason: LoopReason = { kind: 'user', text: 'You stopped it. Nothing was kept as a session.' };
    await this.halt(runId, reason);
    if (this.require(runId).status === 'done') return this.require(runId);
    return this.whilePaused(runId, async () => {
      await this.end(runId, 'stopped', reason);
      const run = this.require(runId);
      this.audit(run, 'loop.stopped');
      return run;
    });
  }

  async remove(runId: string): Promise<void> {
    const run = this.require(runId);
    if (run.status === 'running' || run.status === 'paused') throw new RpcError('busy', 'End the loop before deleting it.');
    const root = this.deps.repos.workspaces.get(run.workspaceId)?.rootPath;
    for (const id of this.openSessions(runId)) await this.drop(id); // one that could not be discarded at the end
    const ids = [...new Set(run.rounds.flatMap((r) => r.steps.flatMap((s) => (s.sessionId && s.sessionId !== run.keptSessionId ? [s.sessionId] : []))))];
    const deleted = ids.length ? this.deps.repos.sessions.deleteEnded(run.workspaceId, ids) : [];
    if (root && existsSync(root)) {
      for (const id of deleted) await deleteRefs(root, `refs/ade/checkpoints/${id}/`).catch(() => undefined);
      await deleteRefs(root, loopRefPrefix(runId)).catch(() => undefined);
    }
    this.deps.repos.db.run('DELETE FROM loop_runs WHERE id = ?', runId);
    this.audit({ ...run, keptSessionId: null }, 'loop.deleted', { sessions: deleted.length });
    if (!this.disposed) this.deps.bus.emit('loops.changed', { workspaceId: run.workspaceId, runId, run: null });
  }

  /** A loop that paused by itself waits for the user in Needs you. */
  inbox(): NeedsYouItem[] {
    const shown = new Set(this.deps.repos.workspaces.shown().map((w) => w.id));
    return this.deps.repos.db
      .all<Row>("SELECT * FROM loop_runs WHERE status = 'paused'")
      .flatMap((row) => this.parse(row) ?? [])
      .filter((r) => shown.has(r.workspaceId) && r.reason?.kind !== 'user')
      .map((r) => ({ id: `loop-run:${r.id}`, sessionId: r.keptSessionId ?? '', sessionTitle: r.recipe.name, kind: 'paused', title: r.reason?.text ?? 'The loop paused', createdAt: r.rounds.at(-1)?.endedAt ?? r.createdAt, loopRunId: r.id, workspaceId: r.workspaceId }));
  }

  // ------------------------------------------------------------------ driving

  private drive(runId: string) {
    const abort = new AbortController();
    const done = this.rounds(runId, abort.signal)
      .catch(async (err: unknown) => {
        const reason: LoopReason = err instanceof Halt ? err.reason : { kind: 'error', text: err instanceof Error ? err.message.slice(0, 500) : 'Something went wrong.' };
        await this.settle(runId, reason);
      })
      .catch((err: unknown) => console.error('[host] loop', err))
      .finally(() => {
        if (this.active.get(runId)?.abort === abort) this.active.delete(runId);
        if (!this.disposed) this.deps.sessions.refreshInbox();
      });
    this.active.set(runId, { abort, done });
  }

  private limit(run: LoopRun, between: boolean): LoopReason | null {
    // Tests shorten a minute; the rule itself counts real ones.
    const scale = 60_000 / (this.deps.minuteMs ?? 60_000);
    return limitReached({ ...run, activeMs: activeMs(run, Date.now()) * scale, runningSince: null }, Date.now(), between);
  }

  private async rounds(runId: string, signal: AbortSignal): Promise<void> {
    for (;;) {
      signal.throwIfAborted();
      let run = this.require(runId);
      const limit = this.limit(run, true);
      if (limit) {
        // A loop nothing can finish is done when its rounds are over; any other asks.
        if (limit.kind === 'rounds' && this.openEnded(run.recipe)) return this.end(runId, 'done', limit);
        return this.settle(runId, limit);
      }
      if (run.pauseAfter) return this.settle(runId, { kind: 'user', text: 'You paused it after the round.' });
      const last = run.rounds.at(-1);
      if (run.recipe.everyMinutes && last?.endedAt && last.outcome !== 'interrupted') {
        const at = Date.parse(last.startedAt) + run.recipe.everyMinutes * (this.deps.minuteMs ?? 60_000);
        if (at > Date.now()) {
          this.update(runId, (r) => void (r.nextAt = new Date(at).toISOString()));
          await this.wait(at - Date.now(), signal).finally(() => this.update(runId, (r) => void (r.nextAt = null)));
          continue;
        }
      }
      run = this.require(runId);
      const end = await this.round(run, signal);
      if (end?.kind === 'met') return this.end(runId, 'done', end);
      if (end) return this.settle(runId, end);
    }
  }

  private openEnded(r: LoopRecipe): boolean {
    return !r.steps.some((s) => s.kind === 'review' || s.kind === 'backlog' || s.kind === 'check') || r.steps.some((s) => s.kind === 'check' && s.metric?.target === null);
  }

  private wait(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const stop = () => {
        clearTimeout(t);
        reject(signal.reason);
      };
      const t = setTimeout(() => {
        signal.removeEventListener('abort', stop);
        resolve();
      }, ms);
      if (signal.aborted) stop();
      else signal.addEventListener('abort', stop, { once: true });
    });
  }

  private async round(run: LoopRun, outer: AbortSignal): Promise<LoopReason | null> {
    const runId = run.id;
    const n = run.rounds.length + 1;
    const first = run.recipe.steps.find((s): s is AgentLoopStep => s.kind === 'work')!;

    // The time limit also ends a step at work.
    const abort = new AbortController();
    const forward = () => abort.abort(outer.reason);
    outer.addEventListener('abort', forward, { once: true });
    const left = run.recipe.stop.minutes * (this.deps.minuteMs ?? 60_000) - activeMs(run, Date.now());
    const clock = setTimeout(() => abort.abort(new Halt({ kind: 'minutes', text: `The limit of ${run.recipe.stop.minutes} minutes is reached.` })), Math.min(Math.max(0, left), 2 ** 31 - 1));
    const signal = abort.signal;
    try {
      // The checks before the first round: what is failing already, and the number to beat.
      if (!run.baseline && run.recipe.steps.some((s) => s.kind === 'check')) {
        const session = await this.sessionFor(run, first, agentFor(first, n, run.handovers), signal);
        const results: LoopStepResult[] = [];
        for (const s of run.recipe.steps) if (s.kind === 'check') results.push(await this.check(s, session, run.headCommit, signal));
        run = this.update(runId, (r) => {
          r.baseline = results;
          r.best = results.find((x) => x.value !== null)?.value ?? null;
          r.conversations[conversationKey(first, agentFor(first, n, r.handovers))] = session.id;
        });
        await restoreSnapshot(session.worktreePath!, run.headCommit);
        const ask = run.rounds.length ? null : baselineReason(run.recipe, results);
        if (ask) return ask;
      }

      const steer = run.steer;
      this.update(runId, (r) => {
        r.rounds.push({ n, startedAt: nowIso(), endedAt: null, outcome: 'running', why: '', steps: [], files: 0, added: 0, removed: 0, commit: null, tree: null, restored: [], checkFiles: [], progress: false, steer });
        r.steer = null;
      });

      const start = run.headCommit;
      let work = { commit: start, session: null as Session | null };
      const restored = new Set<string>();
      let broken = false;
      for (const step of run.recipe.steps) {
        signal.throwIfAborted();
        if (isAgentStep(step)) {
          if (step.kind === 'review' && broken) {
            this.record(runId, { ...this.blank(step), status: 'skipped', summary: 'Skipped: a check before it failed.', endedAt: nowIso() });
            continue;
          }
          const limit = this.limit(this.require(runId), false);
          if (limit) throw new Halt(limit);
          const session = await this.agent(runId, step, n, work.commit, steer, signal);
          if (step.kind === 'work') {
            const kept = await this.snapshotWork(runId, session, restored);
            work = { commit: kept, session };
            broken = false;
          }
        } else if (step.kind === 'check') {
          const result = await this.check(step, work.session!, work.commit, signal, (r) => this.record(runId, r));
          this.record(runId, result);
          if (!step.metric && result.status === 'failed') broken = true;
        } else {
          this.record(runId, await this.backlog(step, work.session!));
        }
      }
      // A check that ran before later work says nothing about the files as they are now.
      const lastWork = run.recipe.steps.findLastIndex((s) => s.kind === 'work');
      const stale = run.recipe.steps.slice(0, lastWork).filter((s) => s.kind === 'check' || s.kind === 'backlog');
      for (const s of stale) this.record(runId, s.kind === 'check' ? await this.check(s, work.session!, work.commit, signal, (r) => this.record(runId, r)) : await this.backlog(s, work.session!));
      signal.throwIfAborted();

      const cwd = work.session!.worktreePath!;
      await git(['update-ref', roundRef(runId, n), work.commit], { cwd });
      const [changes, tree] = await Promise.all([changedFiles(cwd, start, work.commit), this.tree(cwd, work.commit)]);
      const now = this.require(runId);
      const steps = now.rounds[n - 1]!.steps;
      const judged = judgeRound({ ...now, rounds: now.rounds.slice(0, -1) }, { steps, files: changes.length, tree, restored: [...restored] });
      const head = judged.outcome === 'reverted' ? start : work.commit;
      // Whatever a check wrote, or a round that is taken back, goes; the kept worktree holds exactly the kept work.
      await restoreSnapshot(cwd, head);
      this.update(runId, (r) => {
        Object.assign(r.rounds[n - 1]!, {
          endedAt: nowIso(),
          outcome: judged.outcome,
          why: judged.why,
          files: changes.length,
          added: changes.reduce((a, c) => a + c.additions, 0),
          removed: changes.reduce((a, c) => a + c.deletions, 0),
          commit: work.commit,
          tree,
          restored: [...restored],
          checkFiles: checkFilesAmong(changes.map((c) => c.path)),
          progress: judged.progress,
        } satisfies Partial<LoopRound>);
        r.best = judged.best;
        r.stuckRounds = judged.progress ? 0 : r.stuckRounds + 1;
        if (!judged.progress) r.handovers++;
        r.headCommit = head;
        r.keptSessionId = work.session!.id;
      });
      // The session that held the work before is still a CLI's of some step, or nobody's.
      const after = this.require(runId);
      if (now.keptSessionId && now.keptSessionId !== after.keptSessionId && !Object.values(after.conversations).includes(now.keptSessionId)) await this.drop(now.keptSessionId);
      return judged.end;
    } catch (err) {
      throw signal.aborted && !(err instanceof Halt) ? (signal.reason as unknown) : err;
    } finally {
      clearTimeout(clock);
      outer.removeEventListener('abort', forward);
    }
  }

  private blank(step: LoopStep, agent: LoopAgent | null = null, sessionId: string | null = null): LoopStepResult {
    return { stepId: step.id, name: step.name, kind: step.kind, agent, sessionId, status: 'running', summary: '', output: '', value: null, startedAt: nowIso(), endedAt: null, tokens: null, costUsd: null };
  }

  /** Puts a step's result into the round at work; one that ran before in this round is replaced. */
  private record(runId: string, result: LoopStepResult) {
    this.update(runId, (r) => {
      const steps = r.rounds.at(-1)!.steps;
      const at = steps.findIndex((s) => s.stepId === result.stepId);
      if (at < 0) steps.push(result);
      else steps[at] = result;
    });
  }

  private worktreeOf(sessionId: string | null): string | null {
    const s = sessionId ? this.deps.repos.sessions.get(sessionId) : null;
    return s && !isTerminal(s.state) && s.worktreePath && existsSync(s.worktreePath) ? s.worktreePath : null;
  }

  private tree = async (cwd: string, commit: string) => (await git(['rev-parse', `${commit}^{tree}`], { cwd })).trim();

  /** Every session of a run that has not ended, whether or not the run still names it. */
  private openSessions(runId: string): string[] {
    return this.deps.repos.db.all<{ id: string }>('SELECT id FROM sessions WHERE loop_run_id = ? AND ended_at IS NULL', runId).map((r) => r.id);
  }

  private async drop(sessionId: string): Promise<void> {
    const s = this.deps.repos.sessions.get(sessionId);
    if (s && !isTerminal(s.state)) await this.deps.discard(sessionId).catch((err: unknown) => console.error('[host] loop: discard', err));
  }

  // ------------------------------------------------------------------ one agent step

  /** The session of a CLI in a step: the one from an earlier round when it can go on, or a new one, ready and idle. */
  private async sessionFor(run: LoopRun, step: AgentLoopStep, a: LoopAgent, signal: AbortSignal): Promise<Session> {
    const known = run.conversations[conversationKey(step, a)];
    const maxTurns = this.deps.sessions.limits().maxTurns;
    if (known) {
      const s = this.deps.repos.sessions.get(known);
      const fits = s && s.loopRunId === run.id && this.worktreeOf(known) && (s.state === 'ready' || (s.state === 'interrupted' && step.memory === 'continue' && s.agentSessionId));
      if (fits && (maxTurns === null || this.deps.repos.turns.list(known).length < maxTurns)) return s;
      if (s && known !== run.keptSessionId) await this.drop(known);
    }
    const r = run.recipe;
    const created = await this.deps.sessions.create(
      {
        workspaceId: run.workspaceId,
        agentId: a.agentId,
        title: `${r.name}: ${step.name}`.slice(0, 200),
        prompt: [],
        permissionProfile: step.kind === 'review' ? 'read-only' : r.permissionProfile,
        baseRef: run.baseCommit,
        ...(a.modelId ? { modelId: a.modelId } : {}),
        ...(r.fullAccess && r.permissionProfile === 'autonomous' && step.kind === 'work' ? { fullAccess: true } : {}),
      },
      { loopRunId: run.id },
    );
    this.update(run.id, (x) => void (x.conversations[conversationKey(step, a)] = created.id));
    await new Promise<void>((resolve, reject) => {
      const look = (s: Session) => {
        if (s.id !== created.id) return;
        if (s.state === 'ready') finish(resolve);
        else if (s.state === 'interrupted' || isTerminal(s.state)) finish(() => reject(new Halt({ kind: 'error', text: `${AGENT_LABELS[a.agentId]} could not start: ${this.lastReason(created.id)}` })));
      };
      const off = this.deps.bus.on('session.changed', ({ session }) => look(session));
      const stop = () => finish(() => reject(signal.reason));
      const finish = (then: () => void) => {
        off();
        signal.removeEventListener('abort', stop);
        then();
      };
      signal.addEventListener('abort', stop, { once: true });
      if (signal.aborted) stop();
      else look(this.deps.repos.sessions.require(created.id));
    });
    return this.deps.repos.sessions.require(created.id);
  }

  private lastReason(sessionId: string): string {
    const e = this.deps.repos.events.listOfTypes(sessionId, ['session.state_changed']).at(-1);
    return (e?.type === 'session.state_changed' && e.reason) || 'it stopped.';
  }

  /** Runs one agent step. A CLI at its usage limit hands over to the next one of the step; none left pauses the loop. */
  private async agent(runId: string, step: AgentLoopStep, n: number, from: string, steer: string | null, signal: AbortSignal): Promise<Session> {
    const run = this.require(runId);
    const at = step.agents.indexOf(agentFor(step, n, run.handovers));
    let limited = '';
    // What earlier CLIs of this step spent before their limit counts too.
    let prior: { tokens: number | null; costUsd: number | null } = { tokens: null, costUsd: null };
    const plus = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : a + b);
    for (let i = 0; i < step.agents.length; i++) {
      const a = step.agents[(at + i) % step.agents.length]!;
      this.record(runId, { ...this.blank(step, a), ...prior, summary: limited });
      const session = await this.sessionFor(this.require(runId), step, a, signal);
      const result = { ...this.blank(step, a, session.id), ...prior, summary: limited };
      this.record(runId, result);
      const cwd = session.worktreePath!;
      if (step.kind === 'work') await this.keepLeftovers(this.require(runId), session, from, n);
      await restoreSnapshot(cwd, from);
      const files = step.kind === 'review' ? (await changedFiles(cwd, run.baseCommit, from)).map((c) => c.path) : [];
      const spoke = this.deps.repos.turns.list(session.id).length > 0;
      const again = spoke && step.memory === 'continue';
      const now = this.require(runId);
      let text = loopPrompt({ ...now, rounds: now.rounds.slice(0, -1) }, step, n, { again, steer, files, earlier: now.rounds.at(-1)?.steps ?? [] });
      if (!again && run.recipe.lessons) text += this.deps.sessions.lessonNotes?.(run.workspaceId, undefined)?.text.replace(/^/, '\n\n') ?? '';

      const startedMs = Date.now();
      const spentSoFar = () => {
        const usage = usageTurns({ id: session.id, agentId: a.agentId, events: this.deps.repos.events.listOfTypes(session.id, USAGE_EVENTS) }).filter((t) => t.at >= startedMs);
        const add = (pick: (t: (typeof usage)[number]) => number | null) => usage.reduce<number | null>((sum, t) => plus(sum, pick(t)), null);
        return { tokens: plus(prior.tokens, add((t) => (t.input === null && t.output === null ? null : (t.input ?? 0) + (t.output ?? 0)))), costUsd: plus(prior.costUsd, add((t) => t.cost)), endedAt: nowIso() };
      };
      let end: TurnEnd;
      try {
        end = await this.turn(session.id, text, spoke && !again, signal);
        if ((end.kind === 'ended' && end.stopReason === 'error') || (end.kind === 'quota' && end.passing)) {
          // Once more after a while: most failures of a turn are the provider's and pass.
          await this.wait(this.deps.retryDelayMs ?? 20_000, signal);
          end = await this.turn(session.id, 'The last turn ended with an error. Go on with the task from where you were.', false, signal);
        }
      } catch (err) {
        // Cut off: what was on its way is stopped first, and what it used still counts.
        if (!this.disposed) {
          await this.deps.sessions.quiet(session.id);
          this.record(runId, { ...result, ...spentSoFar(), status: 'stopped' });
        }
        throw err;
      }
      const spent = spentSoFar();
      if (end.kind === 'quota') {
        limited = `${AGENT_LABELS[a.agentId]} ${end.passing ? 'was overloaded' : 'reached its usage limit'}, so the next CLI took over.`;
        prior = { tokens: spent.tokens, costUsd: spent.costUsd };
        this.record(runId, { ...result, ...spent, status: 'stopped', summary: end.text });
        if (i === step.agents.length - 1) throw new Halt({ kind: 'quota', text: end.text });
        continue;
      }
      if (end.kind === 'gone' || end.stopReason === 'cancelled' || end.stopReason === 'error') {
        const why = end.kind === 'gone' ? end.text : end.limit ? `"${step.name}": ${end.limit}` : end.stopReason === 'cancelled' ? `The turn of "${step.name}" was cancelled.` : `The turn of "${step.name}" failed twice.`;
        this.record(runId, { ...result, ...spent, status: 'stopped', summary: why });
        throw new Halt({ kind: end.kind === 'ended' && end.stopReason === 'cancelled' && !end.limit ? 'user' : 'error', text: why });
      }
      const said = lastMessage(this.deps.repos.events.list(session.id));
      const learned = readLearned(said);
      if (learned.length) this.update(runId, (r) => void (r.notes = addNotes(r.notes, learned, { round: n, agentId: a.agentId, sessionId: session.id, id: randomUUID })));
      const summary = [limited, tailText(said.trim(), LOOP_LIMITS.summary)].filter(Boolean).join('\n\n');
      if (step.kind === 'review') {
        const verdict = readVerdict(said);
        this.record(runId, { ...result, ...spent, status: verdict.pass ? 'passed' : 'failed', summary: verdict.said ? summary : `${summary}\n\nIt gave no verdict, which does not count as a pass.`.trim() });
      } else this.record(runId, { ...result, ...spent, status: 'done', summary });
      return session;
    }
    throw new Error('A step has no CLI.');
  }

  /** Files in a worker's worktree that no round left there (the user's own, or a turn they started) are kept under a ref. */
  private async keepLeftovers(run: LoopRun, session: Session, from: string, n: number): Promise<void> {
    const cwd = session.worktreePath!;
    const now = await snapshot(cwd, null, 'ADE loop: files found before a round');
    const known = await Promise.all([from, run.headCommit, run.baseCommit].map((c) => this.tree(cwd, c)));
    const tree = await this.tree(cwd, now);
    if (!known.includes(tree) && !run.rounds.some((r) => r.tree === tree)) await git(['update-ref', `${loopRefPrefix(run.id)}found-${n}-${session.id.slice(0, 8)}`, now], { cwd });
  }

  /** Sends one message and waits until the session is at rest again, the user's own messages in between included. */
  private async turn(sessionId: string, text: string, fresh: boolean, signal: AbortSignal): Promise<TurnEnd> {
    const { bus, repos, sessions } = this.deps;
    signal.throwIfAborted();
    let quota: { text: string; passing: boolean } | null = null;
    let limit: string | null = null;
    let idle: NodeJS.Timeout | null = null;
    let settle!: (e: TurnEnd) => void;
    let fail!: (e: unknown) => void;
    const ended = new Promise<TurnEnd>((resolve, reject) => {
      settle = resolve;
      fail = reject;
    });
    ended.catch(() => undefined);
    const offs = [
      bus.on('session.event', (e: SessionEvent) => {
        if (e.sessionId !== sessionId) return;
        if (e.type === 'quota.reached' && (e.kind === 'busy' || e.kind === 'rate')) quota = { passing: true, text: `${AGENT_LABELS[e.agentId]} ${e.kind === 'busy' ? 'was overloaded' : 'had too many requests at once'}, twice in a row.` };
        else if (e.type === 'quota.reached') quota = { passing: false, text: `${AGENT_LABELS[e.agentId]} reached its usage limit${e.resetAt ? `, which resets at ${new Date(e.resetAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}.` };
        // HI-04: ADE ended the turn, not the user.
        if (e.type === 'notice' && /^The turn hit the \d+ minute limit/.test(e.text)) limit = e.text;
        if (e.type === 'turn.ended') {
          const { stopReason } = e;
          // The limit is recorded right after the turn; a message the user queued runs on.
          setTimeout(() => {
            if (quota) settle({ kind: 'quota', ...quota });
            else if (stopReason === 'cancelled' || (!sessions.hasActiveTurn(sessionId) && !repos.queue.list(sessionId).length)) settle({ kind: 'ended', stopReason, limit });
          }, 50);
        }
        // A message that could not be sent leaves the session idle with a full queue, and no turn ever ends.
        if (e.type === 'notice' && e.level !== 'info') {
          if (idle) clearTimeout(idle);
          idle = setTimeout(() => {
            const s = repos.sessions.get(sessionId);
            if (s && (s.state === 'ready' || s.state === 'interrupted') && !sessions.hasActiveTurn(sessionId) && repos.queue.list(sessionId).length) settle({ kind: 'gone', text: e.text });
          }, 1500);
        }
      }),
      bus.on('session.changed', ({ session }) => {
        if (session.id !== sessionId) return;
        if (session.state === 'interrupted') settle(quota ? { kind: 'quota', ...quota } : { kind: 'gone', text: `The session stopped: ${this.lastReason(sessionId)}` });
        else if (isTerminal(session.state)) settle({ kind: 'gone', text: 'The session was closed.' });
      }),
    ];
    const stop = () => {
      // When ADE closes, every session is interrupted anyway.
      if (!this.disposed) void sessions.cancelStep(sessionId).catch(() => undefined);
      fail(signal.reason);
    };
    signal.addEventListener('abort', stop, { once: true });
    this.turning.add(sessionId);
    try {
      if (fresh) await sessions.freshStart(sessionId, text, { sections: [], usedBefore: null, sizeBefore: null }, 'loop');
      else await sessions.prompt(sessionId, [{ type: 'text', text }], 'loop');
      return await ended;
    } finally {
      this.turning.delete(sessionId);
      for (const off of offs) off();
      if (idle) clearTimeout(idle);
      signal.removeEventListener('abort', stop);
    }
  }

  /** Snapshots what a work step left, after putting protected files back. */
  private async snapshotWork(runId: string, session: Session, restored: Set<string>): Promise<string> {
    const run = this.require(runId);
    const cwd = session.worktreePath!;
    let now = await snapshot(cwd, null, `ADE loop ${run.recipe.name}`);
    if (run.recipe.protect.length) {
      // Changed, deleted or moved away; a new file is the agent's own and stays.
      const touched = (await git(['diff', '--name-only', '--no-renames', '--diff-filter=MDT', '-z', run.protectCommit, now], { cwd })).split('\0').filter(Boolean);
      const back = touched.filter((p) => inFence(p, run.recipe.protect, this.deps.caseInsensitive));
      if (back.length) {
        const { failed } = await restorePaths(cwd, run.protectCommit, back);
        if (failed.length) throw new Halt({ kind: 'error', text: `Protected files could not be put back: ${failed.map((f) => f.path).join(', ')}.` });
        for (const p of back) restored.add(p);
        now = await snapshot(cwd, null, `ADE loop ${run.recipe.name}`);
      }
    }
    return now;
  }

  // ------------------------------------------------------------------ checks

  /**
   * Runs a check on the files of `commit`. What it writes is taken out again, so the next check sees the work and nothing
   * else; one that changes the work's own files (a formatter, a snapshot update) cannot pass on them.
   */
  private async check(step: CheckLoopStep, session: Session, commit: string, signal: AbortSignal, onStart?: (r: LoopStepResult) => void): Promise<LoopStepResult> {
    signal.throwIfAborted();
    const result = this.blank(step);
    onStart?.(result);
    const root = this.root(session.workspaceId);
    const wrapper = session.containment !== 'none' ? ((await this.deps.sandbox()?.wrapperFor(session, root)) ?? null) : null;
    const abort = new AbortController();
    const forward = () => abort.abort();
    signal.addEventListener('abort', forward, { once: true });
    let timedOut = false;
    const clock = setTimeout(() => {
      timedOut = true;
      abort.abort();
    }, step.minutes * (this.deps.minuteMs ?? 60_000));
    const ran = await runArgv([...step.command], { cwd: join(session.worktreePath!, step.cwd || '.'), resolve: this.deps.resolveCommand, wrapper, signal: abort.signal }).finally(() => {
      clearTimeout(clock);
      signal.removeEventListener('abort', forward);
    });
    signal.throwIfAborted();
    if (!ran) throw new Halt({ kind: 'error', text: `"${step.name}" could not run: ${step.command[0]} was not found.` });
    const output = plainOutput(ran.output);
    const cwd = session.worktreePath!;
    const after = await snapshot(cwd, null, 'ADE loop: after a check');
    let rewrote: string[] = [];
    if ((await this.tree(cwd, after)) !== (await this.tree(cwd, commit))) {
      rewrote = (await git(['diff', '--name-only', '--no-renames', '--diff-filter=MDT', '-z', commit, after], { cwd })).split('\0').filter(Boolean);
      await restoreSnapshot(cwd, commit);
    }
    if (rewrote.length && ran.code === 0 && !timedOut) {
      const some = `${rewrote.slice(0, 3).join(', ')}${rewrote.length > 3 ? ` and ${rewrote.length - 3} more` : ''}`;
      return { ...result, status: 'failed', summary: `It changed ${some} while it ran, so it did not check the work as it is. Use a command that only checks.`, output: tailText(output.trimEnd(), LOOP_LIMITS.output), endedAt: nowIso() };
    }
    const value = step.metric && ran.code === 0 && !timedOut ? readMetric(output, step.metric.pattern) : null;
    const passed = !timedOut && ran.code === 0 && (!step.metric || (value !== null && (step.metric.target === null || reachesTarget(value, step.metric))));
    const summary = timedOut
      ? `Stopped after ${step.minutes} ${step.minutes === 1 ? 'minute' : 'minutes'}.`
      : ran.code !== 0
        ? `Ended with exit code ${ran.code ?? 'none'}.`
        : step.metric
          ? value === null
            ? 'No number was found in its output.'
            : `Measured ${value}${step.metric.target !== null ? `, the target is ${step.metric.target}` : ''}.`
          : 'Passed.';
    return { ...result, status: passed ? 'passed' : 'failed', summary, output: tailText(output.trimEnd(), LOOP_LIMITS.output), value, endedAt: nowIso() };
  }

  private async backlog(step: Extract<LoopStep, { kind: 'backlog' }>, session: Session): Promise<LoopStepResult> {
    const text = await readFile(join(session.worktreePath!, step.path), 'utf8').catch(() => null);
    const { open, done } = countBacklog(text ?? '');
    const total = open + done;
    const summary = text === null ? `${step.path} is not there yet.` : !total ? `${step.path} has no list with boxes to tick.` : open ? `${open} of ${total} items are left.` : `All ${total} items are ticked.`;
    return { ...this.blank(step), status: total > 0 && !open ? 'passed' : 'failed', summary, value: total ? done : null, endedAt: nowIso() };
  }

  // ------------------------------------------------------------------ pausing and ending

  /** Pauses. A round that was at work is not kept: its files stay under a ref and the kept session gets its own back. */
  private async settle(runId: string, reason: LoopReason): Promise<void> {
    if (this.disposed) return; // recover() does this at the next start
    const run = this.require(runId);
    if (run.status !== 'running') return;
    await this.putBack(run);
    this.update(runId, (r) => {
      this.closeRound(r, reason.text);
      r.activeMs = activeMs(r, Date.now());
      r.runningSince = null;
      r.status = 'paused';
      r.pauseAfter = false;
      r.nextAt = null;
      r.reason = reason;
    });
    if (reason.kind !== 'user') this.notify(run, 'loop-paused', `Loop paused: ${run.recipe.name}`, reason.text);
  }

  private closeRound(r: LoopRun, why: string) {
    const round = r.rounds.at(-1);
    if (round?.outcome !== 'running') return;
    Object.assign(round, { outcome: 'interrupted', why, endedAt: nowIso() });
    for (const s of round.steps) if (s.status === 'running') Object.assign(s, { status: 'stopped', endedAt: nowIso() });
    // What the user wanted this round to know is said in the one that replaces it.
    r.steer ??= round.steer;
  }

  /** A round cut off left half-done files in its session: they are kept under a ref, and the kept work comes back. */
  private async putBack(run: LoopRun): Promise<void> {
    const round = run.rounds.at(-1);
    if (round?.outcome !== 'running') return;
    for (const id of new Set([...round.steps.flatMap((s) => (s.kind === 'work' && s.sessionId ? [s.sessionId] : [])), ...(run.keptSessionId ? [run.keptSessionId] : [])])) {
      await this.deps.sessions.quiet(id).catch(() => undefined);
      const cwd = this.worktreeOf(id);
      if (!cwd) continue;
      await snapshot(cwd, `${loopRefPrefix(run.id)}cut-off-${round.n}-${id.slice(0, 8)}`, 'ADE loop: a round that was cut off').catch(() => undefined);
      await restoreSnapshot(cwd, run.headCommit);
    }
  }

  private async end(runId: string, status: 'done' | 'stopped', reason: LoopReason): Promise<void> {
    const run = this.require(runId);
    const kept = status === 'done' ? this.worktreeOf(run.keptSessionId) : null;
    if (kept) await restoreSnapshot(kept, run.headCommit);
    const result = kept ? run.keptSessionId : null;
    for (const id of new Set([...this.openSessions(runId), ...Object.values(run.conversations)])) if (id !== result) await this.drop(id);
    if (result) {
      // From here on it is an ordinary session: it counts, it can be reviewed and it can land.
      const session = this.deps.repos.sessions.update(result, { loopRunId: null, title: run.recipe.name });
      this.deps.sessions.record(result, { type: 'notice', level: 'info', text: `This session holds the result of the loop "${run.recipe.name}" after ${run.rounds.length} ${run.rounds.length === 1 ? 'round' : 'rounds'}. Review it as a whole; nothing has landed.` });
      this.deps.bus.emit('session.changed', { workspaceId: run.workspaceId, session });
    }
    this.update(runId, (r) => {
      this.closeRound(r, reason.text);
      r.activeMs = activeMs(r, Date.now());
      r.runningSince = null;
      r.nextAt = null;
      r.status = status;
      r.reason = reason;
      r.endedAt = nowIso();
      r.keptSessionId = result;
      r.conversations = {};
    });
    if (reason.kind !== 'user') this.notify(run, 'loop-done', `Loop done: ${run.recipe.name}`, reason.text);
    this.deps.sessions.refreshInbox();
  }

  private notify(run: LoopRun, kind: 'loop-paused' | 'loop-done', title: string, body: string) {
    const sessionId = this.require(run.id).keptSessionId ?? Object.values(run.conversations).at(-1);
    if (sessionId) this.deps.bus.emit('notify', { sessionId, kind, title, body, ...(kind === 'loop-paused' ? { target: 'inbox' as const } : {}) });
  }

  // ------------------------------------------------------------------ lifecycle

  /** At start-up: a loop that was running reads paused; its cut-off round is put back and runs again after Resume. */
  async recover(): Promise<void> {
    // Before the first await, so before sessions are recovered: a prompt that waited for a slot is not sent for a loop
    // that reads paused.
    for (const { id } of this.deps.repos.db.all<{ id: string }>('SELECT id FROM sessions WHERE loop_run_id IS NOT NULL AND ended_at IS NULL')) for (const q of this.deps.repos.queue.list(id)) this.deps.repos.queue.remove(id, q.id);
    for (const row of this.deps.repos.db.all<Row>("SELECT * FROM loop_runs WHERE status = 'running'")) {
      const run = this.parse(row);
      if (!run) continue;
      await this.putBack(run).catch((err: unknown) => console.error('[host] loop: put back', err));
      const lastSeen = Math.max(...[run.runningSince ?? run.createdAt, ...run.rounds.flatMap((r) => [r.startedAt, r.endedAt, ...r.steps.flatMap((s) => [s.startedAt, s.endedAt])])].flatMap((t) => (t ? [Date.parse(t)] : [])));
      this.update(run.id, (r) => {
        this.closeRound(r, 'ADE closed while this round was at work.');
        // The time ADE was closed is not the loop's.
        r.activeMs = activeMs(r, lastSeen);
        r.runningSince = null;
        r.nextAt = null;
        r.status = 'paused';
        r.reason = { kind: 'closed', text: 'ADE closed while the loop was running.' };
      });
    }
    if (!this.disposed) this.deps.sessions.refreshInbox();
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    const drivers = [...this.active.values()];
    for (const d of drivers) d.abort.abort(new Halt({ kind: 'closed', text: 'ADE closed.' }));
    await Promise.all(drivers.map((d) => d.done));
  }
}

