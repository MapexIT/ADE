import { randomUUID } from 'node:crypto';
import { isTerminal } from '@ade/session-core';
import {
  AGENT_LABELS,
  BulkItemInput,
  BulkTarget,
  RpcError,
  type BulkItem,
  type BulkRun,
  type BulkStartInput,
  type CreateSessionInput,
  type Session,
  type StartWorkflowInput,
  type WorkflowRunView,
} from '@ade/contracts';
import type { z } from 'zod';
import type { EventBus } from './bus.ts';
import type { Repositories } from './repositories.ts';

type ItemInput = z.output<typeof BulkItemInput>;
type Target = z.output<typeof BulkTarget>;

/** What the service keeps per run: the view, plus each item's filled input and the target, so Retry can start again. */
interface StoredRun extends BulkRun {
  target: Target;
  inputs: Record<string, ItemInput>;
}

/** Runs are kept in one settings key, newest first; older ones drop off (their sessions and runs stay). */
const KEY = 'bulk.runs';
const KEEP = 30;

export interface BulkDeps {
  /** The normal single start (CO-02, CO-03, CO-04): its own worktree, branch, link and audit entry. */
  createSession(input: CreateSessionInput): Promise<Session>;
  /** The normal workflow start (WF-02). */
  startWorkflow(input: StartWorkflowInput): Promise<WorkflowRunView>;
  workflowName(workspaceId: string, workflowId: string): Promise<string>;
  /** Discards a session still waiting for a slot; false when it already started. */
  cancelQueued(sessionId: string): boolean;
  workflowRun(runId: string): WorkflowRunView | null;
  cancelWorkflow(runId: string): Promise<unknown>;
}

/**
 * CO-15: starts one session or workflow run per item through the normal start path, one after another. A refused
 * start is recorded on its item with the reason and the rest go on; Retry starts that item again. The PL-02 cap
 * still decides what runs: sessions over it are created Queued, and Cancel discards the queued ones of a run.
 */
export class BulkStartService {
  private readonly offs: (() => void)[] = [];

  constructor(
    private readonly repos: Repositories,
    private readonly bus: EventBus,
    private readonly deps: BulkDeps,
  ) {
    // A session that stops before its first turn (worktree, setup or agent start failed) is a failed start.
    this.offs.push(bus.on('session.changed', ({ session }) => this.onSession(session)));
    this.recoverPending();
  }

  /**
   * Items still pending when the host starts never will start: ADE was closed during their bulk start. They become
   * failed starts with the reason in words, so Retry starts them.
   */
  private recoverPending() {
    const all = this.stored();
    if (!all.some((r) => r.items.some((i) => i.status === 'pending'))) return;
    for (const run of all) for (const i of run.items) if (i.status === 'pending') Object.assign(i, { status: 'failed', error: 'ADE was closed before this item started.' });
    this.repos.settings.set(KEY, all);
  }

  dispose() {
    for (const off of this.offs.splice(0)) off();
  }

  list(workspaceId: string): BulkRun[] {
    return this.stored()
      .filter((r) => r.workspaceId === workspaceId)
      .map(view);
  }

  async start(raw: BulkStartInput): Promise<BulkRun> {
    const target = BulkTarget.parse(raw.target);
    const items = raw.items.map((i) => BulkItemInput.parse(i));
    if (!this.repos.workspaces.get(raw.workspaceId)) throw new RpcError('not_found', 'Unknown workspace');
    const keys = new Set(items.map((i) => i.key));
    if (keys.size !== items.length) throw new RpcError('invalid', 'Each item can be started once per bulk start.');
    const targetLabel =
      target.kind === 'agent'
        ? AGENT_LABELS[target.agentId]
        : await this.deps.workflowName(raw.workspaceId, target.workflowId).catch(() => target.workflowId);
    const run: StoredRun = {
      id: randomUUID(),
      workspaceId: raw.workspaceId,
      source: raw.source,
      kind: target.kind,
      targetId: target.kind === 'agent' ? target.agentId : target.workflowId,
      targetLabel,
      createdAt: new Date().toISOString(),
      items: items.map((i) => ({
        key: i.key,
        title: i.title,
        branch: target.kind === 'agent' ? (i.branch ?? null) : null,
        workItemRef: i.workItem?.ref ?? null,
        status: 'pending',
        sessionId: null,
        runId: null,
        error: null,
        attempts: 0,
      })),
      target,
      inputs: Object.fromEntries(items.map((i) => [i.key, i])),
    };
    this.save(run);
    this.repos.audit.append({
      workspaceId: run.workspaceId,
      sessionId: null,
      actor: 'user',
      action: 'bulk.started',
      detail: { runId: run.id, kind: run.kind, target: run.targetId, items: run.items.length, source: run.source },
    });
    for (const item of run.items) await this.startItem(run.id, item.key);
    return view(this.require(run.id));
  }

