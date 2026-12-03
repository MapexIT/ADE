import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { AgentAuthRequiredError, type AgentRuntime, type LaunchWrapper } from '@ade/acp-client';
import { AGENT_LABELS, ASIDE_LIMITS, RpcError, type AgentId, type AsideFailure, type DistributiveOmit, type NewSessionEvent, type SandboxState, type Session, type SessionEvent } from '@ade/contracts';
import { changedFiles, git, revParse, snapshot } from '@ade/git';
import { ASIDE_EVENTS, asideAsOf, asideBriefInput, asideFold, asidePrompt, buildAsideBrief, byteLength, followUpChain, isTerminal, runningAsides, stepsFrom } from '@ade/session-core';
import type { EventBus } from './bus.ts';
import { askStream } from './one-shot.ts';
import type { Repositories } from './repositories.ts';
import type { SandboxProvider } from './session-service.ts';

type EventInput = DistributiveOmit<NewSessionEvent, 'sessionId'>;

/** What the service needs from the session service: recording and the live agent's capabilities. */
export interface AsideSessions {
  record(sessionId: string, event: EventInput): unknown;
  agentCapabilities(sessionId: string): { fork?: boolean } | null;
  hasActiveTurn(sessionId: string): boolean;
}

export interface AsideDeps {
  repos: Repositories;
  sessions: AsideSessions;
  runtimes: Map<AgentId, AgentRuntime>;
  bus: EventBus;
  /** Where the temporary worktrees go: ADE's own data folder, outside every repository. */
  tmpRoot: string;
  baseEnv: () => NodeJS.ProcessEnv;
  /** CN-07: read when an aside starts, so the composition root can wire the sandbox later. */
  sandbox: () => SandboxProvider | null;
  /** Extra folders the host sandbox lets the aside's agent write (the fake agent's state in tests). */
  extraWritable?: string[];
  platform?: NodeJS.Platform;
  ask?: typeof askStream;
  timeoutMs?: number;
}

interface Running {
  sessionId: string;
  ac: AbortController;
  done: Promise<void>;
}

/**
 * SR-12 Ask aside. A side question goes to the session's own agent as a second, separate read-only run in a temporary
 * detached worktree of the session's files as they are now, with every permission request refused. Nothing is ever
 * sent to the session's running conversation: no prompt, no cancel, no message. The question and the answer are
 * stored as `aside.*` events; the answer streams live as `aside.chunk`.
 */
export class AsideService {
  private readonly running = new Map<string, Running>();
  /** Asides that passed the limit check and are still preparing (snapshot, brief): they hold a slot already. */
  private readonly reserved: string[] = [];

  constructor(private readonly deps: AsideDeps) {}

  /** The session's aside events, oldest first. */
  list(sessionId: string): SessionEvent[] {
    this.deps.repos.sessions.require(sessionId);
    return this.deps.repos.events.listOfTypes(sessionId, ASIDE_EVENTS);
  }

  /** Closes asides that were running when ADE last quit, and removes their leftover worktrees. */
  async recover(): Promise<void> {
    for (const w of this.deps.repos.workspaces.list()) {
      for (const s of this.deps.repos.sessions.list(w.id)) {
        for (const asideId of runningAsides(this.deps.repos.events.listOfTypes(s.id, ASIDE_EVENTS))) {
          this.deps.sessions.record(s.id, { type: 'aside.failed', asideId, failure: 'closed', reason: 'ADE closed while the aside ran.', partial: '', durationMs: 0, refused: 0 });
        }
      }
    }
    if (!existsSync(this.deps.tmpRoot)) return;
    const left = await readdir(this.deps.tmpRoot).catch(() => []);
    if (!left.length) return;
    await rm(this.deps.tmpRoot, { recursive: true, force: true }).catch(() => undefined);
    for (const w of this.deps.repos.workspaces.list()) await git(['worktree', 'prune'], { cwd: w.rootPath }).catch(() => undefined);
  }

  isRunning(asideId: string) {
    return this.running.has(asideId);
  }

