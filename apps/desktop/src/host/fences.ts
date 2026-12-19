import { realpathSync } from 'node:fs';
import {
  FENCE_LIMITS,
  RpcError,
  TRANSIENT_EVENTS,
  type DistributiveOmit,
  type FenceOutsideFile,
  type FenceOverlap,
  type FenceView,
  type MessageOrigin,
  type NewSessionEvent,
  type PromptBlock,
  type Session,
  type SessionEvent,
  type ToolKind,
  type Turn,
} from '@ade/contracts';
import { LINKED_REFUSED } from '@ade/contracts'; // ST-12
import type { changedFiles, restorePaths, snapshot } from '@ade/git';
import { givenTitle, fenceFrom, fenceMessage, fencePath, fencesOverlap, isTerminal, nameList, outside, repoPath, suggestFence } from '@ade/session-core';
import type { EventBus } from './bus.ts';

type EventInput = DistributiveOmit<NewSessionEvent, 'sessionId'>;

export const FENCE_EVENTS = ['fence.set', 'fence.crossed', 'fence.restored'] as const;
/** Edits the user makes in a terminal between turns show up after this long at most. */
const CACHE_MS = 3000;
const WRITE_KINDS: ReadonlySet<ToolKind> = new Set(['edit', 'delete', 'move']);

export interface FenceDeps {
  bus: EventBus;
  /** `SessionService.record`: stores and publishes an event. */
  record(sessionId: string, event: EventInput, turnId?: string | null): unknown;
  session(sessionId: string): Session | null;
  /** PL-11: the name the session shows (defaults to its title). */
  name?(session: Session): string;
  /** Every session of a workspace, for overlaps. */
  sessions(workspaceId: string): Session[];
  turns(sessionId: string): Turn[];
  /** The session's `fence.*` events, in order. */
  fenceEvents(sessionId: string): SessionEvent[];
  /** The text of the session's first message. */
  firstPrompt(sessionId: string): string;
  hasActiveTurn(sessionId: string): boolean;
  /** `SessionService.prompt`: sends now when idle, else queues. */
  prompt(sessionId: string, content: PromptBlock[], origin: MessageOrigin): Promise<unknown>;
  /** PL-04: the files a session had changed at its last checkpoint, when known. */
  touched(sessionId: string): readonly string[] | undefined;
  git: { changedFiles: typeof changedFiles; snapshot: typeof snapshot; restorePaths: typeof restorePaths };
  /** RV-11: the checkpoint on the base the session has now, when it moved after `at`. */
  onCurrentBase(session: Session, checkpoint: string, at: string): Promise<string>;
  audit(entry: { workspaceId: string; sessionId: string; actor: string; action: string; detail: Record<string, unknown> }): void;
  /** True on Windows: patterns ignore case there. */
  caseInsensitive: boolean;
  /** ST-12: the session has linked repositories; a fence covers one repository, so it is refused. */
  linked?(sessionId: string): boolean;
}

interface TurnWatch {
  turnId: string;
  index: number;
  /** Paths already reported for this turn (by either detector). */
  seen: Set<string>;
  kinds: Map<string, ToolKind>;
  notified: boolean;
}

/**
 * CN-10: a session's fence, the paths it may change. A fence is a supervisor's boundary, not a sandbox: this
 * service never blocks or undoes anything on its own. It records a `fence.crossed` event when a reported edit
 * lands outside the fence (live) and when Git shows other files changed between the turn's checkpoints (when the
 * turn ends). "Put back" restores named files in the session's worktree only after the user asks.
 */
export class FenceService {
  private readonly turns = new Map<string, TurnWatch>();
  private readonly globs = new Map<string, string[]>();
  private readonly chains = new Map<string, Promise<void>>();
  private readonly changeCache = new Map<string, { key: string; at: number; files: string[] }>();
  private readonly off: () => void;
  private disposed = false;

  constructor(private readonly deps: FenceDeps) {
    this.off = deps.bus.on('session.event', (e) => this.onEvent(e));
  }

