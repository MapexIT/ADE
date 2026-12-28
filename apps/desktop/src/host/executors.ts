import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { batchCommand, findOnPath, toSpawnable, type Command } from '@ade/acp-client';
import type { AgentId, PromptBlock, SessionEvent } from '@ade/contracts';
import { changedFiles, diffPatch, git, snapshot } from '@ade/git';
import {
  renderPrompt,
  RUNNER_STOPPED,
  type AgentNode,
  type CommandNode,
  type ConnectorNode,
  type ExecutionContext,
  type HandOff,
  type LandNode,
  type NodeExecutor,
  type NodeResult,
} from '@ade/workflow-engine';
import type { EventBus } from './bus.ts';
import type { Repositories } from './repositories.ts';
import type { ReviewService } from './review-service.ts';
import type { SessionService } from './session-service.ts';
import { runArgv } from './run-command.ts';

/** Hand-off text limits: enough for an agent to act on, small enough for a prompt. */
const MAX_DIFF = 40_000;
const MAX_OUTPUT = 20_000;

export const tail = (text: string, max: number) =>
  text.length > max ? `[earlier output cut]\n${text.slice(-max)}` : text;

/** Where the run's work currently lives. Agent nodes move it forward; commands and land read it. */
export interface RunHead {
  sessionId: string | null;
  worktree: string;
  commit: string;
  /** What the step that made it handed on, to renew it when the user goes on working in that session (WF-06). */
  base?: string;
  summary?: string;
  diff?: string;
}

/** Per-run state the executors share. Persisted with the run so it survives a restart. */
export interface RunContext {
  runId: string;
  workflowName: string;
  workspaceId: string;
  repoRoot: string;
  /** The commit the run started from. Land diffs from here so every node's work lands together. */
  baseCommit: string;
  head: RunHead | null;
  agentOverrides: Partial<Record<AgentId, AgentId>>;
  /** Detached worktree for command nodes that run before any agent node. */
  scratchWorktree: string | null;
  /** Where the work was when each step last started, for a retry of that step (WF-08). */
  starts?: Record<string, RunHead | null>;
}

export interface ExecutorDeps {
  repos: Repositories;
  bus: EventBus;
  sessions: SessionService;
  review: ReviewService;
  worktreesDir: string;
  /** Turns `argv[0]` into something spawnable without a shell (resolves `.cmd` shims on Windows). */
  resolveCommand(argv: string[]): { command: Command; env: Record<string, string> } | null;
  /** Called when the context changes so the service can persist it. */
  saveContext(ctx: RunContext): void;
  /** Marks a session as started by a workflow, so it never fires workflow triggers itself. */
  claimSession(sessionId: string): void;
  /** CO-05, CO-08: runs a connector step's action on the run's work item and says what it did. */
  connectorAction?: ((connector: 'shortcut' | 'github', action: string, ref: string, text: string) => Promise<string>) | null;
  /** RV-12: commits, pushes and opens a pull request (set by the composition root). */
  openPullRequest?: ((sessionId: string, input: { files: string[]; title: string; body: string; draft: boolean; base?: string }) => Promise<{ url: string }>) | null;
}

const CANCELLED = 'The run was cancelled.';

const text = (t: string): PromptBlock[] => [{ type: 'text', text: t }];

/**
 * The commit a step starts from: the files as they are now, with what the user had changed in the last session and
 * what commands changed since. A worktree that is gone leaves what the last step ended with.
 */
async function startCommit(ctx: RunContext): Promise<string> {
  const at = ctx.head?.worktree ?? ctx.scratchWorktree;
  const known = ctx.head?.commit ?? ctx.baseCommit;
  if (!at) return known;
  const now = await snapshot(at, null, 'ADE workflow step').catch(() => null);
  if (!now) return known;
  // The same files: the known commit stays, so a session started from a commit keeps that history.
  return (await git(['diff', '--quiet', known, now], { cwd: at }).then(() => true, () => false)) ? known : now;
}

