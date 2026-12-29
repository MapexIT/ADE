import {
  AGENT_LABELS,
  PLAN_CONFLICT_MESSAGE,
  PLAN_LIMITS,
  RpcError,
  type AgentId,
  type AuditEntry,
  type CreateSessionInput,
  type PlanDraft,
  type PlanEvidence,
  type PlanFile,
  type PlanListItem,
  type PlanStarted,
  type PlanStartPreview,
  type PlanStartTask,
  type PlanTaskView,
  type PlanView,
  type RunConfig,
  type ScoreCell,
  type Session,
  type SessionEvent,
  type Turn,
} from '@ade/contracts';
import {
  givenTitle,
  agentHints,
  buildTaskPrompt,
  checkEvidence,
  evidenceComplete,
  fenceFrom,
  fencedYaml,
  forecastOverlaps,
  openCrossings,
  openedWave,
  planCounts,
  planStates,
  taskArea,
  validatePlan,
  type AttemptInput,
  type CheckRun,
  type PlanStateRow,
} from '@ade/session-core';
import type { EventBus } from './bus.ts';
import type { Database } from './db.ts';
import { parsePlan, PlanLinkRepo, PlanStore } from './plan-store.ts';
import type { SettingsRepo } from './repositories.ts';

/** Events of a linked session that change what the Plan page shows. */
const VIEW_EVENTS: ReadonlySet<SessionEvent['type']> = new Set(['run.finished', 'fence.set', 'fence.crossed', 'fence.restored', 'receipt.issued', 'receipt.checked', 'receipt.acknowledged', 'turn.ended']);
const EVIDENCE_EVENTS = ['run.finished', 'turn.ended', 'fence.set', 'fence.crossed', 'fence.restored'] as const;
/** Tracked files are read again after this long (or when a plan is saved). */
const FILES_TTL_MS = 5000;
const CHANGED_DELAY_MS = 150;
const notifiedKey = (workspaceId: string) => `plans.notified.${workspaceId}`;

export interface PlanDeps {
  db: Database;
  bus: EventBus;
  settings: SettingsRepo;
  workspaceRoot(workspaceId: string): string;
  session(sessionId: string): Session | null;
  turns(sessionId: string): Turn[];
  events(sessionId: string, types: readonly SessionEvent['type'][]): SessionEvent[];
  runConfigs(workspaceId: string): RunConfig[];
  /** `SessionService.create`: an ordinary session (worktree, cap, approvals: everything applies). */
  createSession(input: CreateSessionInput): Promise<Session>;
  /** `FenceService.set` (CN-10). */
  setFence(sessionId: string, globs: string[]): Promise<unknown>;
  notice(sessionId: string, text: string): void;
  audit(entry: Omit<AuditEntry, 'id' | 'ts'>): void;
  /** RV-16: the session's open receipt items, as sentences. */
  receiptItems(sessionId: string): string[];
  /** HI-14: the Scorecard's agent by area cells over all history. */
  scorecardCells(workspaceId: string): ScoreCell[];
  agents(): AgentId[];
  /** Asks one agent once, read-only (`host/one-shot.ts`), and returns its reply. */
  ask(agentId: AgentId, cwd: string, prompt: string): Promise<string>;
  git: {
    /** `git ls-files -z` of the checkout. */
    trackedFiles(root: string): Promise<string[]>;
    /** The tree of a commit. */
    tree(root: string, commit: string): Promise<string>;
  };
  /** True on Windows: patterns ignore case there, as fences do. */
  caseInsensitive: boolean;
}

/**
 * PL-08: plans of tasks, each started as an ordinary session. The plan file holds only what the user wrote; states,
 * waves, overlaps and evidence are derived here from the links, the sessions and stored events. ADE starts nothing
 * on its own: a finished wave sends one notification.
 */
export class PlanService {
  readonly store: PlanStore;
  readonly links: PlanLinkRepo;
  private readonly files = new Map<string, { at: number; list: string[]; truncated: boolean }>();
  private readonly trees = new Map<string, string>();
  private readonly pending = new Map<string, { timer: NodeJS.Timeout; sessionId: string; state: boolean }>();
  private readonly offs: (() => void)[];

  constructor(private readonly deps: PlanDeps) {
    this.store = new PlanStore(deps.workspaceRoot);
    this.links = new PlanLinkRepo(deps.db);
    this.offs = [
      deps.bus.on('session.changed', ({ session }) => this.touched(session.id, true)),
      deps.bus.on('session.event', (e) => {
        if (VIEW_EVENTS.has(e.type)) this.touched(e.sessionId, false);
      }),
    ];
  }