  async retry(runId: string, key: string): Promise<BulkRun> {
    const run = this.require(runId);
    const item = run.items.find((i) => i.key === key);
    if (!item) throw new RpcError('not_found', 'That item is not part of this bulk start.');
    if (item.status !== 'failed') throw new RpcError('invalid_state', 'Only a failed start can be retried.');
    this.repos.audit.append({ workspaceId: run.workspaceId, sessionId: item.sessionId, actor: 'user', action: 'bulk.retried', detail: { runId, key } });
    await this.startItem(runId, key);
    return view(this.require(runId));
  }

  /** Cancels queued sessions (and workflow runs whose current step is a queued session). Started work is left alone. */
  async cancelQueued(runId: string, keys?: string[]): Promise<BulkRun> {
    const run = this.require(runId);
    const wanted = keys ? new Set(keys) : null;
    const cancelled: string[] = [];
    for (const item of run.items) {
      if (item.status !== 'started' || (wanted && !wanted.has(item.key))) continue;
      if (item.sessionId && !item.runId) {
        if (this.deps.cancelQueued(item.sessionId)) cancelled.push(item.key);
      } else if (item.runId) {
        const wf = this.deps.workflowRun(item.runId);
        const queued = queuedSessionOf(wf, (id) => this.repos.sessions.get(id)?.state ?? null);
        // Discarding the queued step first ends it as "discarded", so it can never start once a slot frees.
        if (queued && this.deps.cancelQueued(queued)) {
          await this.deps.cancelWorkflow(item.runId).catch(() => undefined);
          cancelled.push(item.key);
        }
      }
    }
    if (cancelled.length) {
      this.update(runId, (r) => {
        for (const i of r.items) if (cancelled.includes(i.key)) i.status = 'cancelled';
      });
      this.repos.audit.append({ workspaceId: run.workspaceId, sessionId: null, actor: 'user', action: 'bulk.cancelledQueued', detail: { runId, keys: cancelled } });
    }
    return view(this.require(runId));
  }

  dismiss(runId: string) {
    const run = this.require(runId);
    this.repos.settings.set(
      KEY,
      this.stored().filter((r) => r.id !== runId),
    );
    this.bus.emit('bulk.changed', { workspaceId: run.workspaceId, runId, run: null });
  }

  // ------------------------------------------------------------------ internals