/**
 * RV-11: when the user moved the run's session onto a newer commit ("Move onto it"), the run goes on from there. Measured
 * from the commit it started from, the user's own commits would count as the run's work and land with it.
 */
function followMove(ctx: RunContext, repos: Repositories): void {
  const session = ctx.head?.sessionId ? repos.sessions.get(ctx.head.sessionId) : null;
  if (!session?.baseCommit || !repos.audit.movedFrom(session.id, session.createdAt)) return;
  ctx.baseCommit = session.baseCommit;
  ctx.head = { ...ctx.head!, base: session.baseCommit };
}

/** Last in the list, so the list also tells in which order the steps began. */
const starting = (ctx: RunContext, nodeId: string) => {
  const { [nodeId]: _before, ...others } = ctx.starts ?? {};
  ctx.starts = { ...others, [nodeId]: ctx.head };
};

/**
 * WF-08: puts the work back to where it was before `nodeId`, for a retry that runs the steps in `again` once more. A
 * step that does no work itself (a gate, a loop) begins where the first step after it did. Parallel steps take turns on
 * one line of work: when a step that does not run again began later, its result is built on this one, so the work stays.
 */
export function rewind(ctx: RunContext, nodeId: string, again: ReadonlySet<string>): void {
  const starts = Object.entries(ctx.starts ?? {});
  const own = starts.findIndex(([id]) => id === nodeId);
  const at = own >= 0 ? own : starts.findIndex(([id]) => again.has(id));
  if (at < 0) return;
  if (starts.slice(at).every(([id]) => again.has(id))) ctx.head = starts[at]![1];
  ctx.starts = Object.fromEntries(starts.filter(([id]) => !again.has(id)));
}

/**
 * WF-06: what a gate hands on when the user had the last session go on while it waited: its newest words and its
 * changes in place of those the step ended with. Null when nothing is new.
 */
export async function renewedPacket(ctx: RunContext, repos: Repositories, input: HandOff): Promise<Partial<HandOff> | null> {
  followMove(ctx, repos);
  const head = ctx.head;
  if (!head?.sessionId || !head.base || !existsSync(head.worktree)) return null;
  const summary = lastMessage(repos.events.list(head.sessionId));
  const now = await startCommit(ctx);
  const diff = now === head.commit ? head.diff : tail((await diffPatch(head.worktree, head.base, now)).toString('utf8'), MAX_DIFF);
  const swap = (text: string, old: string | undefined, next: string | undefined) => (!next || next === old ? text : old && text.includes(old) ? text.replace(old, () => next) : [text, next].filter((t) => t.trim()).join('\n\n'));
  const packet = { summary: swap(input.summary, head.summary, summary), diff: swap(input.diff, head.diff, diff) };
  if (packet.summary === input.summary && packet.diff === input.diff) return null;
  ctx.head = { ...head, commit: now, ...(summary ? { summary } : {}), ...(diff ? { diff } : {}) };
  return packet;
}

/**
 * Agent nodes start a normal session (same worktree, approvals, review and audit as any other session) from
 * where the previous node left off, wait for its first turn to end, and hand on its message and diff.
 */
export class AgentExecutor implements NodeExecutor<AgentNode> {
  readonly type = 'agent' as const;
  constructor(
    private readonly deps: ExecutorDeps,
    private readonly ctx: RunContext,
  ) {}