  dispose(): void {
    for (const off of this.offs) off();
    for (const p of this.pending.values()) clearTimeout(p.timer);
    this.pending.clear();
  }

  // ----------------------------------------------------------------------------------------- reading

  async list(workspaceId: string): Promise<PlanListItem[]> {
    const out: PlanListItem[] = [];
    for (const path of await this.store.names(workspaceId)) {
      const parsed = await this.store.read(workspaceId, path).catch((err: Error) => ({ plan: null, error: err.message }) as const);
      if (!parsed.plan) {
        out.push({ path, title: path, tasks: 0, landed: 0, error: parsed.error });
        continue;
      }
      const rows = this.rows(workspaceId, path, parsed.plan);
      out.push({ path, title: parsed.plan.title, tasks: rows.length, landed: rows.filter((r) => r.state === 'landed').length, error: null });
    }
    return out;
  }

  /**
   * PL-15: tasks of every valid plan that have not started yet (Ready or Blocked: no attempt that is not discarded)
   * and name paths, for Territory's Planned layer. Plans that cannot be read are skipped.
   */
  async pendingTasks(workspaceId: string): Promise<{ planPath: string; planTitle: string; taskId: string; title: string; paths: string[] }[]> {
    const out: { planPath: string; planTitle: string; taskId: string; title: string; paths: string[] }[] = [];
    for (const path of await this.store.names(workspaceId).catch(() => [] as string[])) {
      const parsed = await this.store.read(workspaceId, path).catch(() => null);
      if (!parsed?.plan) continue;
      for (const r of this.rows(workspaceId, path, parsed.plan)) {
        if ((r.state !== 'ready' && r.state !== 'blocked') || !r.task.paths.length) continue;
        out.push({ planPath: path, planTitle: parsed.plan.title, taskId: r.task.id, title: r.task.title, paths: [...r.task.paths] });
      }
    }
    return out;
  }

  /** A saved plan with the hash of the file it was read from (Save and Mark done send it back). */
  async get(workspaceId: string, path: string): Promise<PlanView> {
    const { plan, hash } = await this.loadWithHash(workspaceId, path);
    return { ...(await this.view(workspaceId, path, plan)), hash };
  }

  /** The full view of a plan as edited (saved or not): problems, waves, states, evidence and the overlap forecast. */
  async view(workspaceId: string, path: string | null, plan: PlanFile): Promise<PlanView> {
    const rows = path ? this.rows(workspaceId, path, plan) : planStates(plan, new Map());
    const configs = this.deps.runConfigs(workspaceId).map((c) => c.name);
    const files = await this.trackedFiles(workspaceId).catch(() => null);
    const overlaps = files ? forecastOverlaps(rows, files.list, this.deps.caseInsensitive) : new Map();
    const tasks: PlanTaskView[] = [];
    for (const r of rows) {
      tasks.push({
        task: r.task,
        state: r.state,
        wave: r.wave,
        blockedBy: r.blockedBy,
        attempts: r.attempts.slice(-PLAN_LIMITS.attempts).map(({ checkpoint: _checkpoint, ...a }) => a),
        evidence: await this.evidence(workspaceId, r, configs),
        overlaps: overlaps.get(r.task.id) ?? [],
        onTop: r.onTop,
        landAfter: r.landAfter,
      });
    }
    return {
      path,
      hash: null,
      plan,
      problems: validatePlan(plan),
      waves: Math.max(0, ...rows.map((r) => r.wave)),
      tasks,
      counts: planCounts(rows.map((r) => r.state)),
      checks: [...new Set(configs)].slice(0, 500),
      forecast: files ? { files: files.list.length, truncated: files.truncated } : null,
    };
  }

  /** A saved plan, refused when it cannot be read. */
  private async load(workspaceId: string, path: string): Promise<PlanFile> {
    return (await this.loadWithHash(workspaceId, path)).plan;
  }

  private async loadWithHash(workspaceId: string, path: string): Promise<{ plan: PlanFile; hash: string }> {
    const { text, hash } = await this.store.load(workspaceId, path);
    const parsed = parsePlan(text);
    if (!parsed.plan) throw new RpcError('invalid', `${path} is not a valid plan: ${parsed.error}`);
    return { plan: parsed.plan, hash };
  }

