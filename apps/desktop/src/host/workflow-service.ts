import { givenTitle } from '@ade/session-core';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  readSetting,
  RpcError,
  type NeedsYouItem,
  type StartWorkflowInput,
  type WorkflowDetail,
  type WorkflowRunView,
  type WorkflowSummary,
} from '@ade/contracts';
import { diffPatch, git, revParse, snapshot } from '@ade/git';
import {
  costLimit,
  downstream,
  endRun,
  initialState,
  parseWorkflow,
  reduce,
  Workflow,
  WorkflowError,
  WorkflowNode,
  WorkflowRunner,
  type HandOff,
  type RunState,
  type RunStore,
} from '@ade/workflow-engine';
import { parse, stringify } from 'yaml';
import type { EventBus } from './bus.ts';
import {
  AgentExecutor,
  rewind,
  CommandExecutor,
  ConnectorExecutor,
  LandExecutor,
  type ExecutorDeps,
  renewedPacket,
  type RunContext,
  type RunHead,
  lastMessage,
  tail,
} from './executors.ts';
import type { Repositories, WorkflowRunRow } from './repositories.ts';
import { detailOf, edgeViews, listWorkflows, loadWorkflowSource, summarise } from './workflows.ts';

interface ActiveRun {
  runner: WorkflowRunner;
  wf: Workflow;
  ctx: RunContext;
  workflowId: string;
  createdAt: string;
  /** Gates whose decision is on its way to the engine, so a second press does nothing. */
  deciding: Set<string>;
}

const LIVE_STATUSES = ['running', 'waiting-gate', 'paused'];
const ENDED_STATUSES = ['succeeded', 'failed', 'cancelled'];

interface LaunchOptions {
  workItem: Record<string, string>;
  packet?: Partial<HandOff>;
  agentOverrides: RunContext['agentOverrides'];
  /** Who started it: the user, or the event trigger that fired (WF-10). */
  actor: 'user' | 'ready-session' | 'failed-check';
  /** Event triggers continue from an existing session instead of the checkout's HEAD. */
  head?: RunHead;
  baseCommit?: string;
}

/** Setting that lets event triggers start workflows on their own. Off by default. */
export const AUTO_TRIGGERS_SETTING = 'workflows.autoTriggers';

/**
 * Runs workflows against real sessions (M6-T02). A Facade over the pure engine: it loads and validates the
 * workflow, wires the executors (Strategy) to this run's context, persists every state, and turns gates and
 * pauses into Needs you items.
 */
export class WorkflowService {
  private readonly active = new Map<string, ActiveRun>();
  private readonly ticker: ReturnType<typeof setInterval>;
  private disposed = false;
  private readonly lastState = new Map<string, string>();
  private owned: Set<string> | null = null;
  private readonly offs: (() => void)[] = [];

  /** RV-12: set by the composition root; pull-request land steps use it. */
  openPullRequest: ExecutorDeps['openPullRequest'] = null;
  /** CO-05, CO-08: set by the composition root; connector steps use it. */
  connectorAction: ExecutorDeps['connectorAction'] = null;

  constructor(
    private readonly repos: Repositories,
    private readonly bus: EventBus,
    private readonly deps: Omit<ExecutorDeps, 'saveContext' | 'claimSession'>,
    private readonly refreshInbox: () => void,
  ) {
    // WF-07: the minutes budget counts wall-clock time while a node runs.
    this.ticker = setInterval(() => {
      for (const run of this.active.values())
        if (run.runner.current.status === 'running') void run.runner.tick(1).catch(() => undefined);
    }, 60_000);
    this.ticker.unref?.();
    // WF-10: a session that finishes a turn can start `ready-session` workflows.
    this.offs.push(
      bus.on('session.changed', ({ session }) => {
        const prev = this.lastState.get(session.id);
        this.lastState.set(session.id, session.state);
        // A loop's step and a bench attempt are ADE's own turns, and one that was cancelled or failed finished nothing.
        const stop = session.state === 'ready' && prev === 'working' ? this.repos.turns.list(session.id).at(-1)?.stopReason : null;
        if (session.state === 'ready' && prev === 'working' && !session.loopRunId && !session.benchRunId && stop !== 'cancelled' && stop !== 'error') {
          void this.fire('ready-session', session.workspaceId, {
            sessionId: session.id,
            title: givenTitle(session),
          }).catch((err) => console.error('[host] ready-session trigger failed', err));
        }
      }),
    );
  }