  dispose(): void {
    this.disposed = true;
    this.off();
  }

  /** Waits for crossings still being recorded (tests). */
  async idle(sessionId: string): Promise<void> {
    await this.chains.get(sessionId);
  }

  async get(sessionId: string, draft?: string[]): Promise<FenceView> {
    const session = this.require(sessionId);
    const state = fenceFrom(this.deps.fenceEvents(sessionId));
    const globs = draft ?? state.globs;
    const changed = await this.changeSet(session).catch(() => [] as string[]);
    const ci = this.deps.caseInsensitive;
    const latest = new Map<string, { turnId: string; turnIndex: number; source: 'reported' | 'git' }>();
    for (const c of state.crossings) latest.set(ci ? c.path.toLowerCase() : c.path, c);
    const out: FenceOutsideFile[] = outside(changed, globs, ci)
      .slice(0, FENCE_LIMITS.outside)
      .map((path) => {
        const c = latest.get(ci ? path.toLowerCase() : path);
        return { path, turnId: c?.turnId ?? null, turnIndex: c?.turnIndex ?? null, source: c?.source ?? 'git' };
      });
    return { globs, changed: changed.length, outside: out, overlaps: this.overlaps(session, globs) };
  }

  /** PL-15: the session's fence as saved now (empty when it has none). */
  globsOf(sessionId: string): string[] {
    return [...this.fence(sessionId)];
  }

  async suggest(sessionId: string): Promise<{ globs: string[] }> {
    const session = this.require(sessionId);
    const changed = await this.changeSet(session).catch(() => [] as string[]);
    return { globs: suggestFence(this.deps.firstPrompt(sessionId), changed) };
  }

  async set(sessionId: string, globs: string[], tellAgent: boolean): Promise<FenceView> {
    const session = this.require(sessionId);
    if (isTerminal(session.state)) throw new RpcError('session_ended', 'This session has ended.');
    if (globs.length && this.deps.linked?.(sessionId)) throw new RpcError('linked', LINKED_REFUSED); // ST-12
    const unique = globs.map((g) => fencePath(g)).filter((g, i, all) => g && all.indexOf(g) === i);
    this.deps.record(sessionId, { type: 'fence.set', globs: unique });
    this.globs.set(sessionId, unique);
    this.deps.audit({ workspaceId: session.workspaceId, sessionId, actor: 'user', action: 'fence.set', detail: { globs: unique } });
    if (tellAgent && unique.length) await this.deps.prompt(sessionId, [{ type: 'text', text: fenceMessage(unique) }], 'fence');
    return this.get(sessionId);
  }

  async restore(sessionId: string, turnId: string, paths: string[]): Promise<FenceView> {
    const session = this.require(sessionId);
    if (session.inPlace) throw new RpcError('in_place', 'This session works in your checkout, so ADE does not put files back for it.');
    if (!session.worktreePath) throw new RpcError('no_worktree', 'This session has no worktree.');
    if (this.deps.hasActiveTurn(sessionId) || !['ready', 'interrupted'].includes(session.state)) throw new RpcError('busy', 'Wait until the turn ends.');
    const turn = this.deps.turns(sessionId).find((t) => t.id === turnId);
    if (!turn?.startCheckpoint) throw new RpcError('no_checkpoint', 'That turn has no checkpoint to put files back from.');
    // Only paths this turn was seen crossing with, so the call can never write anything else.
    const crossed = new Set(fenceFrom(this.deps.fenceEvents(sessionId)).crossings.filter((c) => c.turnId === turnId).map((c) => c.path));
    const wanted = paths.map((p) => fencePath(p)).filter((p, i, all) => crossed.has(p) && all.indexOf(p) === i);
    if (!wanted.length) throw new RpcError('invalid', 'Those files did not cross the fence in that turn.');
    const { restored, failed } = await this.deps.git.restorePaths(session.worktreePath, await this.deps.onCurrentBase(session, turn.startCheckpoint, turn.startedAt), wanted);
    this.changeCache.delete(sessionId);
    if (restored.length) {
      this.deps.record(sessionId, { type: 'fence.restored', turnId, paths: restored }, turnId);
      this.deps.audit({ workspaceId: session.workspaceId, sessionId, actor: 'user', action: 'fence.restored', detail: { turnIndex: turn.index, paths: restored, checkpoint: turn.startCheckpoint } });
    }
    if (failed.length) {
      const lines = failed.slice(0, 5).map((f) => `${f.path}: ${f.message}`);
      throw new RpcError('restore_failed', `${restored.length ? `Put back ${restored.length} of ${wanted.length} files. ` : ''}Could not put back ${lines.join('; ')}`);
    }
    return this.get(sessionId);
  }