  /** The task states from the plan's linked sessions. */
  private rows(workspaceId: string, path: string, plan: PlanFile): PlanStateRow[] {
    const attempts = new Map<string, AttemptInput[]>();
    for (const link of this.links.forPlan(workspaceId, path)) {
      const s = this.deps.session(link.sessionId);
      if (!s) continue;
      const checkpoint = this.deps.turns(s.id).filter((t) => t.endCheckpoint).at(-1)?.endCheckpoint ?? null;
      const onTopOf = link.onTopOf ? (this.links.get(link.onTopOf)?.taskId ?? null) : null;
      attempts.set(link.taskId, [
        ...(attempts.get(link.taskId) ?? []),
        { sessionId: s.id, agentId: s.agentId, title: givenTitle(s), state: s.state, createdAt: s.createdAt, onTopOf: onTopOf && link.onTopOf ? { taskId: onTopOf, sessionId: link.onTopOf } : null, checkpoint },
      ]);
    }
    return planStates(plan, attempts);
  }

  private async trackedFiles(workspaceId: string) {
    const hit = this.files.get(workspaceId);
    if (hit && Date.now() - hit.at < FILES_TTL_MS) return hit;
    const all = await this.deps.git.trackedFiles(this.deps.workspaceRoot(workspaceId));
    const entry = { at: Date.now(), list: all.slice(0, PLAN_LIMITS.files), truncated: all.length > PLAN_LIMITS.files };
    this.files.set(workspaceId, entry);
    return entry;
  }

  // ----------------------------------------------------------------------------------------- evidence

  /** Evidence of the task's current attempt, from stored events only. */
  private async evidence(workspaceId: string, row: PlanStateRow, configNames: string[]): Promise<PlanEvidence | null> {
    const landed = row.attempts.find((a) => a.state === 'landed');
    const live = row.attempts.filter((a) => a.state !== 'discarded').at(-1);
    const attempt = landed ?? live ?? null;
    if (!attempt) return null;
    const events = this.deps.events(attempt.sessionId, EVIDENCE_EVENTS);
    const runs = this.checkRuns(workspaceId, attempt.sessionId, events);
    const lastChange = await this.lastChange(workspaceId, attempt.sessionId, events);
    const checks = checkEvidence(row.task.doneWhen.checks, configNames, runs, lastChange);
    const outside = [...new Set(openCrossings(fenceFrom(events), this.deps.caseInsensitive).map((c) => c.path))].slice(0, PLAN_LIMITS.outside);
    const receiptItems = this.deps.receiptItems(attempt.sessionId).slice(0, PLAN_LIMITS.receiptItems);
    return { sessionId: attempt.sessionId, checks, outside, receiptItems, complete: evidenceComplete(checks) };
  }

  /** The session's runs with the run configuration each belongs to: by id, else by the same command. */
  private checkRuns(workspaceId: string, sessionId: string, events: SessionEvent[]): CheckRun[] {
    const configs = this.deps.runConfigs(workspaceId);
    const byId = new Map(configs.map((c) => [c.id, c.name]));
    const byCommand = new Map(configs.map((c) => [JSON.stringify(c.command), c.name]));
    const rows = new Map(
      this.deps.db
        .all<{ id: string; run_config_id: string | null; command_json: string; ended_at: string | null }>('SELECT id, run_config_id, command_json, ended_at FROM runs WHERE session_id = ?', sessionId)
        .map((r) => [r.id, r]),
    );
    return events.flatMap((e) => {
      if (e.type !== 'run.finished') return [];
      const run = rows.get(e.runId);
      const name = run ? ((run.run_config_id ? byId.get(run.run_config_id) : undefined) ?? byCommand.get(run.command_json) ?? null) : null;
      return [{ seq: e.seq, exitCode: e.exitCode, at: run?.ended_at ?? e.ts, name }];
    });
  }

  /** The sequence number of the last change: the end of the last turn whose checkpoints differ, or a put back. */
  private async lastChange(workspaceId: string, sessionId: string, events: SessionEvent[]): Promise<number | null> {
    const root = this.deps.workspaceRoot(workspaceId);
    const endSeq = new Map(events.flatMap((e) => (e.type === 'turn.ended' ? [[e.turnId, e.seq] as const] : [])));
    let last: number | null = null;
    for (const t of this.deps.turns(sessionId)) {
      const seq = endSeq.get(t.id);
      if (seq === undefined || !t.startCheckpoint || !t.endCheckpoint) continue;
      const [a, b] = await Promise.all([this.tree(root, t.startCheckpoint), this.tree(root, t.endCheckpoint)]);
      if (a !== b) last = Math.max(last ?? 0, seq);
    }
    for (const e of events) if (e.type === 'fence.restored') last = Math.max(last ?? 0, e.seq);
    return last;
  }

