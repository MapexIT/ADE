import { existsSync, realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  RpcError,
  STALE_LIMITS,
  type Session,
  type SessionEvent,
  type SessionEventOf,
  type StaleDiff,
  type StalePrompt,
  type StaleReadsView,
} from '@ade/contracts';
import { changedFiles, fileAt, git, looksBinary, revParse, treePaths } from '@ade/git';
import {
  givenTitle,
  foundFold,
  isTerminal,
  newlyFound,
  readSet,
  readsSupported,
  seenFold,
  staleLandLines,
  staleReads,
  tellAgentPrompt,
  type CheckoutChange,
  type LandedBy,
  type LiveChange,
} from '@ade/session-core';
import type { EventBus } from './bus.ts';
import type { Repositories } from './repositories.ts';

/** The events a read set, its finds and its Seen answers are folded from. */
export const STALE_EVENTS = ['turn.started', 'turn.ended', 'tool.call', 'tool.update', 'user.message', 'stale.found', 'stale.seen'] as const;
/** A refresh the renderer asks for (selecting the session, window focus, the 60 s poll) runs at most this often. */
const REFRESH_MS = 10_000;
/** Turn ends and landings close together are worked out once. */
const SETTLE_MS = 250;
const LIVE_STATES: ReadonlySet<Session['state']> = new Set(['working', 'waiting-on-user', 'ready']);
/** A text file larger than this is not shown in the difference view. */
const DIFF_BYTES = 2 * 1024 * 1024;

type StaleEvent = Omit<SessionEventOf<'stale.found'>, 'sessionId' | 'seq' | 'ts'> | Omit<SessionEventOf<'stale.seen'>, 'sessionId' | 'seq' | 'ts'>;
type WorktreeSession = Session & { worktreePath: string; baseCommit: string };

export interface StaleReadsDeps {
  repos: Repositories;
  bus: EventBus;
  /** `SessionService.record`: stores and publishes an event. */
  record(sessionId: string, event: StaleEvent): unknown;
  /** True on Windows: paths ignore case there. */
  caseInsensitive: boolean;
}

interface FileStat {
  path: string;
  added: number;
  removed: number;
  binary: boolean;
}

/**
 * PL-10 Stale reads. Folds each session's read set from its events (ACP read and search tool calls with locations,
 * and attached files), then asks Git which of those files changed elsewhere since the session's base: in the checkout
 * (commits and uncommitted files), landed from another session, or in a live session's newest checkpoint. Each new
 * version found is recorded once as `stale.found`; Seen records `stale.seen`. ADE never tells the agent by itself:
 * the prompt is only drafted. No file watcher, no `git fetch` and no model.
 */
export class StaleReadsService {
  private readonly views = new Map<string, { view: StaleReadsView; at: number; sig: string }>();
  private readonly chains = new Map<string, Promise<StaleReadsView>>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly trees = new Map<string, Map<string, string>>();
  private readonly changeSets = new Map<string, { stats: FileStat[]; blobs: Map<string, string | null> }>();
  private readonly off: () => void;
  private disposed = false;
  /** How often a refresh asked for by the renderer runs (tests set 0). */
  refreshMs = REFRESH_MS;

  constructor(private readonly deps: StaleReadsDeps) {
    this.off = deps.bus.on('session.event', (e) => this.onEvent(e));
  }