  /** WF-10: a failed run (code runner) can start `failed-check` workflows. */
  onRunRecorded(
    run: { sessionId: string | null; command: string[]; exitCode: number | null; output: string },
    workspaceId: string | null,
  ) {
    if (!workspaceId || run.exitCode === null || run.exitCode === 0) return;
    const command = run.command.join(' ');
    void this.fire('failed-check', workspaceId, {
      sessionId: run.sessionId,
      title: `Fix: ${command}`,
      checkOutput: tail(`$ ${command}\n${run.output.trimEnd()}\n[exit ${run.exitCode}]`, 20_000),
    }).catch((err) => console.error('[host] failed-check trigger failed', err));
  }

  /** Sessions started by workflow steps. They never fire triggers, so a workflow cannot start itself. */
  private ownedSessions(): Set<string> {
    this.owned ??= new Set(this.repos.workflowRuns.allSessionIds());
    return this.owned;
  }

  /**
   * Starts every valid repository workflow whose trigger matches, when the user allowed event triggers.
   * Templates never start on their own. A ready session's work is the run's starting point.
   */
  async fire(
    trigger: 'ready-session' | 'failed-check',
    workspaceId: string,
    seed: { sessionId: string | null; title: string; checkOutput?: string },
  ): Promise<WorkflowRunView[]> {
    if (this.disposed || !readSetting(AUTO_TRIGGERS_SETTING, this.repos.settings.raw(AUTO_TRIGGERS_SETTING), false)) return [];
    if (seed.sessionId && this.ownedSessions().has(seed.sessionId)) return [];
    const workspace = this.repos.workspaces.get(workspaceId);
    if (!workspace) return [];
    const matching = (await listWorkflows(workspace.rootPath)).filter(
      (w) =>
        w.source === 'repository' && w.trigger === trigger && !w.problems.some((p) => p.level === 'error'),
    );
    if (!matching.length) return [];

    let head: RunHead | undefined;
    let baseCommit: string | undefined;
    const packet: Partial<HandOff> = seed.checkOutput ? { checkOutput: seed.checkOutput } : {};
    const session = seed.sessionId ? this.repos.sessions.get(seed.sessionId) : null;
    if (session?.worktreePath && session.baseCommit && session.state === 'ready') {
      const commit =
        this.repos.turns.list(session.id).at(-1)?.endCheckpoint ??
        (await snapshot(session.worktreePath, null, 'ADE workflow trigger'));
      head = { sessionId: session.id, worktree: session.worktreePath, commit };
      baseCommit = session.baseCommit;
      packet.summary = lastMessage(this.repos.events.list(session.id));
      packet.diff = tail(
        (await diffPatch(session.worktreePath, session.baseCommit, commit)).toString('utf8'),
        40_000,
      );
    }

    const started: WorkflowRunView[] = [];
    for (const w of matching) {
      const yaml = await loadWorkflowSource(workspace.rootPath, w.id);
      if (!yaml) continue;
      const run = await this.launch(workspace, w.id, yaml, {
        workItem: { title: seed.title },
        packet,
        agentOverrides: {},
        actor: trigger,
        ...(head ? { head } : {}),
        ...(baseCommit ? { baseCommit } : {}),
      });
      const why = trigger === 'ready-session' ? 'a session finished' : 'a check failed';
      this.bus.emit('notify', {
        sessionId: seed.sessionId ?? '',
        kind: 'workflow-started',
        title: 'A workflow started',
        body: `${w.name} (${why})`,
      });
      started.push(run);
    }
    return started;
  }