  private async tree(root: string, commit: string): Promise<string> {
    const hit = this.trees.get(commit);
    if (hit) return hit;
    const tree = await this.deps.git.tree(root, commit).catch(() => commit);
    if (this.trees.size > 5000) this.trees.clear();
    this.trees.set(commit, tree);
    return tree;
  }

  // ----------------------------------------------------------------------------------------- writing

  /** `expectedHash` (from the view the page loaded) refuses to overwrite a file changed on disk; null overwrites. */
  async save(workspaceId: string, path: string, plan: PlanFile, create: boolean, expectedHash: string | null = null): Promise<PlanView> {
    const problems = validatePlan(plan);
    if (problems.length) throw new RpcError('invalid', `Fix the plan first: ${problems[0]!.message}`);
    const hash = await this.store.write(workspaceId, path, plan, create, expectedHash);
    this.deps.audit({ workspaceId, sessionId: null, actor: 'user', action: create ? 'plan.created' : 'plan.saved', detail: { plan: path, tasks: plan.tasks.length } });
    this.files.delete(workspaceId);
    this.changed(workspaceId, path);
    return { ...(await this.view(workspaceId, path, plan)), hash };
  }

  async remove(workspaceId: string, path: string): Promise<void> {
    await this.store.remove(workspaceId, path);
    const links = this.links.removePlan(workspaceId, path);
    // A new plan may take the file name: its waves are announced from the first.
    const { [path]: _gone, ...notified } = this.deps.settings.get<Record<string, number>>(notifiedKey(workspaceId), {});
    this.deps.settings.set(notifiedKey(workspaceId), notified);
    this.deps.audit({ workspaceId, sessionId: null, actor: 'user', action: 'plan.deleted', detail: { plan: path, links } });
    this.changed(workspaceId, path);
  }

  async markDone(workspaceId: string, path: string, taskId: string, expectedHash: string | null = null): Promise<PlanView> {
    const { plan, hash } = await this.loadWithHash(workspaceId, path);
    if (expectedHash && hash !== expectedHash) throw new RpcError('conflict', PLAN_CONFLICT_MESSAGE);
    const row = this.rows(workspaceId, path, plan).find((r) => r.task.id === taskId);
    if (!row) throw new RpcError('not_found', `There is no task ${taskId} in this plan.`);
    if (row.task.done) return this.get(workspaceId, path);
    if (row.state !== 'landed') throw new RpcError('invalid', `${taskId} has not landed yet.`);
    await this.store.markDone(workspaceId, path, taskId, expectedHash);
    this.deps.audit({ workspaceId, sessionId: null, actor: 'user', action: 'plan.task_done', detail: { plan: path, taskId } });
    this.changed(workspaceId, path);
    return this.get(workspaceId, path);
  }

  link(workspaceId: string, path: string, taskId: string, sessionId: string): Promise<void> {
    return this.load(workspaceId, path).then((plan) => {
      if (!plan.tasks.some((t) => t.id === taskId)) throw new RpcError('not_found', `There is no task ${taskId} in this plan.`);
      const s = this.deps.session(sessionId);
      if (!s || s.workspaceId !== workspaceId) throw new RpcError('not_found', 'No such session in this workspace.');
      this.links.set({ sessionId, workspaceId, planPath: path, taskId, onTopOf: null });
      this.deps.notice(sessionId, `Linked to task ${taskId} of the plan "${plan.title}".`);
      this.deps.audit({ workspaceId, sessionId, actor: 'user', action: 'plan.linked', detail: { plan: path, taskId } });
      this.changed(workspaceId, path);
    });
  }

  unlink(sessionId: string): void {
    const link = this.links.get(sessionId);
    if (!link || !this.links.remove(sessionId)) return;
    this.deps.audit({ workspaceId: link.workspaceId, sessionId, actor: 'user', action: 'plan.unlinked', detail: { plan: link.planPath, taskId: link.taskId } });
    this.changed(link.workspaceId, link.planPath);
  }

  // ----------------------------------------------------------------------------------------- starting