  // ------------------------------------------------------------------------------------------- detection

  private onEvent(e: SessionEvent) {
    if (this.disposed || TRANSIENT_EVENTS.has(e.type)) return;
    const id = e.sessionId;
    switch (e.type) {
      case 'fence.set':
        this.globs.set(id, [...e.globs]);
        this.changeCache.delete(id);
        return;
      case 'turn.started':
        this.turns.set(id, { turnId: e.turnId, index: e.index, seen: new Set(), kinds: new Map(), notified: false });
        return;
      case 'tool.call': {
        const watch = this.turns.get(id);
        if (!watch) return;
        watch.kinds.set(e.toolCallId, e.kind);
        if (!WRITE_KINDS.has(e.kind)) return;
        const reported = [...e.locations, ...e.content.flatMap((c) => (c.type === 'diff' ? [c.path] : []))];
        this.later(id, () => this.reported(id, watch, reported));
        return;
      }
      case 'tool.update': {
        const watch = this.turns.get(id);
        const kind = watch?.kinds.get(e.toolCallId);
        if (!watch || !kind || !WRITE_KINDS.has(kind) || !e.content) return;
        const reported = e.content.flatMap((c) => (c.type === 'diff' ? [c.path] : []));
        if (reported.length) this.later(id, () => this.reported(id, watch, reported));
        return;
      }
      case 'turn.ended': {
        const watch = this.turns.get(id);
        if (!watch || watch.turnId !== e.turnId) return;
        this.later(id, () => this.turnEnded(id, watch));
        return;
      }
      case 'session.state_changed':
        if (isTerminal(e.to)) {
          this.turns.delete(id);
          this.globs.delete(id);
          this.changeCache.delete(id);
        }
        return;
      default:
        return;
    }
  }

  /** Runs after the bus has delivered the triggering event to every listener, in order per session. */
  private later(sessionId: string, job: () => Promise<void> | void) {
    const next = (this.chains.get(sessionId) ?? Promise.resolve())
      .then(job)
      .catch((err: unknown) => console.error('[host] fence check failed', err));
    this.chains.set(sessionId, next);
    void next.then(() => {
      if (this.chains.get(sessionId) === next) this.chains.delete(sessionId);
    });
  }

  private fence(sessionId: string): string[] {
    let globs = this.globs.get(sessionId);
    if (!globs) {
      globs = fenceFrom(this.deps.fenceEvents(sessionId)).globs;
      this.globs.set(sessionId, globs);
    }
    return globs;
  }

  private roots(session: Session): string[] {
    const worktree = session.worktreePath;
    if (!worktree) return [];
    const roots = [worktree];
    try {
      const real = realpathSync.native(worktree);
      if (real !== worktree) roots.push(real);
    } catch {
      // gone: nothing can be placed under it
    }
    return roots;
  }

  private reported(sessionId: string, watch: TurnWatch, reported: string[]) {
    const globs = this.fence(sessionId);
    const session = this.deps.session(sessionId);
    if (!globs.length || !session || this.disposed) return;
    // Paths outside the worktree are the sandbox's business (CN-05), not the fence's.
    const paths = reported.map((p) => repoPath(p, this.roots(session))).filter((p): p is string => p !== null);
    this.cross(session, watch, 'reported', outside(paths, globs, this.deps.caseInsensitive));
  }

