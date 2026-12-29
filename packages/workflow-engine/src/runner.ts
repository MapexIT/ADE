import { downstream, emptyHandOff, initialState, reduce, type Effect, type HandOff, type RunEvent, type RunState } from './engine.ts';
import type { NodeType, Workflow, WorkflowNode } from './schema.ts';

export interface NodeResult {
  outcome: 'pass' | 'fail';
  packet: Partial<HandOff>;
  sessionId?: string;
  turns?: number;
  costUsd?: number;
}

/** The abort reason when ADE closes: the run is not cancelled. */
export const RUNNER_STOPPED = 'stopped';

/** What an executor can tell the runner while it works. */
export interface ExecutionContext {
  signal: AbortSignal;
  /** Call as soon as the node has a session, so the run view links to it while it is still running. */
  reportSession(sessionId: string): void;
  /**
   * False once the run no longer waits for this execution (the step was retried or interrupted while it worked):
   * an executor then leaves the run's shared state, such as where the work is, alone.
   */
  isCurrent(): boolean;
}

/** Strategy per node type (M6-T02). Agent nodes start a normal session; command nodes run a command. */
export interface NodeExecutor<T extends WorkflowNode = WorkflowNode> {
  readonly type: T['type'];
  execute(node: T, packet: HandOff, ctx: ExecutionContext): Promise<NodeResult>;
}

/** Persistence for run state (`workflow_runs` in the host's SQLite). */
export interface RunStore {
  save(runId: string, workflowName: string, state: RunState): Promise<void> | void;
  load(runId: string): Promise<RunState | null> | RunState | null;
}

export class MemoryRunStore implements RunStore {
  readonly runs = new Map<string, RunState>();
  save(runId: string, _name: string, state: RunState) {
    this.runs.set(runId, structuredClone(state));
  }
  load(runId: string) {
    return this.runs.get(runId) ?? null;
  }
}

export interface RunnerHooks {
  onState?(state: RunState): void;
  onGate?(nodeId: string, state: RunState): void;
  onPaused?(reason: string, state: RunState): void;
  /** An event a step's executor sent could not be applied or saved. Events after it still are. */
  onError?(err: Error): void;
}

export interface RunnerOptions {
  /**
   * WF-16: node types that must not run at the same time as each other, because they share something (in ADE: the
   * run's worktree). Parallel branches still advance; these steps take turns in the order they became ready.
   */
  exclusive?: NodeType[];
}

/**
 * Drives a run: feeds events to the pure reducer, persists every state, and performs the effects it returns
 * with the registered executors. Gates and pauses stop the loop until `decideGate` or `resume` is called.
 */
export class WorkflowRunner {
  private state: RunState;
  private readonly executors = new Map<NodeType, NodeExecutor>();
  private readonly abort = new AbortController();
  private idle: Promise<void> = Promise.resolve();
  /** Set by `abandon`: nothing more is applied or saved. */
  private abandoned = false;
  /** The newest execution of each node, so a retry can end the one before it. */
  private readonly launches = new Map<string, AbortController>();
  /** Node executions in flight (parallel branches). */
  private readonly inflight = new Set<Promise<void>>();
  /** The turn-taking chain for exclusive node types. */
  private exclusiveChain: Promise<unknown> = Promise.resolve();
  private readonly exclusive: Set<NodeType>;
  private readonly wf: Workflow;
  private readonly runId: string;
  private readonly store: RunStore;
  private readonly hooks: RunnerHooks;

  constructor(wf: Workflow, runId: string, store: RunStore, executors: NodeExecutor[], hooks: RunnerHooks = {}, state?: RunState, options: RunnerOptions = {}) {
    this.exclusive = new Set(options.exclusive ?? []);
    this.wf = wf;
    this.runId = runId;
    this.store = store;
    this.hooks = hooks;
    for (const ex of executors) this.executors.set(ex.type, ex);
    this.state = state ?? initialState(wf);
  }

  get current(): RunState {
    return this.state;
  }

  private async apply(event: RunEvent): Promise<Effect[]> {
    if (this.abandoned) return [];
    const { state, effects } = reduce(this.wf, this.state, event);
    this.state = state;
    await this.store.save(this.runId, this.wf.name, state);
    this.hooks.onState?.(state);
    return effects;
  }

  private async drive(effects: Effect[]): Promise<void> {
    for (const effect of effects) {
      if (this.abort.signal.aborted) return;
      if (effect.type === 'await-gate') this.hooks.onGate?.(effect.nodeId, this.state);
      else if (effect.type === 'paused') this.hooks.onPaused?.(effect.reason, this.state);
      else if (effect.type === 'run-node') this.launch(effect.nodeId, effect.packet, effect.launch);
      // The run ended (a rejected gate cancels it while other branches may still run): stop the steps still at work
      // and never start one waiting its turn, as Cancel run does.
      else if (effect.type === 'finished') this.abort.abort();
    }
  }