  /** Why a task cannot start now, or null. `onTopOf` is the prerequisite session the user chose to build on. */
  private refusal(row: PlanStateRow, onTopOf?: string): string | null {
    if (row.wave === 0) return `Fix the plan's problems before starting ${row.task.id}.`;
    switch (row.state) {
      case 'landed':
        return `${row.task.id} has landed.`;
      case 'queued':
      case 'working':
        return `${row.task.id} is already running.`;
      case 'blocked':
        if (onTopOf && row.onTop?.sessionId === onTopOf) return null;
        return `${row.task.id} waits for ${row.blockedBy.join(', ')} to land.`;
      default:
        return onTopOf ? `${row.task.id} does not need to start on top of another task.` : null;
    }
  }

  async startPreview(workspaceId: string, path: string, taskIds: string[]): Promise<PlanStartPreview[]> {
    const plan = await this.load(workspaceId, path);
    const problems = validatePlan(plan);
    const rows = this.rows(workspaceId, path, plan);
    const cells = this.deps.scorecardCells(workspaceId);
    const agents = this.deps.agents();
    return taskIds.flatMap((id) => {
      const row = rows.find((r) => r.task.id === id);
      if (!row) return [];
      const reason = problems.length ? 'Fix the plan before starting tasks.' : this.refusal(row);
      return [
        {
          taskId: id,
          title: row.task.title,
          agentId: row.task.agent ?? null,
          prompt: buildTaskPrompt(plan, row.task),
          hints: agentHints(taskArea(row.task.paths), cells, agents, (a) => AGENT_LABELS[a]).slice(0, 10),
          onTop: row.onTop,
          onTopPrompt: row.onTop ? buildTaskPrompt(plan, row.task, { onTopOf: row.onTop.taskId }) : null,
          startable: reason === null,
          reason,
        },
      ];
    });
  }