  async execute(node: AgentNode, packet: HandOff, exec: ExecutionContext): Promise<NodeResult> {
    const agentId = this.ctx.agentOverrides[node.agent] ?? node.agent;
    const prompt = renderPrompt(node.prompt, packet);
    followMove(this.ctx, this.deps.repos);
    starting(this.ctx, node.id);
    const base = await startCommit(this.ctx);
    // A step that waited its turn while the run was cancelled never starts a session.
    if (exec.signal.aborted) return { outcome: 'fail', packet: { summary: CANCELLED } };

    let sessionId: string | null = null;
    const early: SessionEvent[] = [];
    let onEvent: ((e: SessionEvent) => void) | null = null;
    const offEvent = this.deps.bus.on('session.event', (e) => {
      if (sessionId === null) early.push(e);
      else if (e.sessionId === sessionId) onEvent?.(e);
    });
    let onState: ((state: string) => void) | null = null;
    const offState = this.deps.bus.on('session.changed', ({ session }) => {
      if (session.id === sessionId) onState?.(session.state);
    });
    // WF-07: the session's latest reported cost, so a step that is stopped before its turn ends still counts it.
    let lastCost: number | null = null;
    const offUsage = this.deps.bus.on('context.usage', (u) => {
      if (u.sessionId === sessionId && u.costUsd !== null) lastCost = u.costUsd;
    });
    const costSoFar = () => (lastCost !== null ? { costUsd: lastCost } : {});

    try {
      const session = await this.deps.sessions.create({
        workspaceId: this.ctx.workspaceId,
        agentId,
        title: `${this.ctx.workflowName}: ${node.title ?? node.id}`,
        prompt: text(prompt),
        permissionProfile: node.profile,
        baseRef: base,
        ...(node.model ? { modelId: node.model } : {}),
        ...(node.skills.length ? { skills: node.skills } : {}),
        ...(packet.workItem.ref ? { workItemRef: packet.workItem.ref } : {}),
        // A stand-in agent may not know the model the step names for its own agent.
      }, { modelOptional: agentId !== node.agent });
      sessionId = session.id;
      this.deps.claimSession(session.id);
      exec.reportSession(session.id);

      const ended = await new Promise<{ stopReason: string; costUsd: number | null } | { failed: string }>(
        (resolve) => {
          const finish = (v: { stopReason: string; costUsd: number | null } | { failed: string }) => {
            exec.signal.removeEventListener('abort', abort);
            resolve(v);
          };
          const handle = (e: SessionEvent) => {
            if (e.type === 'turn.ended')
              finish({ stopReason: e.stopReason, costUsd: e.usage?.costUsd ?? null });
          };
          onEvent = handle;
          onState = (state) => {
            if (state === 'interrupted') finish({ failed: 'The session stopped before its turn ended.' });
            if (state === 'discarded') finish({ failed: 'The session was discarded.' });
          };
          const abort = () => {
            // When ADE closes, the session is interrupted with all others, and goes on from there.
            if (exec.signal.reason !== RUNNER_STOPPED) void this.deps.sessions.cancelStep(session.id).catch(() => undefined);
            finish({ failed: CANCELLED });
          };
          // Cancelled while the session was being created: the abort event has already fired, so stop the turn now.
          if (exec.signal.aborted) return abort();
          exec.signal.addEventListener('abort', abort);
          for (const e of early.splice(0)) if (e.sessionId === session.id) handle(e);
          const now = this.deps.repos.sessions.get(session.id)?.state;
          if (now === 'interrupted') finish({ failed: 'The session stopped before its turn ended.' });
        },
      );

      if ('failed' in ended)
        return { outcome: 'fail', sessionId: session.id, ...costSoFar(), packet: { summary: ended.failed } };

      const current = this.deps.repos.sessions.require(session.id);
      const turn = this.deps.repos.turns.list(session.id).at(-1);
      const endCommit =
        turn?.endCheckpoint ?? (await snapshot(current.worktreePath!, null, 'ADE workflow hand-off'));
      const diff = (await diffPatch(current.worktreePath!, base, endCommit)).toString('utf8');
      const summary = lastMessage(this.deps.repos.events.list(session.id)) || `${node.id} finished (${ended.stopReason}).`;
      const handed = tail(diff, MAX_DIFF);
      // WF-08: a step retried while this session worked starts from where the work was before it; this late result
      // must not move the run's work on to this session's.
      if (exec.isCurrent()) {
        this.ctx.head = { sessionId: session.id, worktree: current.worktreePath!, commit: endCommit, base, summary, diff: handed };
        this.deps.saveContext(this.ctx);
      }

      return {
        outcome: ended.stopReason === 'end_turn' ? 'pass' : 'fail',
        sessionId: session.id,
        turns: 1,
        ...(ended.costUsd !== null ? { costUsd: ended.costUsd } : costSoFar()),
        packet: { summary, diff: handed },
      };
    } catch (err) {
      return {
        outcome: 'fail',
        ...(sessionId ? { sessionId } : {}),
        ...costSoFar(),
        packet: { summary: (err as Error).message },
      };
    } finally {
      offEvent();
      offState();
      offUsage();
    }
  }
}