  async ask(sessionId: string, question: string, followUpOf: string | null = null): Promise<{ asideId: string }> {
    const s = this.deps.repos.sessions.require(sessionId);
    const runtime = this.deps.runtimes.get(s.agentId);
    const label = AGENT_LABELS[s.agentId];
    if (!runtime) throw new RpcError('agent_unavailable', `${label} is not installed, so it cannot answer an aside.`);
    if ('launchable' in runtime) {
      const ok = await (runtime as { launchable(): Promise<{ ok: boolean; reason?: string }> }).launchable();
      if (!ok.ok) throw new RpcError('agent_unavailable', ok.reason ?? `${label} cannot be started.`);
    }
    const mine = [...this.running.values()].filter((r) => r.sessionId === sessionId).length + this.reserved.filter((id) => id === sessionId).length;
    if (mine >= ASIDE_LIMITS.perSession) throw new RpcError('busy', `${ASIDE_LIMITS.perSession} asides are already running for this session. Wait for one or cancel it.`);
    if (this.running.size + this.reserved.length >= ASIDE_LIMITS.total) throw new RpcError('busy', `${ASIDE_LIMITS.total} asides are already running in ADE. Wait for one or cancel it.`);
    // Hold the slot through the awaits below, so two asks at once cannot both pass the check.
    this.reserved.push(sessionId);
    try {
      return await this.begin(s, runtime, sessionId, question, followUpOf);
    } finally {
      this.reserved.splice(this.reserved.indexOf(sessionId), 1);
    }
  }

  private async begin(s: Session, runtime: AgentRuntime, sessionId: string, question: string, followUpOf: string | null): Promise<{ asideId: string }> {

    const events = this.deps.repos.events.list(sessionId);
    let earlier: { question: string; answer: string }[] = [];
    if (followUpOf) {
      const asides = asideFold(events);
      const before = asides.find((a) => a.id === followUpOf);
      if (!before) throw new RpcError('not_found', 'That aside was deleted.');
      if (before.status === 'running') throw new RpcError('busy', 'Wait for that answer before asking a follow-up.');
      earlier = followUpChain(asides, followUpOf);
    }

    const root = this.deps.repos.workspaces.get(s.workspaceId)!.rootPath;
    const source = await this.sourceCommit(s, root, events);
    // Fork only when the agent advertised it and no prompt is in flight: whether an agent may fork a conversation in
    // the middle of a prompt is not settled (docs/DECISIONS.md, SR-12), so a working session gets the brief.
    const fork = !!this.deps.sessions.agentCapabilities(sessionId)?.fork && !!s.agentSessionId && !this.deps.sessions.hasActiveTurn(sessionId);
    let context: string | null = null;
    if (!fork) {
      const files = s.baseCommit ? await changedFiles(root, s.baseCommit, source).catch(() => []) : [];
      context = buildAsideBrief(asideBriefInput(events, files.map((f) => ({ path: f.path, additions: f.additions, deletions: f.deletions, status: f.status })))).text;
    }
    const sandbox: SandboxState = s.containment !== 'none' ? 'sandboxed' : runtime.sandboxFor('read-only', this.deps.platform ?? process.platform);
    const asideId = randomUUID();
    this.deps.sessions.record(sessionId, {
      type: 'aside.asked',
      asideId,
      question,
      followUpOf,
      mode: fork ? 'fork' : 'brief',
      context,
      contextBytes: context === null ? 0 : byteLength(context),
      asOf: asideAsOf(stepsFrom(events)),
      sandbox,
    });
    const ac = new AbortController();
    const prompt = asidePrompt({ mode: fork ? 'fork' : 'brief', brief: context, question, earlier });
    const entry: Running = { sessionId, ac, done: Promise.resolve() };
    this.running.set(asideId, entry);
    entry.done = this.run(s, root, asideId, source, prompt, fork ? s.agentSessionId : null, runtime, ac).finally(() => this.running.delete(asideId));
    return { asideId };
  }

  /** Stops a running aside. Nothing was or is sent to the session. Returns false when it was not running. */
  cancel(asideId: string): boolean {
    const r = this.running.get(asideId);
    if (!r) return false;
    r.ac.abort();
    return true;
  }

  async remove(sessionId: string, asideId: string): Promise<void> {
    const r = this.running.get(asideId);
    if (r) {
      r.ac.abort();
      await r.done;
    }
    this.deps.sessions.record(sessionId, { type: 'aside.deleted', asideId });
  }

  pin(sessionId: string, asideId: string, on: boolean): void {
    this.deps.sessions.record(sessionId, { type: 'aside.pinned', asideId, on });
  }