  async start(input: StartWorkflowInput): Promise<WorkflowRunView> {
    const workspace = this.workspace(input.workspaceId);
    const yaml = await loadWorkflowSource(workspace.rootPath, input.workflowId);
    if (yaml === null) throw new RpcError('not_found', 'Unknown workflow');
    return this.launch(workspace, input.workflowId, yaml, {
      workItem: input.workItem ?? {},
      agentOverrides: input.agentOverrides ?? {},
      ...(input.handOff ? { packet: input.handOff } : {}),
      actor: 'user',
    });
  }

  /** WF-11: one node on sample input, as a one-step run the run view shows like any other. */
  async testNode(input: {
    workspaceId: string;
    node: unknown;
    sample: Partial<HandOff>;
    workItem: Record<string, string>;
    agentOverrides: RunContext['agentOverrides'];
  }): Promise<WorkflowRunView> {
    const parsed = WorkflowNode.safeParse(input.node);
    if (!parsed.success)
      throw new RpcError(
        'invalid_workflow',
        `The step is invalid: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
      );
    const node = parsed.data;
    if (node.type === 'gate' || node.type === 'loop' || node.type === 'branch')
      throw new RpcError('not_testable', 'Gates, loops and branches have nothing to run on their own.');
    if (node.type === 'land')
      throw new RpcError('not_testable', 'Land steps only run after a gate inside a workflow.');
    const yaml = stringify({ name: `Test: ${node.title ?? node.id}`, nodes: [node] });
    return this.launch(this.workspace(input.workspaceId), `test:${node.id}`, yaml, {
      workItem: input.workItem,
      packet: input.sample,
      agentOverrides: input.agentOverrides,
      actor: 'user',
    });
  }

  private workspace(id: string) {
    const workspace = this.repos.workspaces.get(id);
    if (!workspace) throw new RpcError('not_found', 'Unknown workspace');
    return workspace;
  }

  private async launch(
    workspace: { id: string; rootPath: string },
    workflowId: string,
    yaml: string,
    opts: LaunchOptions,
  ): Promise<WorkflowRunView> {
    const { workItem, packet, agentOverrides } = opts;
    let wf: Workflow;
    try {
      wf = parseWorkflow(yaml);
    } catch (err) {
      const message =
        err instanceof WorkflowError
          ? err.problems
              .filter((p) => p.level === 'error')
              .map((p) => p.message)
              .join(' ')
          : (err as Error).message;
      throw new RpcError('invalid_workflow', `The workflow cannot run: ${message}`);
    }
    const baseCommit =
      opts.baseCommit ??
      (await revParse(workspace.rootPath, 'HEAD').catch(() => {
        throw new RpcError(
          'no_commit',
          'The repository needs at least one commit before a workflow can run.',
        );
      }));
    const id = randomUUID();
    const ctx: RunContext = {
      runId: id,
      workflowName: wf.name,
      workspaceId: workspace.id,
      repoRoot: workspace.rootPath,
      baseCommit,
      head: opts.head ?? null,
      agentOverrides,
      scratchWorktree: null,
    };
    const row = this.repos.workflowRuns.insert({
      id,
      workspaceId: workspace.id,
      workflowId,
      yaml,
      status: 'running',
      state: null,
      context: ctx,
    });
    const run = this.activate(row, wf, ctx, undefined);
    this.repos.audit.append({
      workspaceId: workspace.id,
      sessionId: null,
      actor: opts.actor === 'user' ? 'user' : 'workflow',
      action: opts.actor === 'user' ? 'workflow.started' : 'workflow.triggered',
      detail: {
        runId: id,
        workflow: workflowId,
        agentOverrides,
        ...(opts.actor !== 'user' ? { trigger: opts.actor } : {}),
      },
    });
    void run.runner.start(workItem, packet).catch((err) => this.fail(id, err as Error));
    return this.view(run, row.id);
  }

  async detail(workspaceId: string, workflowId: string): Promise<WorkflowDetail> {
    const workspace = this.workspace(workspaceId);
    const yaml = await loadWorkflowSource(workspace.rootPath, workflowId);
    if (yaml === null) throw new RpcError('not_found', 'Unknown workflow');
    const source = workflowId.startsWith('template:') ? 'template' : 'repository';
    const path = source === 'repository' ? `.ade/workflows/${workflowId.slice('repo:'.length)}` : null;
    let definition: unknown = null;
    try {
      definition = parse(yaml);
    } catch {
      definition = null;
    }
    return { summary: summarise(workflowId, source, path, yaml), yaml, definition };
  }

  /** WF-01 / WF-03: the editor saves YAML into the repository, so workflows are versioned with the code. */
  async save(workspaceId: string, file: string, definition: unknown): Promise<WorkflowSummary> {
    const workspace = this.workspace(workspaceId);
    const parsed = Workflow.safeParse(definition);
    if (!parsed.success)
      throw new RpcError(
        'invalid_workflow',
        parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      );
    const yaml = stringify(parsed.data, { lineWidth: 0 });
    const dir = join(workspace.rootPath, '.ade', 'workflows');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, file), yaml, 'utf8');
    this.repos.audit.append({
      workspaceId,
      sessionId: null,
      actor: 'user',
      action: 'workflow.saved',
      detail: { file },
    });
    return summarise(`repo:${file}`, 'repository', `.ade/workflows/${file}`, yaml);
  }

  /** Builds the runner, executors and store for a run (new, or reloaded after a restart). */
  private activate(
    row: WorkflowRunRow,
    wf: Workflow,
    ctx: RunContext,
    state: RunState | undefined,
  ): ActiveRun {
    const saveContext = (c: RunContext) =>
      this.repos.workflowRuns.save(row.id, active.runner.current.status, active.runner.current, c);
    const deps: ExecutorDeps = {
      ...this.deps,
      openPullRequest: this.openPullRequest,
      connectorAction: this.connectorAction,
      saveContext,
      claimSession: (id) => this.ownedSessions().add(id),
    };
    const store: RunStore = {
      save: (runId, _name, s) => this.repos.workflowRuns.save(runId, s.status, s, ctx),
      load: (runId) => (this.repos.workflowRuns.get(runId)?.state as RunState | null) ?? null,
    };
    const runner = new WorkflowRunner(
      wf,
      row.id,
      store,
      [
        new AgentExecutor(deps, ctx),
        new CommandExecutor(deps, ctx),
        new LandExecutor(deps, ctx),
        new ConnectorExecutor(deps),
      ],
      {
        onState: () => this.publish(row.id),
        onGate: (nodeId) => {
          const node = wf.nodes.find((n) => n.id === nodeId);
          this.bus.emit('notify', {
            sessionId: ctx.head?.sessionId ?? '',
            kind: 'workflow-gate',
            title: 'A workflow is waiting for you',
            body: `${wf.name}: ${node?.type === 'gate' ? node.question : nodeId}`,
          });
        },
        onPaused: (reason) =>
          this.bus.emit('notify', {
            sessionId: ctx.head?.sessionId ?? '',
            kind: 'workflow-paused',
            title: 'A workflow paused',
            body: `${wf.name}: ${reason}`,
          }),
        onError: (err) => this.fail(row.id, err),
      },
      state,
      // WF-16: parallel branches share the run's worktree, so steps that use it take turns.
      { exclusive: ['agent', 'command', 'land'] },
    );
    const active: ActiveRun = { runner, wf, ctx, workflowId: row.workflowId, createdAt: row.createdAt, deciding: new Set() };
    this.active.set(row.id, active);
    return active;
  }

  /** Folders of ended runs being removed; closing waits for them. */
  private readonly removing = new Set<Promise<unknown>>();

  private fail(runId: string, err: Error) {
    console.error(`[host] workflow run ${runId} failed`, err);
    const run = this.active.get(runId);
    if (!run) return;
    // The steps still at work stop with it, and nothing they send later is written over the failed run.
    run.runner.abandon();
    const ended = endRun(run.runner.current, 'failed', Date.now());
    const state: RunState = { ...ended, log: [...ended.log, `error: ${err.message}`] };
    this.repos.workflowRuns.save(runId, 'failed', state, run.ctx);
    this.active.delete(runId);
    this.dropScratch(run.ctx);
    this.publishRow(runId);
  }

  /**
   * Runs that were live when ADE closed come back paused, so nothing restarts without the user (WF-07). A step that
   * was running lost its executor: the engine holds it back with its input, so resuming starts it again. That
   * includes a run a budget had already paused while a step was still running.
   */
  recover(): void {
    for (const row of this.repos.workflowRuns.inStatuses(LIVE_STATUSES)) {
      const state = row.state as RunState | null;
      if (!state) continue;
      let wf: Workflow;
      try {
        wf = parseWorkflow(row.yaml);
      } catch (err) {
        console.error(`[host] workflow run ${row.id} could not be recovered`, err);
        continue;
      }
      // A step whose session still waited for a slot would start by itself now, and once more on Resume.
      for (const n of Object.values(state.nodes)) if (n.status === 'running' && n.sessionId && this.repos.sessions.get(n.sessionId)) this.deps.sessions.cancelQueued(n.sessionId);
      const { state: next } = reduce(wf, state, { type: 'interrupt', reason: 'ADE was closed while the run was running.', at: Date.now() });
      if (next.status !== state.status || next.blocked.length !== (state.blocked?.length ?? 0)) {
        this.repos.workflowRuns.save(row.id, next.status, next, row.context);
      }
    }
    for (const row of this.repos.workflowRuns.inStatuses(ENDED_STATUSES)) {
      const ctx = row.context as RunContext | null;
      if (ctx?.scratchWorktree && existsSync(ctx.scratchWorktree)) this.dropScratch(ctx);
    }
  }

  /** The folder commands ran in before the first agent step; nothing needs it once the run ended. */
  private dropScratch(ctx: RunContext): void {
    if (!ctx.scratchWorktree) return;
    const removing: Promise<unknown> = git(['worktree', 'remove', '--force', ctx.scratchWorktree], { cwd: ctx.repoRoot })
      .catch(() => undefined) // Still in use: the next start removes it.
      .finally(() => this.removing.delete(removing));
    this.removing.add(removing);
  }

  private load(runId: string): ActiveRun {
    const existing = this.active.get(runId);
    if (existing) return existing;
    const row = this.repos.workflowRuns.get(runId);
    if (!row) throw new RpcError('not_found', 'Unknown workflow run');
    if (!LIVE_STATUSES.includes(row.status)) throw new RpcError('run_ended', 'This run has ended.');
    return this.activate(row, parseWorkflow(row.yaml), row.context as RunContext, row.state as RunState);
  }

  private act(runId: string, what: (run: ActiveRun) => Promise<void>): { ok: true } {
    const run = this.load(runId);
    void what(run).catch((err) => this.fail(runId, err as Error));
    return { ok: true };
  }

  decideGate(runId: string, nodeId: string, approved: boolean) {
    const run = this.load(runId);
    const s = run.runner.current;
    // WF-16: a gate can wait while other branches still run, so look at the gate itself, not the run's status.
    if (s.nodes[nodeId]?.status !== 'waiting' || !(s.active ?? [s.current]).includes(nodeId) || run.deciding.has(nodeId))
      throw new RpcError('not_waiting', 'That step is not waiting for a decision.');
    const head = run.ctx.head?.sessionId;
    if (approved && head && this.deps.sessions.hasActiveTurn(head)) throw new RpcError('busy', 'The session is still working on it. Wait for it to finish, or stop it, then approve.');
    // A parallel agent's changes would land together with the approved ones, seen by nobody.
    const after = new Set(downstream(run.wf, nodeId));
    const working = run.wf.nodes.find((n) => n.type === 'agent' && n.id !== nodeId && s.nodes[n.id]?.status === 'running');
    if (approved && working && run.wf.nodes.some((n) => n.type === 'land' && after.has(n.id)))
      throw new RpcError('busy', `${working.id} is still working in this run, and its changes would land with these. Wait for it to finish, then review and approve.`);
    this.repos.audit.append({
      workspaceId: run.ctx.workspaceId,
      sessionId: run.ctx.head?.sessionId ?? null,
      actor: 'user',
      action: approved ? 'workflow.gate.approved' : 'workflow.gate.rejected',
      detail: { runId, nodeId },
    });
    run.deciding.add(nodeId);
    return this.act(runId, async (r) => {
      try {
        // The next step gets the work as the user approved it, not as it was when the gate opened.
        const input = s.nodes[nodeId]!.input;
        const packet = approved && input ? await renewedPacket(r.ctx, this.repos, input).catch(() => null) : null;
        const decided = r.runner.decideGate(nodeId, approved, packet ?? undefined);
        r.deciding.delete(nodeId);
        await decided;
      } finally {
        r.deciding.delete(nodeId);
      }
    });
  }

  resume(runId: string, costLimitUsd?: number) {
    const { wf, ctx, runner } = this.load(runId);
    if (runner.current.status !== 'paused')
      throw new RpcError('not_paused', 'Only a paused run can resume.');
    const limit = costLimitUsd ?? costLimit(wf, runner.current);
    const spent = runner.current.used.costUsd;
    if (limit !== undefined && spent >= limit) throw new RpcError('cost_limit', `The run has cost $${spent.toFixed(2)}. Raise its cost limit above that to resume.`);
    if (costLimitUsd !== undefined) {
      this.repos.audit.append({ workspaceId: ctx.workspaceId, sessionId: ctx.head?.sessionId ?? null, actor: 'user', action: 'workflow.costLimit.raised', detail: { runId, costLimitUsd } });
    }
    return this.act(runId, (r) => r.runner.resume(costLimitUsd));
  }

  retryFrom(runId: string, nodeId: string) {
    const run = this.load(runId);
    if (!run.wf.nodes.some((n) => n.id === nodeId)) throw new RpcError('not_found', 'Unknown step');
    if (run.runner.current.status === 'running')
      throw new RpcError('busy', 'Wait for the running step to finish, or cancel the run.');
    // WF-07: what the run has cost always counts, so a run over its cost limit needs a higher one before a retry. Checked
    // here, before the work is put back, so the refusal changes nothing.
    const limit = costLimit(run.wf, run.runner.current);
    const spent = run.runner.current.used.costUsd;
    if (limit !== undefined && spent >= limit)
      throw new RpcError('cost_limit', `The run has cost $${spent.toFixed(2)}, which reaches its cost limit. Raise the limit and resume first, then retry.`);
    // WF-08: the step starts from where the work was before it, not from what its failed try left.
    rewind(run.ctx, nodeId, new Set(downstream(run.wf, nodeId)));
    return this.act(runId, (r) => r.runner.retryFrom(nodeId));
  }

  async cancel(runId: string): Promise<{ ok: true }> {
    const run = this.load(runId);
    await run.runner.cancel();
    this.repos.audit.append({
      workspaceId: run.ctx.workspaceId,
      sessionId: null,
      actor: 'user',
      action: 'workflow.cancelled',
      detail: { runId },
    });
    this.active.delete(runId);
    this.dropScratch(run.ctx);
    this.publishRow(runId);
    return { ok: true };
  }

  list(workspaceId: string): WorkflowRunView[] {
    return this.repos.workflowRuns.list(workspaceId).flatMap((row) => {
      const v = this.viewOf(row);
      return v ? [v] : [];
    });
  }

  get(runId: string): WorkflowRunView | null {
    const row = this.repos.workflowRuns.get(runId);
    return row ? this.viewOf(row) : null;
  }

  /** WF-06 inbox side: one item per gate waiting (several branches can wait at once) and per paused run. */
  inbox(): NeedsYouItem[] {
    const items: NeedsYouItem[] = [];
    const shown = new Set(this.repos.workspaces.shown().map((w) => w.id));
    for (const row of this.repos.workflowRuns.inStatuses(['waiting-gate', 'paused', 'running'])) {
      if (!shown.has(row.workspaceId)) continue; // HI-19: off the list, out of Needs you
      const state = row.state as RunState | null;
      if (!state) continue;
      const ctx = row.context as RunContext;
      const wf = safeParse(row.yaml);
      const base = { sessionId: ctx.head?.sessionId ?? '', sessionTitle: ctx.workflowName, createdAt: row.createdAt, runId: row.id, workspaceId: row.workspaceId };
      if (row.status === 'paused') {
        items.push({ ...base, id: `workflow:${row.id}:${state.current ?? ''}`, kind: 'paused', title: state.pauseReason ?? 'The run paused', ...(state.current ? { nodeId: state.current } : {}) });
      }
      const gates = Object.entries(state.nodes).filter(([, n]) => n.status === 'waiting').map(([id]) => id);
      for (const nodeId of gates) {
        const node = wf?.nodes.find((n) => n.id === nodeId);
        items.push({ ...base, id: `workflow:${row.id}:${nodeId}`, kind: 'gate', title: node?.type === 'gate' ? node.question : 'Waiting for a decision', nodeId });
      }
    }
    return items;
  }

  private publish(runId: string) {
    if (this.disposed) return;
    const run = this.active.get(runId);
    if (run) {
      this.bus.emit('workflow.run', this.view(run, runId));
      const status = run.runner.current.status;
      if (status !== 'running' && status !== 'waiting-gate' && status !== 'paused') {
        this.active.delete(runId);
        this.dropScratch(run.ctx);
      }
    }
    this.refreshInbox();
  }

  private publishRow(runId: string) {
    if (this.disposed) return;
    const v = this.get(runId);
    if (v) this.bus.emit('workflow.run', v);
    this.refreshInbox();
  }

  private view(run: ActiveRun, runId: string): WorkflowRunView {
    return buildView(runId, run.ctx, run.workflowId, run.wf, run.runner.current, run.createdAt);
  }

  private viewOf(row: WorkflowRunRow): WorkflowRunView | null {
    const active = this.active.get(row.id);
    if (active) return this.view(active, row.id);
    const wf = safeParse(row.yaml);
    if (!wf) return null;
    const state = (row.state as RunState | null) ?? {
      ...emptyState(wf),
      status: row.status as RunState['status'],
    };
    return buildView(row.id, row.context as RunContext, row.workflowId, wf, state, row.createdAt);
  }

  /** Session worktrees stay with their sessions; the folder of a paused run stays for Resume. */
  async dispose(): Promise<void> {
    this.disposed = true;
    clearInterval(this.ticker);
    for (const off of this.offs) off();
    // Nothing a step started may outlive ADE; the runs come back paused.
    await Promise.all([...this.active.values()].map((r) => r.runner.stop()));
    for (const run of this.active.values()) if (!LIVE_STATUSES.includes(run.runner.current.status)) this.dropScratch(run.ctx);
    this.active.clear();
    await Promise.all([...this.removing]);
  }
}

function safeParse(yaml: string): Workflow | null {
  try {
    return parseWorkflow(yaml);
  } catch {
    return null;
  }
}

function emptyState(wf: Workflow): RunState {
  return initialState(wf);
}

export function buildView(
  id: string,
  ctx: RunContext,
  workflowId: string,
  wf: Workflow,
  s: RunState,
  createdAt: string,
): WorkflowRunView {
  return {
    id,
    workspaceId: ctx.workspaceId,
    workflowId,
    workflowName: wf.name,
    status: s.status,
    current: s.current,
    active: s.active ?? (s.current ? [s.current] : []),
    rounds: s.rounds ?? {},
    pauseReason: s.pauseReason,
    nodes: wf.nodes.map((n) => {
      const nr = s.nodes[n.id];
      return {
        id: n.id,
        type: n.type,
        title: n.title ?? n.id,
        detail: detailOf(n),
        status: nr?.status ?? 'pending',
        attempts: nr?.attempts ?? 0,
        sessionId: nr?.sessionId ?? null,
        startedAt: nr?.startedAt ?? null,
        endedAt: nr?.endedAt ?? null,
        summary:
          n.type === 'gate' || n.type === 'loop' || n.type === 'branch' ? '' : (nr?.output?.summary ?? ''),
      };
    }),
    edges: edgeViews(wf),
    used: s.used,
    budgets: { ...wf.budgets, ...(s.costLimitUsd !== undefined ? { costUsd: s.costLimitUsd } : {}) },
    log: s.log,
    createdAt,
  };
}