  /**
   * Starts each task as an ordinary session: `sessions.create` (so the concurrency cap queues the rest), the task's
   * paths as its fence, the link, a timeline notice and an audit entry. Every check runs before anything starts.
   */
  async start(workspaceId: string, path: string, items: PlanStartTask[]): Promise<PlanStarted> {
    const plan = await this.load(workspaceId, path);
    const problems = validatePlan(plan);
    if (problems.length) throw new RpcError('invalid', `Fix the plan first: ${problems[0]!.message}`);
    const rows = this.rows(workspaceId, path, plan);
    const ids = items.map((i) => i.taskId);
    if (new Set(ids).size !== ids.length) throw new RpcError('invalid', 'Each task can be started once at a time.');
    const chosen = items.map((item) => {
      const row = rows.find((r) => r.task.id === item.taskId);
      if (!row) throw new RpcError('not_found', `There is no task ${item.taskId} in this plan.`);
      const refused = this.refusal(row, item.onTopOf);
      if (refused) throw new RpcError('invalid', refused);
      return { item, row };
    });
    const started: PlanStarted['started'] = [];
    const failed: NonNullable<PlanStarted['failed']> = [];
    for (const { item, row } of chosen) {
      const onTop = item.onTopOf ? row.onTop : null;
      const baseRef = onTop?.checkpoint ?? item.baseRef;
      // One that cannot start does not hide the ones that did, nor stop the rest.
      const session = await this.deps.createSession({
        workspaceId,
        agentId: item.agentId,
        title: `${row.task.id}: ${row.task.title}`.slice(0, 200),
        prompt: [{ type: 'text', text: item.prompt }],
        permissionProfile: item.profile,
        bringChanges: false,
        ...(baseRef && baseRef !== 'HEAD' ? { baseRef } : {}),
      }).catch((err: unknown) => {
        if (chosen.length === 1) throw err;
        failed.push({ taskId: row.task.id, error: ((err as Error).message || 'the start failed').slice(0, 300) });
        return null;
      });
      if (!session) continue;
      this.links.set({ sessionId: session.id, workspaceId, planPath: path, taskId: row.task.id, onTopOf: onTop?.sessionId ?? null });
      if (row.task.paths.length) await Promise.resolve(this.deps.setFence(session.id, row.task.paths)).catch((err: unknown) => failed.push({ taskId: row.task.id, error: `started without its fence: ${(err as Error).message}`.slice(0, 300) }));
      this.deps.notice(session.id, `Started for task ${row.task.id} of the plan "${plan.title}" (.ade/plans/${path})${onTop ? `, on top of ${onTop.taskId}'s unlanded result: land ${onTop.taskId} first` : ''}.`);
      this.deps.audit({
        workspaceId,
        sessionId: session.id,
        actor: 'user',
        action: 'plan.task_started',
        detail: { plan: path, taskId: row.task.id, agent: item.agentId, profile: item.profile, baseRef: baseRef ?? 'HEAD', ...(onTop ? { onTopOf: onTop.taskId } : {}) },
      });
      started.push({ taskId: row.task.id, sessionId: session.id, state: session.state });
    }
    this.changed(workspaceId, path);
    return { started, ...(failed.length ? { failed } : {}) };
  }

  // ----------------------------------------------------------------------------------------- drafting

  /** Draft with an agent: one read-only question, the reply opened as an unsaved, validated draft. */
  async draft(workspaceId: string, agentId: AgentId, goal: string): Promise<PlanDraft> {
    const root = this.deps.workspaceRoot(workspaceId);
    const checks = this.deps.runConfigs(workspaceId).map((c) => c.name);
    const prompt = draftPrompt(goal, checks);
    const reply = (await this.deps.ask(agentId, root, prompt)).slice(0, PLAN_LIMITS.reply);
    this.deps.audit({ workspaceId, sessionId: null, actor: 'user', action: 'plan.drafted', detail: { agent: agentId, replyChars: reply.length } });
    return draftFromReply(reply);
  }

  // ----------------------------------------------------------------------------------------- changes

  private changed(workspaceId: string, path: string | null) {
    this.deps.bus.emit('plans.changed', { workspaceId, path });
  }

  /** A linked session moved: tell the page (once per burst) and, on a state change, look for a finished wave. */
  private touched(sessionId: string, stateChange: boolean) {
    const link = this.links.get(sessionId);
    if (!link) return;
    const key = `${link.workspaceId}\u0000${link.planPath}`;
    const prev = this.pending.get(key);
    if (prev) clearTimeout(prev.timer);
    const state = stateChange || (prev?.state ?? false);
    const timer = setTimeout(() => {
      this.pending.delete(key);
      this.changed(link.workspaceId, link.planPath);
      if (state) void this.checkWave(link.workspaceId, link.planPath, sessionId).catch(() => undefined);
    }, CHANGED_DELAY_MS);
    timer.unref();
    this.pending.set(key, { timer, sessionId, state });
  }

  /** One notification per plan and wave when the waves before it have all landed. Nothing starts. */
  private async checkWave(workspaceId: string, path: string, sessionId: string): Promise<void> {
    const parsed = parsePlan(await this.store.text(workspaceId, path));
    if (!parsed.plan) return;
    const rows = this.rows(workspaceId, path, parsed.plan);
    const wave = openedWave(rows);
    if (wave === null) return;
    const notified = this.deps.settings.get<Record<string, number>>(notifiedKey(workspaceId), {});
    if ((notified[path] ?? 0) >= wave) return;
    this.deps.settings.set(notifiedKey(workspaceId), { ...notified, [path]: wave });
    const ready = rows.filter((r) => r.wave === wave && r.state === 'ready').map((r) => r.task.id);
    this.deps.bus.emit('notify', { sessionId, kind: 'plan-wave-ready', title: `Wave ${wave} is ready to start`, body: `${parsed.plan.title}: ${ready.join(', ')} can start. Nothing has been started.` });
    this.deps.audit({ workspaceId, sessionId: null, actor: 'system', action: 'plan.wave_ready', detail: { plan: path, wave, tasks: ready } });
  }
}

/** The one question Draft with an agent asks. Lines ADE writes start with a capital letter. */
export function draftPrompt(goal: string, checks: readonly string[]): string {
  return [
    'Write a plan for the goal at the end as YAML in one ```yaml code block. Do not change any files and do not run commands.',
    'The YAML has version: 1, title, goal and tasks (at most 60). Each task has id (a short word such as T1), title, brief (what the agent working on it should do), paths (at most 20 patterns of the files it may change, such as src/auth/**), after (ids of tasks that must land first) and doneWhen with checks and optional notes.',
    checks.length ? `The checks a task can name are this workspace's run configurations: ${checks.join(', ')}.` : 'This workspace has no run configurations yet, so leave doneWhen.checks empty.',
    'Keep tasks small. Tasks without a prerequisite in common may run at the same time, so give them paths that do not overlap.',
    '',
    'Goal:',
    goal.trim(),
  ].join('\n');
}

/** An agent's reply as a draft: the validated plan, or the raw reply with why it is not one. Pure. */
export function draftFromReply(reply: string): PlanDraft {
  const parsed = parsePlan(fencedYaml(reply));
  if (!parsed.plan) return { plan: null, problems: [parsed.error], reply };
  return { plan: parsed.plan, problems: validatePlan(parsed.plan).map((p) => p.message), reply };
}
