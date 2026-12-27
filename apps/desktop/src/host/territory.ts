import { TERRITORY_LIMITS, TRANSIENT_EVENTS, type FileChange, type LandingsView, type Session, type SessionEvent, type TerritoryOwner, type TerritoryView, type Turn } from '@ade/contracts';
import { buildFolders, isTerminal, UNCOMMITTED_STATES, type TrackedFile } from '@ade/session-core';
import type { EventBus } from './bus.ts';

/**
 * PL-15 Territory: who works where in the checkout. The map is the checkout's HEAD (`git ls-tree -r -l`), its folders
 * sized by tracked bytes; owners come from three sources (live sessions, plan tasks not yet started, landings not yet
 * committed) and are folded by the pure `buildFolders`. Read only: nothing here writes to the repository, starts an
 * agent or calls a model. `territory.changed` tells an open page to reload, debounced, after a turn ends, a session
 * changes state, a fence is set or something lands.
 */

/** Session events after which the map may differ. */
const CHANGE_EVENTS: ReadonlySet<SessionEvent['type']> = new Set(['turn.ended', 'session.state_changed', 'fence.set', 'fence.restored', 'session.landed', 'checkpoint.created']);
/** Changes close together are announced once. */
export const TERRITORY_SETTLE_MS = 300;

export interface PendingTask {
  planPath: string;
  planTitle: string;
  taskId: string;
  title: string;
  paths: string[];
}

export interface TerritoryDeps {
  bus: EventBus;
  /** True on Windows: paths and patterns ignore case there (CN-10). */
  caseInsensitive: boolean;
  workspaceRoot(workspaceId: string): string | null;
  /** The workspace a session belongs to, or null. */
  workspaceOf(sessionId: string): string | null;
  sessions(workspaceId: string): Session[];
  turns(sessionId: string): Turn[];
  /** PL-04: the files a session had changed at its last checkpoint, when known. */
  touched(sessionId: string): readonly string[] | undefined;
  /** CN-10: the session's fence as saved now. */
  fence(sessionId: string): string[];
  /** PL-10: the session's read set, or null when it has none. */
  reads(sessionId: string): Promise<{ supported: boolean; paths: string[] } | null>;
  /** PL-08: plan tasks not yet started that name paths. */
  pendingTasks(workspaceId: string): Promise<PendingTask[]>;
  /** RV-22: the Landings view. */
  landings(workspaceId: string): Promise<LandingsView>;
  git: {
    revParse(cwd: string, ref: string): Promise<string>;
    treeSizes(cwd: string, commit: string): Promise<TrackedFile[]>;
    changedFiles(cwd: string, from: string, to: string): Promise<FileChange[]>;
  };
}

/** Where owners come from. Each source is asked independently; one that fails leaves the others standing. */
interface OwnerSource {
  readonly name: string;
  owners(workspaceId: string): Promise<TerritoryOwner[]>;
}

const newestCheckpoint = (turns: readonly Turn[]): string | null => {
  for (let i = turns.length - 1; i >= 0; i--) {
    const t = turns[i]!;
    if (t.endCheckpoint) return t.endCheckpoint;
    if (t.startCheckpoint) return t.startCheckpoint;
  }
  return null;
};

/** The live sessions of a workspace: not ended, not a bench attempt (HI-16 keeps those out of the normal groups). */
export const liveSessions = (sessions: readonly Session[]): Session[] => sessions.filter((s) => !isTerminal(s.state) && !s.benchRunId && !s.loopRunId);

class SessionSource implements OwnerSource {
  readonly name = 'sessions';
  /** Change sets keyed by worktree, base and checkpoint: a checkpoint never changes. */
  private readonly changes = new Map<string, FileChange[]>();

  constructor(private readonly deps: TerritoryDeps) {}

  async owners(workspaceId: string): Promise<TerritoryOwner[]> {
    const live = liveSessions(this.deps.sessions(workspaceId)).slice(0, TERRITORY_LIMITS.sessions);
    return Promise.all(live.map((s) => this.owner(s)));
  }

  private async owner(s: Session): Promise<TerritoryOwner> {
    const [changed, reads] = await Promise.all([this.changed(s), this.deps.reads(s.id).catch(() => null)]);
    return {
      id: s.id,
      type: 'session',
      sessionId: s.id,
      title: s.identity?.name ?? s.title,
      agentId: s.agentId,
      state: s.state,
      readsReported: reads ? reads.supported : true,
      globs: this.deps.fence(s.id).slice(0, 20),
      changed: changed.slice(0, TERRITORY_LIMITS.paths),
      read: (reads?.paths ?? []).slice(0, TERRITORY_LIMITS.paths),
      plan: null,
    };
  }

  /** Base to newest checkpoint, with line counts, plus any touched file Git did not list (no counts). */
  private async changed(s: Session): Promise<TerritoryOwner['changed']> {
    const out: TerritoryOwner['changed'] = [];
    const cp = newestCheckpoint(this.deps.turns(s.id));
    if (s.worktreePath && s.baseCommit && cp) {
      const key = `${s.worktreePath}\0${s.baseCommit}\0${cp}`;
      let list = this.changes.get(key);
      if (!list) {
        list = await this.deps.git.changedFiles(s.worktreePath, s.baseCommit, cp).catch(() => [] as FileChange[]);
        if (this.changes.size > 200) this.changes.clear();
        this.changes.set(key, list);
      }
      for (const c of list) out.push({ path: c.path, added: c.additions, removed: c.deletions });
    }
    const seen = new Set(out.map((c) => c.path));
    for (const p of this.deps.touched(s.id) ?? []) if (!seen.has(p)) out.push({ path: p, added: 0, removed: 0 });
    return out;
  }
}