  private async turnEnded(sessionId: string, watch: TurnWatch) {
    const globs = this.fence(sessionId);
    const session = this.deps.session(sessionId);
    if (!globs.length || !session?.worktreePath || this.disposed) return;
    const turn = this.deps.turns(sessionId).find((t) => t.id === watch.turnId);
    if (!turn?.startCheckpoint || !turn.endCheckpoint) return;
    const changes = await this.deps.git.changedFiles(session.worktreePath, turn.startCheckpoint, turn.endCheckpoint);
    // A file moved out of the fence is outside by its new path; one moved in left its old place outside.
    const paths = changes.flatMap((c) => (c.oldPath ? [c.path, c.oldPath] : [c.path]));
    this.cross(session, watch, 'git', outside(paths, globs, this.deps.caseInsensitive));
  }

  private cross(session: Session, watch: TurnWatch, source: 'reported' | 'git', paths: string[]) {
    const key = (p: string) => (this.deps.caseInsensitive ? p.toLowerCase() : p);
    const fresh = paths.filter((p) => !watch.seen.has(key(p)));
    if (!fresh.length || this.disposed) return;
    for (const p of fresh) watch.seen.add(key(p));
    const listed = fresh.slice(0, FENCE_LIMITS.paths);
    this.deps.record(session.id, { type: 'fence.crossed', turnId: watch.turnId, turnIndex: watch.index, source, paths: listed, more: fresh.length - listed.length }, watch.turnId);
    this.deps.audit({ workspaceId: session.workspaceId, sessionId: session.id, actor: 'system', action: 'fence.crossed', detail: { turnIndex: watch.index, source, paths: listed, more: fresh.length - listed.length } });
    this.changeCache.delete(session.id);
    if (!watch.notified) {
      watch.notified = true;
      this.deps.bus.emit('notify', { sessionId: session.id, kind: 'fence-breach', title: `${this.deps.name?.(session) ?? session.title} changed files outside its fence`, body: nameList(fresh) });
    }
  }

  // ------------------------------------------------------------------------------------------- views

  private require(sessionId: string): Session {
    const s = this.deps.session(sessionId);
    if (!s) throw new RpcError('not_found', 'No such session.');
    return s;
  }

  /** The files the session has changed against its base, as the worktree is now. Cached briefly between turns. */
  private async changeSet(session: Session): Promise<string[]> {
    if (!session.worktreePath || !session.baseCommit) return [];
    const last = this.deps.turns(session.id).at(-1);
    const key = `${session.state}:${last?.id ?? ''}:${last?.endCheckpoint ?? ''}:${this.deps.fenceEvents(session.id).length}`;
    const hit = this.changeCache.get(session.id);
    if (hit && hit.key === key && Date.now() - hit.at < CACHE_MS && !this.deps.hasActiveTurn(session.id)) return hit.files;
    const now = await this.deps.git.snapshot(session.worktreePath, null, 'ADE fence', session.inPlace);
    const files = (await this.deps.git.changedFiles(session.worktreePath, session.baseCommit, now)).flatMap((c) => (c.oldPath ? [c.path, c.oldPath] : [c.path]));
    const unique = files.filter((f, i) => files.indexOf(f) === i);
    this.changeCache.set(session.id, { key, at: Date.now(), files: unique });
    return unique;
  }

  private overlaps(session: Session, globs: string[]): FenceOverlap[] {
    if (!globs.length) return [];
    const out: FenceOverlap[] = [];
    for (const other of this.deps.sessions(session.workspaceId)) {
      if (other.id === session.id || isTerminal(other.state)) continue;
      const theirs = this.fence(other.id);
      const meet = fencesOverlap(globs, theirs, this.deps.touched(other.id) ?? [], this.deps.caseInsensitive, FENCE_LIMITS.overlapWith);
      if (meet.length) out.push({ sessionId: other.id, title: givenTitle(other), with: meet });
      if (out.length >= FENCE_LIMITS.overlaps) break;
    }
    return out;
  }
}