  dispose(): void {
    this.disposed = true;
    this.off();
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  /** Waits for the session's scheduled and running work (tests). */
  async idle(sessionId: string): Promise<void> {
    while (this.timers.has(sessionId) || this.chains.has(sessionId)) {
      if (this.timers.has(sessionId)) await new Promise((r) => setTimeout(r, SETTLE_MS / 2));
      await this.chains.get(sessionId)?.catch(() => undefined);
    }
  }

  // ------------------------------------------------------------------------------------------- requests

  /** The last result, or a new one; `refresh` works it out again unless that happened in the last 10 s. */
  async get(sessionId: string, refresh = false): Promise<StaleReadsView> {
    this.require(sessionId);
    const hit = this.views.get(sessionId);
    if (hit && (!refresh || Date.now() - hit.at < this.refreshMs)) return hit.view;
    return this.compute(sessionId);
  }

  /**
   * PL-15: the files the session's agent read (tracked at its base), most recent first, and whether the agent reports
   * reads at all. Null for sessions with no worktree or base, and for ended ones.
   */
  async reads(sessionId: string): Promise<{ supported: boolean; paths: string[] } | null> {
    const s = this.deps.repos.sessions.get(sessionId);
    if (!s || isTerminal(s.state) || !s.worktreePath || !s.baseCommit) return null;
    const events = this.deps.repos.events.listOfTypes(sessionId, STALE_EVENTS);
    const tracked = await this.tracked(s.worktreePath, s.baseCommit);
    const ci = this.deps.caseInsensitive;
    const set = readSet(events, this.roots(s.worktreePath), (p) => tracked.get(ci ? p.toLowerCase() : p) ?? null);
    return { supported: readsSupported(set), paths: set.entries.map((e) => e.path) };
  }

  async diff(sessionId: string, path: string): Promise<StaleDiff> {
    const s = this.requireWorktree(sessionId);
    const view = await this.get(sessionId);
    const entry = view.entries.find((e) => e.path === path);
    if (!entry) throw new RpcError('not_found', 'That file is not a stale read of this session.');
    const old = await fileAt(s.worktreePath, s.baseCommit, path);
    let next: Buffer | null = null;
    if (entry.source === 'live') {
      const other = entry.otherSessionId ? this.deps.repos.sessions.get(entry.otherSessionId) : null;
      const cp = other ? this.newestCheckpoint(other.id) : null;
      if (other?.worktreePath && cp) next = await fileAt(other.worktreePath, cp, path);
    } else {
      const root = this.root(s);
      next = await readFile(join(root, ...path.split('/'))).catch(() => null);
    }
    const binary = looksBinary(old) || looksBinary(next) || (old?.length ?? 0) > DIFF_BYTES || (next?.length ?? 0) > DIFF_BYTES;
    return { path, oldText: binary ? '' : (old?.toString('utf8') ?? ''), newText: binary ? '' : (next?.toString('utf8') ?? ''), binary };
  }

  async seen(sessionId: string, paths: string[]): Promise<StaleReadsView> {
    this.requireWorktree(sessionId);
    const view = await this.get(sessionId);
    const wanted = new Set(paths);
    const entries = view.entries.filter((e) => wanted.has(e.path) && !e.seen).map((e) => ({ path: e.path, upstreamBlob: e.upstreamBlob }));
    if (entries.length) this.deps.record(sessionId, { type: 'stale.seen', entries: entries.slice(0, STALE_LIMITS.seen) });
    return this.compute(sessionId);
  }

  /** The drafted message for Tell the agent: the open entries (all when every one is seen) and their differences. */
  async prompt(sessionId: string): Promise<StalePrompt> {
    const s = this.requireWorktree(sessionId);
    const view = await this.get(sessionId);
    const open = view.entries.filter((e) => !e.seen);
    const entries = open.length ? open : view.entries;
    if (!entries.length) throw new RpcError('invalid', 'No file this agent read has changed elsewhere.');
    const diffs = new Map<string, string>();
    for (const e of entries) {
      const text = await this.upstreamDiff(s, e.path, e.source === 'live' ? e.otherSessionId : null).catch(() => '');
      if (text) diffs.set(e.path, text);
    }
    return { text: tellAgentPrompt(entries, diffs), files: entries.length };
  }

  /** RV-15 style: one line per open stale read, for the land audit entry. Never allowed to fail a landing. */
  async landWarnings(sessionId: string): Promise<string[]> {
    const view = await this.get(sessionId, true).catch(() => null);
    return view?.applies ? staleLandLines(view.entries) : [];
  }

  // ------------------------------------------------------------------------------------------- triggers

  private onEvent(e: SessionEvent) {
    if (this.disposed) return;
    if (e.type === 'turn.ended') this.schedule(e.sessionId);
    else if (e.type === 'session.landed') {
      const landed = this.deps.repos.sessions.get(e.sessionId);
      if (!landed) return;
      for (const other of this.deps.repos.sessions.list(landed.workspaceId)) if (other.id !== landed.id && !isTerminal(other.state)) this.schedule(other.id);
    } else if (e.type === 'session.state_changed' && isTerminal(e.to)) {
      this.views.delete(e.sessionId);
    }
  }

  private schedule(sessionId: string) {
    if (this.disposed || this.timers.has(sessionId)) return;
    const t = setTimeout(() => {
      this.timers.delete(sessionId);
      void this.compute(sessionId).catch((err: unknown) => console.error('[host] stale reads failed', err));
    }, SETTLE_MS);
    t.unref?.();
    this.timers.set(sessionId, t);
  }

  /** One computation per session at a time; a request during one waits for it and then runs again. */
  private compute(sessionId: string): Promise<StaleReadsView> {
    const prev = this.chains.get(sessionId) ?? Promise.resolve(null);
    const next = prev.catch(() => null).then(() => this.computeNow(sessionId));
    this.chains.set(sessionId, next);
    void next
      .catch(() => undefined)
      .then(() => {
        if (this.chains.get(sessionId) === next) this.chains.delete(sessionId);
      });
    return next;
  }

  private async computeNow(sessionId: string): Promise<StaleReadsView> {
    const s = this.deps.repos.sessions.get(sessionId);
    const view = await this.work(s, sessionId);
    if (this.disposed || !s) return view;
    // A new version of a file is recorded once, on the card of the turn running now or the last one.
    if (view.applies) {
      const events = this.deps.repos.events.listOfTypes(sessionId, ['stale.found']);
      const fresh = newlyFound(view.entries.filter((e) => !e.seen), foundFold(events));
      if (fresh.length) this.deps.record(sessionId, { type: 'stale.found', turnId: this.deps.repos.turns.list(sessionId).at(-1)?.id ?? null, entries: fresh });
    }
    const sig = JSON.stringify([view.applies, view.supported, view.bothChanged, view.entries]);
    const before = this.views.get(sessionId);
    this.views.set(sessionId, { view, at: Date.now(), sig });
    if (before?.sig !== sig) this.deps.bus.emit('staleReads.changed', { workspaceId: s.workspaceId, sessionId });
    return view;
  }

  private async work(s: Session | null, sessionId: string): Promise<StaleReadsView> {
    const computedAt = new Date().toISOString();
    const empty = (applies: boolean, supported = true, readCount = 0): StaleReadsView => ({
      sessionId,
      applies,
      supported,
      readCount,
      entries: [],
      bothChanged: 0,
      baseCommit: s?.baseCommit ?? null,
      checkoutHead: null,
      computedAt,
    });
    // Ended sessions and sessions in the checkout show nothing (criterion 14).
    if (!s || isTerminal(s.state) || s.inPlace || !s.worktreePath || !s.baseCommit) return empty(false);
    const ws = this.deps.repos.workspaces.get(s.workspaceId);
    if (!ws) return empty(false);
    const live = s as WorktreeSession;
    const events = this.deps.repos.events.listOfTypes(sessionId, STALE_EVENTS);
    const tracked = await this.tracked(live.worktreePath, live.baseCommit);
    const ci = this.deps.caseInsensitive;
    const set = readSet(events, this.roots(live.worktreePath), (p) => tracked.get(ci ? p.toLowerCase() : p) ?? null);
    const supported = readsSupported(set);
    if (!set.entries.length) return empty(true, supported);
    const key = (p: string) => (ci ? p.toLowerCase() : p);
    const wanted = new Set(set.entries.map((e) => key(e.path)));
    const head = await revParse(ws.rootPath, 'HEAD').catch(() => null);
    const [own, checkout, others] = await Promise.all([
      this.ownChanges(live),
      this.checkoutChanges(ws.rootPath, live.baseCommit, head, wanted, key),
      this.liveChanges(live, wanted, key),
    ]);
    const { entries, bothChanged } = staleReads({
      reads: set.entries,
      own,
      checkout,
      landed: this.landedBy(live),
      live: others,
      seen: seenFold(events),
      caseInsensitive: ci,
    });
    return { sessionId, applies: true, supported, readCount: set.entries.length, entries, bothChanged, baseCommit: live.baseCommit, checkoutHead: head, computedAt };
  }

  // ------------------------------------------------------------------------------------------- Git

  /** Every file tracked at a commit, keyed as paths are compared (lower case on Windows). Cached per commit. */
  private async tracked(cwd: string, commit: string): Promise<Map<string, string>> {
    const hit = this.trees.get(commit);
    if (hit) return hit;
    const map = new Map<string, string>();
    for (const p of await treePaths(cwd, commit)) map.set(this.deps.caseInsensitive ? p.toLowerCase() : p, p);
    if (this.trees.size > 20) this.trees.clear();
    this.trees.set(commit, map);
    return map;
  }

  private roots(worktree: string): string[] {
    const roots = [worktree];
    try {
      const real = realpathSync.native(worktree);
      if (real !== worktree) roots.push(real);
    } catch {
      // gone: nothing is placed under it
    }
    return roots;
  }

  private newestCheckpoint(sessionId: string): string | null {
    const turns = this.deps.repos.turns.list(sessionId);
    for (let i = turns.length - 1; i >= 0; i--) {
      const t = turns[i]!;
      if (t.endCheckpoint) return t.endCheckpoint;
      if (t.startCheckpoint) return t.startCheckpoint;
    }
    return null;
  }

  /** The session's own change set, from its base to its newest checkpoint (criterion 2). */
  private async ownChanges(s: WorktreeSession): Promise<string[]> {
    const cp = this.newestCheckpoint(s.id);
    if (!cp) return [];
    const changes = await changedFiles(s.worktreePath, s.baseCommit, cp).catch(() => []);
    return changes.flatMap((c) => (c.oldPath ? [c.path, c.oldPath] : [c.path]));
  }

  /**
   * Criterion 3: read files whose content in the checkout (commits and the working tree) differs from the session's
   * base, whitespace ignored. A change that is only in the working tree is "not committed".
   */
  private async checkoutChanges(root: string, base: string, head: string | null, wanted: Set<string>, key: (p: string) => string): Promise<CheckoutChange[]> {
    const total = (await numstat(root, [base])).filter((f) => wanted.has(key(f.path)));
    if (!total.length) return [];
    const uncommitted = head ? new Set((await numstat(root, ['HEAD'])).map((f) => key(f.path))) : new Set<string>();
    const present = total.filter((f) => existsSync(join(root, ...f.path.split('/'))));
    const blobs = new Map<string, string>();
    if (present.length) {
      const out = await git(['hash-object', '--stdin-paths'], { cwd: root, input: `${present.map((f) => f.path).join('\n')}\n` });
      out.split('\n').map((l) => l.trim()).filter(Boolean).forEach((sha, i) => blobs.set(present[i]!.path, sha));
    }
    return total.map((f) => ({ ...f, blob: blobs.get(f.path) ?? null, committed: !uncommitted.has(key(f.path)) }));
  }

  /** The newest `session.landed` of another session of the workspace, after this one started, for each path. */
  private landedBy(s: Session): Map<string, LandedBy> {
    const out = new Map<string, LandedBy>();
    const since = Date.parse(s.createdAt);
    for (const other of this.deps.repos.sessions.list(s.workspaceId)) {
      if (other.id === s.id) continue;
      for (const e of this.deps.repos.events.listOfTypes(other.id, ['session.landed'])) {
        if (e.type !== 'session.landed' || Date.parse(e.ts) <= since) continue;
        for (const path of e.files) {
          const prev = out.get(path);
          if (!prev || prev.at < e.ts) out.set(path, { sessionId: other.id, title: givenTitle(other), at: e.ts });
        }
      }
    }
    return out;
  }

  /** Criterion 5: other working or ready sessions (at most 8, most recently active first) and their change sets. */
  private async liveChanges(s: Session, wanted: Set<string>, key: (p: string) => string): Promise<LiveChange[]> {
    const activity = (o: Session) => this.deps.repos.turns.list(o.id).at(-1)?.startedAt ?? o.createdAt;
    const others = this.deps.repos.sessions
      .list(s.workspaceId)
      .filter((o) => o.id !== s.id && LIVE_STATES.has(o.state) && !o.inPlace && o.worktreePath && o.baseCommit)
      .sort((a, b) => activity(b).localeCompare(activity(a)))
      .slice(0, STALE_LIMITS.live);
    const out: LiveChange[] = [];
    for (const o of others) {
      const cp = this.newestCheckpoint(o.id);
      if (!cp) continue;
      const files = await this.checkpointChanges(o as WorktreeSession, cp).catch(() => [] as (FileStat & { blob: string | null })[]);
      for (const f of files) if (wanted.has(key(f.path))) out.push({ ...f, sessionId: o.id, title: givenTitle(o) });
    }
    return out;
  }

  /** A live session's changes from its base to a checkpoint, with each new blob id. Cached per checkpoint. */
  private async checkpointChanges(o: WorktreeSession, cp: string): Promise<(FileStat & { blob: string | null })[]> {
    const cacheKey = `${o.id}:${o.baseCommit}:${cp}`;
    const hit = this.changeSets.get(cacheKey);
    if (hit) return hit.stats.map((f) => ({ ...f, blob: hit.blobs.get(f.path) ?? null }));
    const stats = await numstat(o.worktreePath, [o.baseCommit, cp]);
    const raw = (await git(['diff', '--raw', '--no-abbrev', '-z', '--no-renames', o.baseCommit, cp], { cwd: o.worktreePath })).split('\0');
    const blobs = new Map<string, string | null>();
    for (let i = 0; i < raw.length; i++) {
      const meta = raw[i]!;
      if (!meta.startsWith(':')) continue;
      const sha = meta.slice(1).split(' ')[3] ?? '';
      const path = raw[++i];
      if (path) blobs.set(path, /^0+$/.test(sha) || !sha ? null : sha);
    }
    if (this.changeSets.size > 200) this.changeSets.clear();
    this.changeSets.set(cacheKey, { stats, blobs });
    return stats.map((f) => ({ ...f, blob: blobs.get(f.path) ?? null }));
  }

  /** The upstream difference of one file against the session's base, for the drafted message. */
  private async upstreamDiff(s: WorktreeSession, path: string, liveSessionId: string | null): Promise<string> {
    if (liveSessionId) {
      const o = this.deps.repos.sessions.get(liveSessionId);
      const cp = o ? this.newestCheckpoint(o.id) : null;
      if (!o?.worktreePath || !o.baseCommit || !cp) return '';
      return git(['--literal-pathspecs', 'diff', '--no-color', '-w', '--no-renames', o.baseCommit, cp, '--', path], { cwd: o.worktreePath });
    }
    return git(['--literal-pathspecs', 'diff', '--no-color', '-w', '--no-renames', s.baseCommit, '--', path], { cwd: this.root(s) });
  }

  // ------------------------------------------------------------------------------------------- helpers

  private root(s: Session): string {
    const ws = this.deps.repos.workspaces.get(s.workspaceId);
    if (!ws) throw new RpcError('not_found', 'Unknown workspace');
    return ws.rootPath;
  }

  private require(sessionId: string): Session {
    const s = this.deps.repos.sessions.get(sessionId);
    if (!s) throw new RpcError('not_found', 'No such session.');
    return s;
  }

  private requireWorktree(sessionId: string): WorktreeSession {
    const s = this.require(sessionId);
    if (isTerminal(s.state)) throw new RpcError('session_ended', 'This session has ended.');
    if (s.inPlace) throw new RpcError('in_place', 'This session works in your checkout, so it has no stale reads.');
    if (!s.worktreePath || !s.baseCommit) throw new RpcError('no_worktree', 'This session has no worktree.');
    return s as WorktreeSession;
  }
}

/**
 * `git diff --numstat -w --no-renames <args>`: files whose content differs, whitespace ignored. A text file with no
 * line left after ignoring whitespace is dropped; binary files keep 0 and 0.
 */
async function numstat(cwd: string, args: string[]): Promise<FileStat[]> {
  const out = await git(['diff', '--numstat', '-z', '-w', '--no-renames', ...args, '--'], { cwd });
  const files: FileStat[] = [];
  for (const entry of out.split('\0')) {
    if (!entry) continue;
    const [add = '0', del = '0', ...rest] = entry.split('\t');
    const path = rest.join('\t');
    if (!path) continue;
    const binary = add === '-';
    const added = binary ? 0 : Number(add);
    const removed = binary ? 0 : Number(del);
    if (!binary && added === 0 && removed === 0) continue;
    files.push({ path, added, removed, binary });
  }
  return files;
}