class PlanSource implements OwnerSource {
  readonly name = 'plans';
  constructor(private readonly deps: TerritoryDeps) {}

  async owners(workspaceId: string): Promise<TerritoryOwner[]> {
    const tasks = (await this.deps.pendingTasks(workspaceId)).slice(0, TERRITORY_LIMITS.planTasks);
    return tasks.map((t) => ({
      id: `plan:${t.planPath}#${t.taskId}`,
      type: 'plan-task' as const,
      sessionId: null,
      title: `${t.taskId} ${t.title}`,
      agentId: null,
      state: null,
      readsReported: null,
      globs: t.paths.slice(0, 20),
      changed: [],
      read: [],
      plan: { path: t.planPath, title: t.planTitle, taskId: t.taskId },
    }));
  }
}

class LandingSource implements OwnerSource {
  readonly name = 'landings';
  constructor(private readonly deps: TerritoryDeps) {}

  async owners(workspaceId: string): Promise<TerritoryOwner[]> {
    const view = await this.deps.landings(workspaceId);
    const out: TerritoryOwner[] = [];
    for (const l of view.landings) {
      if (!UNCOMMITTED_STATES.includes(l.state)) continue;
      const files = l.files.filter((f) => f.state === 'as-landed' || f.state === 'changed-since');
      if (!files.length) continue;
      out.push({
        id: `landing:${l.id}`,
        type: 'landing',
        sessionId: l.sessionExists ? l.sessionId : null,
        title: l.identity?.name ?? l.title,
        agentId: l.agentId,
        state: null,
        readsReported: null,
        globs: [],
        changed: files.slice(0, TERRITORY_LIMITS.paths).map((f) => ({ path: f.path, added: f.added, removed: f.removed })),
        read: [],
        plan: null,
      });
      if (out.length >= TERRITORY_LIMITS.landings) break;
    }
    return out;
  }
}

export class TerritoryService {
  private readonly sources: OwnerSource[];
  /** HEAD's tracked files, per workspace root and commit. */
  private readonly trees = new Map<string, { commit: string; files: TrackedFile[]; total: number }>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly off: (() => void)[];
  private disposed = false;
  settleMs = TERRITORY_SETTLE_MS;

  constructor(private readonly deps: TerritoryDeps) {
    this.sources = [new SessionSource(deps), new PlanSource(deps), new LandingSource(deps)];
    this.off = [
      deps.bus.on('session.event', (e) => {
        if (TRANSIENT_EVENTS.has(e.type) || !CHANGE_EVENTS.has(e.type)) return;
        const ws = this.deps.workspaceOf(e.sessionId);
        if (ws) this.schedule(ws);
      }),
      deps.bus.on('session.changed', ({ workspaceId }) => this.schedule(workspaceId)),
      deps.bus.on('plans.changed', ({ workspaceId }) => this.schedule(workspaceId)),
      deps.bus.on('landings.changed', ({ workspaceId, run }) => {
        if (!run) this.schedule(workspaceId);
      }),
    ];
  }

  dispose(): void {
    this.disposed = true;
    for (const off of this.off) off();
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  async view(workspaceId: string): Promise<TerritoryView> {
    const ci = this.deps.caseInsensitive;
    const root = this.deps.workspaceRoot(workspaceId);
    const live = liveSessions(this.deps.sessions(workspaceId));
    const base = { workspaceId, computedAt: new Date().toISOString(), caseInsensitive: ci, liveSessions: live.length };
    const head = root ? await this.deps.git.revParse(root, 'HEAD').catch(() => null) : null;
    if (!root || !head) return { ...base, head: null, totalFiles: 0, totalBytes: 0, truncated: false, folders: [], owners: [] };
    const tree = await this.tree(root, head);
    const owners = (
      await Promise.all(
        this.sources.map((src) =>
          src.owners(workspaceId).catch((err: unknown) => {
            console.error(`[host] territory: ${src.name} failed`, err);
            return [] as TerritoryOwner[];
          }),
        ),
      )
    ).flat();
    const folders = buildFolders(tree.files, owners, ci);
    return {
      ...base,
      head,
      totalFiles: tree.total,
      totalBytes: folders[0]?.bytes ?? 0,
      truncated: tree.total > tree.files.length,
      folders,
      owners,
    };
  }

  private async tree(root: string, commit: string) {
    const hit = this.trees.get(root);
    if (hit?.commit === commit) return hit;
    const all = await this.deps.git.treeSizes(root, commit);
    const entry = { commit, files: all.slice(0, TERRITORY_LIMITS.files), total: all.length };
    this.trees.set(root, entry);
    return entry;
  }

  private schedule(workspaceId: string) {
    if (this.disposed) return;
    clearTimeout(this.timers.get(workspaceId));
    this.timers.set(
      workspaceId,
      setTimeout(() => {
        this.timers.delete(workspaceId);
        if (!this.disposed) this.deps.bus.emit('territory.changed', { workspaceId });
      }, this.settleMs),
    );
  }
}