/** The agent's messages from its latest turn, which become the next node's `{{summary}}`. */
export function lastMessage(events: SessionEvent[]): string {
  let start = 0;
  events.forEach((e, i) => {
    if (e.type === 'turn.started') start = i;
  });
  return events
    .slice(start)
    .flatMap((e) => (e.type === 'agent.message' && !e.parentToolCallId ? [e.text] : []))
    .join('\n\n')
    .trim();
}

/** Command nodes run an argument array (never a shell string) where the run's work is, and pass on exit 0. */
export class CommandExecutor implements NodeExecutor<CommandNode> {
  readonly type = 'command' as const;
  constructor(
    private readonly deps: ExecutorDeps,
    private readonly ctx: RunContext,
  ) {}

  private async cwd(): Promise<string> {
    if (this.ctx.head) return this.ctx.head.worktree;
    if (!this.ctx.scratchWorktree) {
      const path = join(this.deps.worktreesDir, 'workflow-runs', this.ctx.runId);
      await git(['worktree', 'add', '--detach', path, this.ctx.baseCommit], { cwd: this.ctx.repoRoot });
      this.ctx.scratchWorktree = path;
      this.deps.saveContext(this.ctx);
    }
    return this.ctx.scratchWorktree;
  }

  async execute(node: CommandNode, _packet: HandOff, exec: ExecutionContext): Promise<NodeResult> {
    starting(this.ctx, node.id);
    const cwd = await this.cwd();
    const startedAt = new Date().toISOString();
    const result = await runArgv(node.run, { cwd, resolve: this.deps.resolveCommand, signal: exec.signal });
    if (!result)
      return {
        outcome: 'fail',
        packet: {
          checkOutput: `${node.run[0]} was not found on the PATH.`,
          summary: `${node.run[0]} was not found.`,
        },
      };
    const { code, output } = result;
    // Visible in the run history like any other run (CR-04).
    this.deps.repos.runs.record(
      {
        runConfigId: null,
        sessionId: this.ctx.head?.sessionId ?? null,
        worktreePath: cwd,
        command: node.run,
        startedAt,
        endedAt: new Date().toISOString(),
        exitCode: code,
        output,
      },
      this.ctx.workspaceId,
    );
    const pass = code === 0;
    return {
      outcome: pass ? 'pass' : 'fail',
      packet: {
        checkOutput: tail(output, MAX_OUTPUT),
        summary: `${node.run.join(' ')} ${pass ? 'passed' : `failed (exit ${code ?? 'none'})`}.`,
      },
    };
  }
}

/**
 * Land nodes only run after a gate the user approved (the schema requires one), which is the explicit user
 * action CLAUDE.md rule 4 asks for. Pull requests are not opened by ADE yet: the change is committed on the
 * session branch and the summary says so (RV-14 arrives in M7-T03).
 */
export class LandExecutor implements NodeExecutor<LandNode> {
  readonly type = 'land' as const;
  constructor(
    private readonly deps: ExecutorDeps,
    private readonly ctx: RunContext,
  ) {}