  private async startItem(runId: string, key: string) {
    const run = this.require(runId);
    const input = run.inputs[key]!;
    const target = run.target;
    try {
      if (target.kind === 'agent') {
        const session = await this.deps.createSession({
          workspaceId: run.workspaceId,
          agentId: target.agentId,
          title: input.title,
          prompt: [{ type: 'text', text: input.prompt }],
          permissionProfile: target.permissionProfile,
          bringChanges: false,
          ...(target.hostSandbox !== undefined ? { hostSandbox: target.hostSandbox } : {}),
          ...(target.baseRef && target.baseRef !== 'HEAD' ? { baseRef: target.baseRef } : {}),
          ...(input.workItem ? { workItemRef: input.workItem.ref } : {}),
          ...(input.branch ? { branch: input.branch } : {}),
        });
        this.update(runId, (r) => {
          const i = r.items.find((x) => x.key === key)!;
          Object.assign(i, { status: 'started', sessionId: session.id, runId: null, error: null, branch: session.branch, attempts: i.attempts + 1 });
        });
        // A start that already failed (before this run saw the session) is caught here as well.
        this.onSession(this.repos.sessions.get(session.id) ?? session);
      } else {
        // WF-02: the item becomes the run's work item; the filled template is `{{workItem.description}}`.
        const workItem: Record<string, string> = { title: input.title, description: input.prompt };
        if (input.workItem?.ref) workItem.ref = input.workItem.ref;
        if (input.workItem?.url) workItem.url = input.workItem.url;
        if (input.workItem?.acceptance) workItem.acceptance = input.workItem.acceptance;
        if (input.task) workItem.task = input.task;
        const wf = await this.deps.startWorkflow({ workspaceId: run.workspaceId, workflowId: target.workflowId, workItem, agentOverrides: target.agentOverrides });
        this.update(runId, (r) => {
          const i = r.items.find((x) => x.key === key)!;
          Object.assign(i, { status: 'started', runId: wf.id, sessionId: null, error: null, attempts: i.attempts + 1 });
          if (r.targetLabel === r.targetId) r.targetLabel = wf.workflowName;
        });
      }
    } catch (err) {
      const message = ((err as Error).message || 'The start failed.').slice(0, 300);
      this.update(runId, (r) => {
        const i = r.items.find((x) => x.key === key)!;
        Object.assign(i, { status: 'failed', error: message, attempts: i.attempts + 1 });
      });
    }
  }

  private onSession(session: Session) {
    if (session.state !== 'interrupted') {
      // Brought back from Needs you or with a message: it works now, so Retry would start a second agent on the item.
      if (isTerminal(session.state)) return;
      for (const run of this.stored()) {
        if (!run.items.some((i) => i.sessionId === session.id && i.status === 'failed')) continue;
        this.update(run.id, (r) => {
          for (const i of r.items) if (i.sessionId === session.id && i.status === 'failed') Object.assign(i, { status: 'started', error: null });
        });
      }
      return;
    }
    for (const run of this.stored()) {
      const item = run.items.find((i) => i.sessionId === session.id && i.status === 'started');
      if (!item) continue;
      if (this.repos.turns.list(session.id).length > 0) return; // it worked before it stopped: not a failed start
      const reason = this.repos.events
        .list(session.id)
        .flatMap((e) => (e.type === 'session.state_changed' && e.to === 'interrupted' ? [e.reason] : []))
        .at(-1);
      this.update(run.id, (r) => {
        const i = r.items.find((x) => x.key === item.key)!;
        Object.assign(i, { status: 'failed', error: reason ?? 'The session stopped before it started.' });
      });
      return;
    }
  }

  private stored(): StoredRun[] {
    return this.repos.settings.get<StoredRun[]>(KEY, []);
  }

  private require(runId: string): StoredRun {
    const run = this.stored().find((r) => r.id === runId);
    if (!run) throw new RpcError('not_found', 'That bulk start is no longer listed.');
    return run;
  }

  private save(run: StoredRun) {
    const rest = this.stored().filter((r) => r.id !== run.id);
    this.repos.settings.set(KEY, [run, ...rest].slice(0, KEEP));
    this.bus.emit('bulk.changed', { workspaceId: run.workspaceId, runId: run.id, run: view(run) });
  }

  private update(runId: string, change: (run: StoredRun) => void) {
    const run = this.require(runId);
    change(run);
    const all = this.stored().map((r) => (r.id === runId ? run : r));
    this.repos.settings.set(KEY, all);
    this.bus.emit('bulk.changed', { workspaceId: run.workspaceId, runId, run: view(run) });
  }
}

/** The view without the stored inputs (prompts stay in the host). */
function view(run: StoredRun): BulkRun {
  const { target: _t, inputs: _i, ...rest } = run;
  return { ...rest, items: rest.items.map((i: BulkItem) => ({ ...i })) };
}

/** The session of a run's current step when that session is still queued. */
export function queuedSessionOf(run: WorkflowRunView | null, stateOf: (sessionId: string) => string | null): string | null {
  if (!run || run.status !== 'running') return null;
  const ids = run.nodes.filter((n) => n.status === 'running' && n.sessionId).map((n) => n.sessionId!);
  return ids.find((id) => stateOf(id) === 'queued') ?? null;
}