  /** Runs one node without blocking the others (WF-16); its result goes back through the event queue. */
  private launch(nodeId: string, packet: HandOff, launch: number) {
    const node = this.wf.nodes.find((n) => n.id === nodeId)!;
    const executor = this.executors.get(node.type);
    const own = new AbortController();
    this.launches.set(nodeId, own);
    const work = async () => {
      // A step that waited its turn (exclusive types) while the run was cancelled must not start.
      if (this.abort.signal.aborted || own.signal.aborted) return;
      let result: NodeResult;
      if (!executor) result = { outcome: 'fail', packet: { summary: `No executor for ${node.type} nodes.` } };
      else {
        try {
          let reported = false;
          const ctx: ExecutionContext = {
            signal: AbortSignal.any([this.abort.signal, own.signal]),
            reportSession: (sessionId) => {
              reported = true;
              this.post({ type: 'node.session', nodeId: node.id, sessionId, launch }).catch((err: unknown) => this.report(err));
            },
            isCurrent: () => (this.state.nodes[node.id]?.launch ?? 0) === launch,
          };
          result = await executor.execute(node, packet, ctx);
          if (result.sessionId && !reported) await this.post({ type: 'node.session', nodeId: node.id, sessionId: result.sessionId, launch });
        } catch (err) {
          result = { outcome: 'fail', packet: { summary: (err as Error).message } };
        }
      }
      if (this.abort.signal.aborted) {
        // The run no longer takes the result (cancelled, failed or ADE closing), but what the step cost counts (WF-07).
        if (result.costUsd) await this.post({ type: 'node.cost', nodeId: node.id, costUsd: result.costUsd });
        return;
      }
      await this.post({ type: 'node.finished', nodeId: node.id, outcome: result.outcome, packet: result.packet, ...(result.turns !== undefined ? { turns: result.turns } : {}), ...(result.costUsd !== undefined ? { costUsd: result.costUsd } : {}), launch, at: Date.now() });
    };
    const task = (async () => {
      await this.post({ type: 'node.started', nodeId: node.id, at: Date.now() });
      if (this.exclusive.has(node.type)) {
        const turn = this.exclusiveChain.then(work, work);
        this.exclusiveChain = turn.catch(() => undefined);
        await turn;
      } else await work();
    })().catch((err: unknown) => this.report(err));
    this.inflight.add(task);
    void task.finally(() => this.inflight.delete(task));
  }

  private report(err: unknown) {
    if (!this.abandoned) this.hooks.onError?.(err instanceof Error ? err : new Error(String(err)));
  }

  /**
   * Applies an event in order with every other one and performs its effects. An event that cannot be applied fails
   * only the call that sent it: the queue goes on with the next one.
   */
  private post(event: RunEvent): Promise<void> {
    const done = this.idle.then(async () => this.drive(await this.apply(event)));
    this.idle = done.catch(() => undefined);
    return done;
  }

  /** Resolves once nothing is running: the run finished, or waits at a gate or a pause. */
  private async settled(): Promise<void> {
    await this.idle;
    while (this.inflight.size) {
      await Promise.all([...this.inflight]);
      await this.idle;
    }
  }

  private async enqueue(event: RunEvent): Promise<void> {
    await this.post(event);
    await this.settled();
  }

  /** `packet` seeds the hand-off, which is how a single node is tested on sample input (WF-11). */
  start(workItem: Record<string, string> = {}, packet?: Partial<HandOff>): Promise<void> {
    return this.enqueue({ type: 'start', workItem, ...(packet ? { packet } : {}), at: Date.now() });
  }

  decideGate(nodeId: string, approved: boolean, packet?: Partial<HandOff>): Promise<void> {
    return this.enqueue({ type: 'gate.decided', nodeId, approved, ...(packet ? { packet } : {}), at: Date.now() });
  }

  resume(costLimitUsd?: number): Promise<void> {
    return this.enqueue({ type: 'resume', ...(costLimitUsd !== undefined ? { costLimitUsd } : {}), at: Date.now() });
  }

  async retryFrom(nodeId: string): Promise<void> {
    // A try that still runs (a command that hangs) would keep its place among the exclusive steps, and the new one waits.
    const before = downstream(this.wf, nodeId).flatMap((id) => this.launches.get(id) ?? []);
    await this.post({ type: 'retry-from', nodeId, at: Date.now() });
    for (const launch of before) launch.abort();
    await this.settled();
  }

  tick(minutes: number): Promise<void> {
    return this.enqueue({ type: 'tick', minutes });
  }

  /**
   * ADE closes: the steps at work end, and nothing is written down, so the run comes back paused at them (WF-07).
   * Waits for them at most `ms`.
   */
  async stop(ms = 3000): Promise<void> {
    this.abort.abort(RUNNER_STOPPED);
    await Promise.race([Promise.allSettled([...this.inflight]), new Promise((r) => setTimeout(r, ms))]);
  }

  /**
   * The run failed outside the engine: every step at work ends (its session's turn and its command are stopped, as
   * on Cancel run) and nothing more is applied or saved, so the failed run stays as it was written down.
   */
  abandon(): void {
    this.abandoned = true;
    this.abort.abort();
  }

  async cancel(): Promise<void> {
    this.abort.abort();
    await this.idle.catch(() => undefined);
    await Promise.allSettled([...this.inflight]);
    const { state } = reduce(this.wf, this.state, { type: 'cancel', at: Date.now() });
    this.state = state;
    await this.store.save(this.runId, this.wf.name, state);
  }

  /** WF-11: run one node on sample input, outside any run. */
  static async testNode(executor: NodeExecutor, node: WorkflowNode, packet: Partial<HandOff> = {}): Promise<NodeResult> {
    return executor.execute(node, { ...emptyHandOff(), ...packet }, { signal: new AbortController().signal, reportSession: () => undefined, isCurrent: () => true });
  }
}