  async execute(node: LandNode, packet: HandOff): Promise<NodeResult> {
    followMove(this.ctx, this.deps.repos);
    const head = this.ctx.head;
    if (!head?.sessionId)
      return {
        outcome: 'fail',
        packet: { summary: 'There is nothing to land: no agent node made changes.' },
      };
    const files = (
      await changedFiles(head.worktree, this.ctx.baseCommit, await snapshot(head.worktree, null, 'ADE land'))
    ).map((c) => c.path);
    if (!files.length)
      return { outcome: 'fail', packet: { summary: 'There is nothing to land: the run changed no files.' } };
    const message = packet.workItem.title ? `${packet.workItem.title}` : this.ctx.workflowName;
    const mode = node.mode === 'apply' ? 'apply' : 'commit';
    const session = this.deps.repos.sessions.require(head.sessionId);
    let url: string | null = null;
    if (node.mode === 'pull-request' && this.deps.openPullRequest) {
      // Only reached after a gate approved it (the engine refuses land nodes without one).
      const body = [packet.workItem.description ?? '', packet.summary ?? '', `Opened by the ADE workflow "${this.ctx.workflowName}".`].filter(Boolean).join('\n\n');
      try {
        url = (await this.deps.openPullRequest(head.sessionId, { files, title: message, body, draft: false, base: this.ctx.baseCommit })).url;
      } catch (err) {
        // No GitHub CLI or no origin remote: both are checked before anything is committed, so commit only.
        const code = (err as { code?: string }).code;
        if (code !== 'no_gh' && code !== 'no_remote') throw err;
        await this.deps.review.land(head.sessionId, 'commit', files, message, this.ctx.baseCommit);
      }
    } else {
      await this.deps.review.land(head.sessionId, mode, files, message, this.ctx.baseCommit);
    }
    this.deps.repos.audit.append({
      workspaceId: this.ctx.workspaceId,
      sessionId: head.sessionId,
      actor: 'workflow',
      action: 'workflow.landed',
      detail: { runId: this.ctx.runId, mode: node.mode, files },
    });
    const summary =
      node.mode === 'apply'
        ? `Applied ${files.length} file(s) to your checkout.`
        : node.mode === 'commit'
          ? `Committed ${files.length} file(s) on ${session.branch}.`
          : url
            ? `Opened a pull request with ${files.length} file(s): ${url}`
            : `Committed ${files.length} file(s) on ${session.branch}. The GitHub CLI or an origin remote is missing, so push the branch and open the pull request yourself.`;
    return { outcome: 'pass', sessionId: head.sessionId, packet: { summary } };
  }
}

/**
 * Connector steps act on the run's work item (`workItem.ref`): `comment` posts the hand-off summary to the
 * Shortcut story or GitHub issue; `move:<workflow state id>` moves a Shortcut story.
 */
export class ConnectorExecutor implements NodeExecutor<ConnectorNode> {
  readonly type = 'connector' as const;
  constructor(private readonly deps: ExecutorDeps) {}

  async execute(node: ConnectorNode, packet: HandOff): Promise<NodeResult> {
    const ref = packet.workItem.ref;
    if (!ref) return { outcome: 'fail', packet: { summary: `The ${node.connector} step needs a work item, and this run was not started from one.` } };
    if (!this.deps.connectorAction) return { outcome: 'fail', packet: { summary: 'Connector actions are not available.' } };
    try {
      const text = packet.summary || `Update from the ADE workflow.`;
      return { outcome: 'pass', packet: { summary: await this.deps.connectorAction(node.connector, node.action, ref, text) } };
    } catch (err) {
      return { outcome: 'fail', packet: { summary: `The ${node.connector} action "${node.action}" failed: ${(err as Error).message}` } };
    }
  }
}

/** Resolves a command name on the PATH and how to spawn it without a shell. */
export function commandResolver(node: Command, nodeEnv: Record<string, string>) {
  return (argv: string[]): { command: Command; env: Record<string, string> } | null => {
    const name = argv[0];
    if (!name) return null;
    const path = /[\\/]/.test(name) ? name : findOnPath(name);
    if (!path) return null;
    const command = existsSync(path) ? (toSpawnable(path, node.command) ?? batchCommand(path)) : null;
    if (!command) return null;
    const usesNode = command.command === node.command;
    return {
      command: usesNode ? { command: command.command, args: [...node.args, ...command.args] } : command,
      env: usesNode ? nodeEnv : {},
    };
  };
}