  /** Stops every running aside and waits for its temporary worktree to be removed. */
  async dispose(): Promise<void> {
    const all = [...this.running.values()];
    for (const r of all) r.ac.abort();
    await Promise.allSettled(all.map((r) => r.done));
  }

  /**
   * The session's files as they are now: a snapshot of its worktree (uncommitted and untracked files included,
   * ignored ones not). An ended session, or one whose worktree is gone, uses its last checkpoint.
   */
  private async sourceCommit(s: Session, root: string, events: readonly SessionEvent[]): Promise<string> {
    if (s.worktreePath && !isTerminal(s.state) && existsSync(s.worktreePath)) {
      try {
        return await snapshot(s.worktreePath, null, 'ADE aside', s.inPlace);
      } catch {
        // An empty or broken worktree: fall back to the checkpoint below.
      }
    }
    const last = [...events].reverse().find((e) => e.type === 'checkpoint.created');
    if (last?.type === 'checkpoint.created') return await revParse(root, last.ref).catch(() => last.ref);
    if (s.baseCommit) return s.baseCommit;
    return (await git(['rev-parse', 'HEAD'], { cwd: root })).trim();
  }

  private async run(s: Session, root: string, asideId: string, source: string, prompt: string, forkSessionId: string | null, runtime: AgentRuntime, ac: AbortController) {
    const started = Date.now();
    const path = join(this.deps.tmpRoot, `${s.id.slice(0, 8)}-${asideId.slice(0, 8)}`);
    let added = false;
    let answer = '';
    let refused = 0;
    try {
      await git(['worktree', 'add', '--detach', path, source], { cwd: root });
      added = true;
      if (ac.signal.aborted) throw new RpcError('cancelled', 'Cancelled.');
      let wrapper: LaunchWrapper | null = null;
      if (s.containment !== 'none') {
        wrapper = (await this.deps.sandbox()?.wrapperFor({ ...s, worktreePath: path }, root, this.deps.extraWritable ?? [])) ?? null;
        if (!wrapper) throw new Error('The host sandbox is not available, so the aside did not start.');
      }
      const result = await (this.deps.ask ?? askStream)(runtime, {
        cwd: path,
        prompt,
        baseEnv: this.deps.baseEnv(),
        wrapper,
        timeoutMs: this.deps.timeoutMs ?? ASIDE_LIMITS.timeoutMs,
        timeoutMessage: 'The aside did not finish in time.',
        signal: ac.signal,
        ...(forkSessionId ? { forkSessionId } : {}),
        onChunk: (text) => {
          answer += text;
          this.deps.bus.emit('aside.chunk', { sessionId: s.id, asideId, text });
        },
        onRefused: () => refused++,
      });
      this.deps.sessions.record(s.id, {
        type: 'aside.answered',
        asideId,
        text: cut(result.text || answer),
        durationMs: Date.now() - started,
        tokens: result.tokens,
        costUsd: result.costUsd,
        refused: Math.max(refused, result.refused),
      });
    } catch (err) {
      const { failure, reason } = describe(err, ac.signal.aborted, AGENT_LABELS[s.agentId]);
      this.deps.sessions.record(s.id, { type: 'aside.failed', asideId, failure, reason, partial: cut(answer), durationMs: Date.now() - started, refused });
    } finally {
      if (added) await git(['worktree', 'remove', '--force', path], { cwd: root }).catch(() => rm(path, { recursive: true, force: true }).catch(() => undefined));
    }
  }
}

const cut = (t: string) => (t.length > ASIDE_LIMITS.answer ? `${t.slice(0, ASIDE_LIMITS.answer)}\n[ADE cut the answer here]` : t);

function describe(err: unknown, aborted: boolean, label: string): { failure: AsideFailure; reason: string } {
  if (aborted) return { failure: 'cancelled', reason: 'Cancelled. Nothing was sent to the session.' };
  if (err instanceof AgentAuthRequiredError) return { failure: 'sign-in', reason: `${label} needs you to sign in, in its own flow. Sign in, then ask again.` };
  if (err instanceof RpcError && err.code === 'timeout') return { failure: 'timeout', reason: err.message };
  const message = err instanceof Error ? err.message : String(err);
  if (/not installed|cannot be started|ENOENT/i.test(message)) return { failure: 'not-installed', reason: message.slice(0, 1000) };
  return { failure: 'error', reason: message.slice(0, 1000) };
}
