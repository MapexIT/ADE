import {
  AGENT_LABELS,
  redactSecrets,
  RpcError,
  SENTINEL_LIMITS,
  SENTINEL_SETTING,
  SentinelSettings,
  type SentinelActivityPage,
  type SentinelActivityQuery,
  type SentinelActivityType,
  type SentinelHomes,
  type SentinelItem,
  type SentinelListInput,
  type SentinelProject,
  type SentinelRepo,
  type SentinelView,
  type SentinelWatch,
  type Session,
  type SessionEvent,
  type Workspace,
} from '@ade/contracts';
import { git } from '@ade/git';
import {
  givenTitle,
  inConflict,
  isTerminal,
  onBehalf,
  oneLine,
  ordersMerge,
  sentinelChanges,
  sentinelKindName,
  sentinelPrompt,
  sentinelReply,
  sentinelSignature,
  sentinelTitle,
  cutShort,
  type SentinelSnapshot,
} from '@ade/session-core';
import type { EventBus } from '../bus.ts';
import type { Database } from '../db.ts';
import type { GitHubGraph } from '../github-graph.ts';
import { PULL_REQUESTS_KEY } from '../pull-requests.ts';
import type { Repositories } from '../repositories.ts';
import { githubRepoOf, type ReviewStart } from '../review-start.ts';
import type { SessionService } from '../session-service.ts';
import { GitHubSource } from './github-source.ts';
import { ShortcutSource, type SentinelShortcut } from './shortcut-source.ts';
import { SentinelStore, type WatchRow, type WatchState } from './store.ts';

const HOUR = 3_600_000;
const PUSH_TIMEOUT_MS = 3 * 60_000;
const COMMENT_TRIES = 3;
/** The first look after start-up leaves main a moment to hand over the connector tokens; having them brings it forward. */
const FIRST_POLL_MS = 4000;

export interface SentinelDeps {
  db: Database;
  repos: Repositories;
  sessions: SessionService;
  bus: EventBus;
  graph: GitHubGraph;
  shortcut: () => SentinelShortcut | null;
  /** Finds a repository's remote and fetches pull requests (AP-14). */
  pulls: Pick<ReviewStart, 'homes' | 'remoteFor' | 'fetchPull'>;
  /** Ends a session as the user's Close does: its worktree goes, changes are kept as a patch (PL-13). */
  endSession: (sessionId: string) => Promise<unknown>;
}

interface LogMore {
  url?: string | null;
  sessionId?: string | null;
  user?: string | null;
  agent?: string | null;
}

/**
 * CO-17 Sentinel. Once a minute it reads every watched item, compares it with what it knew, and hands news to the one
 * session that handles the item, starting it when there is none. GitHub news only starts work by itself when someone
 * with access to the repository caused it; the rest waits for the user. The agent never posts or pushes: ADE posts the
 * comment in its reply, signed, and pushing to a pull request is the user's button.
 */
export class SentinelService {
  readonly store: SentinelStore;
  private readonly github: GitHubSource;
  private readonly shortcut: ShortcutSource;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private disposed = false;
  private started = false;
  /** One piece of work at a time per item, so two changes never start two sessions. */
  private readonly chains = new Map<string, Promise<void>>();
  private readonly off: (() => void)[];

  constructor(private readonly deps: SentinelDeps) {
    this.store = new SentinelStore(deps.db);
    this.github = new GitHubSource(deps.graph);
    this.shortcut = new ShortcutSource(deps.shortcut);
    this.off = [
      deps.bus.on('session.event', (e) => this.onEvent(e)),
      deps.bus.on('session.changed', ({ session }) => {
        if (session.startedBy !== 'sentinel') return;
        const row = isTerminal(session.state) ? this.store.bySession(session.id) : null;
        if (row?.state.stopping) void this.finish(row.id);
        this.publish();
      }),
    ];
  }

  // --- The clock ---------------------------------------------------------------------------------------------------

  start(): void {
    if (this.started || this.disposed) return;
    this.started = true;
    this.store.prune();
    this.schedule(FIRST_POLL_MS);
  }

  /** Main handed over the connector tokens, or the user changed one: look again at once. */
  credentialsChanged(): void {
    this.github.reset();
    if (this.started) this.schedule(0);
  }

  private schedule(ms: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.disposed || !this.started || !this.store.list().length) return;
    this.timer = setTimeout(() => void this.poll().finally(() => this.schedule(SENTINEL_LIMITS.pollMs)), ms);
    this.timer.unref?.();
  }

  /** One look at every watched item (or at one). Rounds never overlap. */
  async poll(id?: string): Promise<void> {
    while (this.running) await this.running;
    if (this.disposed) return;
    this.running = this.round(id)
      .catch((err: Error) => console.error('[sentinel]', err.message))
      .finally(() => (this.running = null));
    await this.running;
  }

  private async round(id?: string): Promise<void> {
    this.store.prune();
    const all = this.store.list().filter((r) => !id || r.id === id);
    for (const r of all) if (r.state.stopping) void this.finish(r.id);
    const rows = all.filter((r) => !r.state.stopping);
    const github = rows.filter((r) => r.item.source === 'github');
    const reads = github.length ? await this.github.read(github.map((r) => r.item)) : [];
    if (this.disposed) return;
    github.forEach((row, i) => {
      const read = reads[i]!;
      if ('problem' in read) this.failed(row.id, `Could not look at ${row.item.ref}`, read.problem);
      else this.look(row.id, read.snapshot, { subjectId: read.subjectId });
    });
    for (const row of rows.filter((r) => r.item.source === 'shortcut')) {
      try {
        const { snapshot, updatedAt } = await this.shortcut.read(row.item.ref, row.state.updatedAt);
        if (this.disposed) return;
        this.look(row.id, snapshot, { updatedAt });
      } catch (err) {
        if (this.disposed) return;
        this.failed(row.id, `Could not look at ${row.item.ref}`, (err as Error).message);
      }
    }
    this.publish();
  }

  private failed(id: string, what: string, problem: string): void {
    const row = this.store.get(id);
    if (!row) return;
    const isNew = row.state.problem !== problem;
    row.state = { ...row.state, problem, lastPollAt: new Date().toISOString() };
    this.store.save(row);
    // Once per problem, not once a minute.
    if (isNew) this.log(row, 'problem', `${what}: ${problem}`);
  }

  /** Compares one item with what was known, and queues what is new. */
  private look(id: string, snapshot: SentinelSnapshot, more: Partial<Pick<WatchState, 'subjectId' | 'updatedAt'>>): void {
    const row = this.store.get(id);
    if (!row || row.state.stopping) return;
    const { changes, cursor } = sentinelChanges(row.state.cursor, snapshot);
    const at = new Date().toISOString();
    const p = snapshot.pull;
    const state = row.state;
    row.item = { ...row.item, title: snapshot.title.slice(0, 1000), state: snapshot.state.slice(0, 200) };
    row.state = {
      ...state,
      ...more,
      cursor,
      pull: p ? { headRef: p.headRef, headSha: p.headSha, baseRef: p.baseRef, fork: p.fork, ci: p.ci, conflict: !snapshot.closed && inConflict(p.mergeable, state.pull?.conflict ?? false), approved: !snapshot.closed && !!p.approved } : null,
      failing: p?.failing ?? [],
      lastPollAt: at,
      lastChangeAt: changes.length ? at : state.lastChangeAt,
      // A change that could not be handed over keeps its reason until it is.
      problem: state.pending.length ? state.problem : null,
      sent: state.sent.filter((t) => Date.parse(t) > Date.now() - HOUR),
      // A comment that did arrive although the answer got lost is not posted twice.
      outbox: state.outbox.filter((o) => !snapshot.comments?.some((c) => c.text.trim() === o.text.trim())),
    };
    for (const c of changes) {
      if (c.type === 'state') {
        this.log(row, 'change', `${row.item.ref}: ${c.summary}`);
        continue;
      }
      const tooMany = c.trusted && row.state.sent.length >= SENTINEL_LIMITS.perHour;
      if (c.trusted && !tooMany) {
        row.state.pending = [...row.state.pending, c];
        this.log(row, 'change', `${row.item.ref}: ${c.summary}`, { url: c.url });
      } else {
        row.state.held = [...row.state.held, c].slice(-SENTINEL_LIMITS.held);
        const why = tooMany ? `${SENTINEL_LIMITS.perHour} messages went out in an hour` : `${c.author ?? 'Its author'} is not a member of the repository`;
        this.log(row, 'held', `${row.item.ref}: ${c.summary} (waits for you: ${why})`, { url: c.url });
      }
    }
    this.store.save(row);
    if (row.state.pending.length || row.state.outbox.length) void this.deliver(id);
  }

  // --- Handing over --------------------------------------------------------------------------------------------------

  private chain(id: string, work: () => Promise<void>): Promise<void> {
    const next = (this.chains.get(id) ?? Promise.resolve())
      .then(() => (this.disposed ? undefined : work()))
      .catch((err: Error) => console.error('[sentinel]', err.message));
    this.chains.set(id, next);
    void next.then(() => {
      if (this.chains.get(id) === next) this.chains.delete(id);
    });
    return next;
  }

  /** Waits for work under way (shutdown, and tests). */
  async settled(): Promise<void> {
    while (this.chains.size) await Promise.all(this.chains.values());
  }

  private deliver(id: string): Promise<void> {
    return this.chain(id, async () => {
      await this.postOutbox(id);
      try {
        await this.handOver(id);
      } catch (err) {
        // What was not handed over stays pending and is tried again at the next look.
        const ref = this.store.get(id)?.item.ref ?? '';
        this.failed(id, `Could not start work on ${ref}`, (err as Error).message);
      }
      this.publish();
    });
  }

  private async handOver(id: string): Promise<void> {
    const row = this.store.get(id);
    if (!row?.state.pending.length || !row.state.cursor || row.state.stopping) return;
    const { item } = row;
    const workspace = this.deps.repos.workspaces.getShown(row.workspaceId);
    if (!workspace) throw new Error('Its repository is no longer open in ADE. Stop watching it and watch it again to pick another.');
    const pull = item.kind === 'pull' ? row.state.pull : null;
    if (pull) await this.deps.pulls.fetchPull(item.url, workspace.id, pull.baseRef);
    const red = item.repo && row.state.pending.some((c) => c.type === 'ci-failed');
    const logs = red ? await this.github.logs(item.repo!, row.state.failing).catch(() => '') : '';
    const changes = row.state.pending.map((c) => (logs && c.type === 'ci-failed' ? { ...c, detail: `${c.detail}\n\n${logs}` } : c));
    const settings = this.settings();
    const open = this.session(row);
    const cli = AGENT_LABELS[open?.agentId ?? settings.agentId];
    const text = sentinelPrompt({
      item,
      snapshot: { title: row.state.cursor.title, body: row.state.cursor.body, pull: pull ? { ...pull, mergeable: pull.conflict ? 'no' : 'yes', failing: row.state.failing } : null },
      changes,
      first: !open,
      comments: settings.comments && item.kind !== 'draft',
    });
    const user = await this.who(item).catch(() => null);
    // Switched off, or ADE is closing: start nothing.
    const still = this.store.get(id);
    if (this.disposed || !still || still.state.stopping) return;
    let sessionId: string;
    if (open) {
      await this.deps.sessions.prompt(open.id, [{ type: 'text', text }], 'sentinel');
      sessionId = open.id;
    } else {
      const session = await this.deps.sessions.create(
        {
          workspaceId: workspace.id,
          agentId: settings.agentId,
          title: sentinelTitle(item),
          prompt: [{ type: 'text', text }],
          permissionProfile: settings.permissionProfile,
          ...(pull ? { baseRef: pull.headSha } : {}),
          ...(item.kind === 'issue' || item.kind === 'story' ? { workItemRef: item.ref } : {}),
        },
        { startedBy: 'sentinel' },
      );
      sessionId = session.id;
    }
    // The row may have moved on meanwhile: only what was handed over leaves the queue.
    const now = this.store.get(id);
    if (now) {
      now.sessionId = sessionId;
      now.state.pending = now.state.pending.slice(row.state.pending.length);
      now.state.sent = [...now.state.sent, new Date().toISOString()];
      if (!now.state.pending.length) now.state.problem = null;
      this.store.save(now);
    }
    const what = row.state.pending.map((c) => c.summary).join('; ');
    this.log(row, 'session', `${open ? 'Sent news to the session' : 'Started a session'} for ${item.ref}${onBehalf(user, cli)}: ${what}`, { sessionId, user, agent: cli });
    if (!open) this.deps.bus.emit('notify', { sessionId, kind: 'sentinel-started', title: 'Sentinel started a session', body: oneLine(`${item.ref} ${item.title}`) });
  }

  /** The session that handles an item, while it has not ended. */
  private session(row: WatchRow): Session | null {
    const s = row.sessionId ? this.deps.repos.sessions.get(row.sessionId) : null;
    return s && !isTerminal(s.state) ? s : null;
  }

  // --- Answering ----------------------------------------------------------------------------------------------------

  private onEvent(e: SessionEvent): void {
    if (e.type !== 'turn.ended' || this.disposed) return;
    const row = this.store.bySession(e.sessionId);
    if (!row) return;
    this.answer(row, e);
    // After the comment, so a session that is ending has answered first.
    if (row.state.stopping) void this.finish(row.id);
  }

  private answer(row: WatchRow, e: Extract<SessionEvent, { type: 'turn.ended' }>): void {
    if (cutShort(e.stopReason) || row.item.kind === 'draft' || !this.settings().comments) return;
    const events = this.deps.repos.events.list(e.sessionId);
    const from = events.findLast((x) => x.type === 'turn.started' && x.turnId === e.turnId)?.seq ?? 0;
    const said = events.flatMap((x) => (x.seq > from && x.seq < e.seq && x.type === 'agent.message' && !x.parentToolCallId ? [x.text] : []));
    const reply = sentinelReply(said.join('\n'));
    const session = reply ? this.deps.repos.sessions.get(e.sessionId) : null;
    if (!reply || !session) return;
    const cli = AGENT_LABELS[session.agentId];
    if (ordersMerge(reply)) {
      this.log(row, 'problem', `Did not comment on ${row.item.ref}: the comment would tell a bot to merge or approve, and the Sentinel never merges. It is in the session.`, { sessionId: session.id, agent: cli });
      return this.publish();
    }
    void this.chain(row.id, async () => {
      const user = await this.who(row.item).catch(() => null);
      const now = this.store.get(row.id);
      if (!now) return;
      now.state.outbox = [...now.state.outbox, { text: `${redactSecrets(reply).slice(0, 60_000)}\n\n${sentinelSignature(user ?? 'unknown', cli)}`, cli, tries: 0 }];
      this.store.save(now);
      await this.postOutbox(row.id);
      this.publish();
    });
  }

  private async postOutbox(id: string): Promise<void> {
    for (;;) {
      const row = this.store.get(id);
      const next = row?.state.outbox[0];
      if (!row || !next || this.disposed) return;
      const user = await this.who(row.item).catch(() => null);
      const by = { sessionId: row.sessionId, user, agent: next.cli };
      try {
        let url: string | null = null;
        if (row.item.source === 'shortcut') await this.shortcut.comment(row.item.ref, next.text);
        else if (row.state.subjectId) url = await this.github.comment(row.state.subjectId, next.text);
        else throw new Error('GitHub did not say where to post it.');
        this.editOutbox(id, (o) => o.slice(1));
        this.log(row, 'comment', `Commented on ${row.item.ref}${onBehalf(user, next.cli)}: ${oneLine(next.text.slice(0, next.text.lastIndexOf('\n\n')), 300)}`, { ...by, url });
      } catch (err) {
        const last = next.tries + 1 >= COMMENT_TRIES;
        this.editOutbox(id, (o) => (last ? o.slice(1) : [{ ...next, tries: next.tries + 1 }, ...o.slice(1)]));
        if (last || next.tries === 0) {
          this.log(row, 'problem', `Could not comment on ${row.item.ref}${onBehalf(user, next.cli)}: ${(err as Error).message} (${last ? 'gave up; the comment is in the session' : 'trying again at the next look'})`, by);
        }
        if (!last) return;
      }
    }
  }

  private editOutbox(id: string, edit: (o: WatchState['outbox']) => WatchState['outbox']): void {
    const row = this.store.get(id);
    if (!row) return;
    row.state.outbox = edit(row.state.outbox);
    this.store.save(row);
  }

  /** The user's own name on the item's platform. */
  private who(item: SentinelItem): Promise<string | null> {
    return item.source === 'github' ? this.github.who() : this.shortcut.who();
  }

  // --- What the user does --------------------------------------------------------------------------------------------

  settings(): SentinelSettings {
    const saved = SentinelSettings.safeParse(this.deps.repos.settings.raw(SENTINEL_SETTING) ?? {});
    return saved.success ? saved.data : SentinelSettings.parse({});
  }

  view(): SentinelView {
    return { watches: this.store.list().map((r) => this.shown(r)), pulls: this.sessionPulls() };
  }

  private shown(row: WatchRow): SentinelWatch {
    const s = row.sessionId ? this.deps.repos.sessions.get(row.sessionId) : null;
    return {
      ...row.item,
      id: row.id,
      workspaceId: row.workspaceId,
      workspaceName: this.deps.repos.workspaces.get(row.workspaceId)?.name ?? 'A repository that is no longer open',
      session: s ? { id: s.id, title: givenTitle(s), state: s.state, live: !isTerminal(s.state) } : null,
      createdAt: row.createdAt,
      lastPollAt: row.state.lastPollAt,
      lastChangeAt: row.state.lastChangeAt,
      problem: row.state.problem,
      pull: row.state.pull,
      held: row.state.stopping ? [] : row.state.held.map(({ type, summary, author, url }) => ({ type, summary, author, url })),
      stopping: row.state.stopping,
    };
  }

  private publish(): void {
    if (!this.disposed) this.deps.bus.emit('sentinel.changed', this.view());
  }

  private log(row: WatchRow, type: SentinelActivityType, message: string, more: LogMore = {}): void {
    this.store.log({ type, message: redactSecrets(message), ref: row.item.ref, url: more.url ?? row.item.url, sessionId: more.sessionId ?? null, user: more.user ?? null, agent: more.agent ?? null });
  }

  async watch(item: SentinelItem, workspaceId: string): Promise<SentinelWatch> {
    const workspace = this.requireHome(workspaceId);
    const there = this.store.byUrl(item.url);
    if (there) return this.shown(there.state.stopping ? await this.resume(there) : there);
    if (item.kind === 'pull' && item.repo && !(await this.deps.pulls.remoteFor(workspace.rootPath, item.repo).catch(() => null))) {
      throw new RpcError('wrong_repository', `${workspace.name} has no remote for ${item.repo}. Open a clone of ${item.repo} in ADE first.`);
    }
    if (this.store.list().length >= SENTINEL_LIMITS.watches) throw new RpcError('too_many', `The Sentinel watches at most ${SENTINEL_LIMITS.watches} items. Stop watching one first.`);
    const user = await this.who(item).catch(() => null);
    // A second press while the first was on its way finds the item watched.
    const raced = this.store.byUrl(item.url);
    if (raced) return this.shown(raced);
    const row = this.store.add(item, workspaceId);
    this.log(row, 'watch', `Started watching ${sentinelKindName(item.kind)} ${item.ref}${onBehalf(user, null)}: ${oneLine(item.title)}`, { user });
    await this.poll(row.id);
    if (!this.timer) this.schedule(SENTINEL_LIMITS.pollMs);
    return this.shown(this.store.get(row.id) ?? row);
  }

  /** A repository on this computer: a remote one cannot be fetched into or pushed from by the Sentinel yet. */
  private requireHome(workspaceId: string): Workspace {
    const w = this.deps.repos.workspaces.getShown(workspaceId);
    if (!w) throw new RpcError('not_found', 'That repository is not open in ADE.');
    if (w.remote) throw new RpcError('remote_unsupported', 'The Sentinel works in repositories on this computer, not in remote ones yet.');
    return w;
  }

  /**
   * Stops watching. Nothing new is picked up from now on; a session under way finishes its task, answers, and ends.
   * With `now` it ends at once. True while the item waits for that.
   */
  async unwatch(id: string, now = false): Promise<boolean> {
    const row = this.store.get(id);
    if (!row) return false;
    const first = !row.state.stopping;
    row.state = { ...row.state, stopping: row.state.stopping ?? { waits: null }, problem: null };
    this.store.save(row);
    this.publish();
    if (first) {
      const user = await this.who(row.item).catch(() => null);
      this.log(row, 'watch', `Stopped watching ${sentinelKindName(row.item.kind)} ${row.item.ref}${onBehalf(user, null)}`, { user });
    }
    // A session being started right now takes a while: the item says it is stopping meanwhile.
    const under = this.chains.has(id);
    const done = this.finish(id, now);
    if (now || !under) await done;
    const left = this.store.get(id);
    if (now && left?.state.problem) throw new RpcError('not_ended', left.state.problem);
    return !!left?.state.stopping;
  }

  /**
   * ADE merges no pull request the Sentinel is on, or that came out of one of its sessions, also not from its own
   * buttons: the user merges those on GitHub.
   */
  refuseMerge(url: string | null, sessionId: string | null = null): void {
    const same = (a: string) => a.replace(/\/+$/, '').toLowerCase();
    const watched = !!url && (this.store.list().some((r) => same(r.item.url) === same(url)) || this.sessionPulls().some((p) => same(p) === same(url)));
    if (watched || (sessionId && this.deps.repos.sessions.get(sessionId)?.startedBy === 'sentinel')) {
      throw new RpcError('merge_on_github', 'The Sentinel is on this pull request, so ADE does not merge it. Merge it on GitHub.');
    }
  }

  /** The pull requests ADE opened from a Sentinel session (PL-08 records), wherever the merge button is. */
  private sessionPulls(): string[] {
    const records = this.deps.repos.settings.get<Record<string, { url?: unknown } | null>>(PULL_REQUESTS_KEY, {});
    return Object.entries(records ?? {}).flatMap(([sessionId, r]) => (r && typeof r.url === 'string' && this.deps.repos.sessions.get(sessionId)?.startedBy === 'sentinel' ? [r.url] : []));
  }

  /** Put on again while it was stopping: the session goes on, and what happened in between is news. */
  private async resume(row: WatchRow): Promise<WatchRow> {
    row.state = { ...row.state, stopping: null };
    this.store.save(row);
    const user = await this.who(row.item).catch(() => null);
    this.log(row, 'watch', `Watching ${sentinelKindName(row.item.kind)} ${row.item.ref} again${onBehalf(user, null)}`, { user });
    await this.poll(row.id);
    return this.store.get(row.id) ?? row;
  }

  /**
   * Ends the session of an item that is stopping, once it has nothing left to do, and forgets the item. A session with
   * work that is nowhere else is not ended by itself: that would take the work away before the user saw it.
   */
  private finish(id: string, now = false): Promise<void> {
    return this.chain(id, async () => {
      await this.postOutbox(id);
      const row = this.store.get(id);
      if (!row?.state.stopping) return;
      const session = this.session(row);
      if (!now && row.state.outbox.length) return;
      if (session) {
        if (!now) {
          if (this.deps.sessions.hasActiveTurn(session.id) || this.deps.repos.queue.list(session.id).length || !['ready', 'interrupted'].includes(session.state)) return this.waits(id, null);
          if (session.state === 'interrupted') return this.waits(id, 'interrupted');
          if (await this.hasWork(row, session)) return this.waits(id, 'changes');
          // Put on again, or given another message, while that was looked up.
          if (!this.store.get(id)?.state.stopping || this.deps.sessions.hasActiveTurn(session.id)) return;
        }
        try {
          await this.deps.endSession(session.id);
        } catch (err) {
          this.failed(id, `Could not end the session for ${row.item.ref}`, (err as Error).message);
          return this.publish();
        }
        const user = await this.who(row.item).catch(() => null);
        const cli = AGENT_LABELS[session.agentId];
        this.log(row, 'session', `Ended the session for ${row.item.ref}${onBehalf(user, cli)}`, { sessionId: session.id, user, agent: cli });
      }
      this.store.remove(id);
      this.publish();
    });
  }

  private waits(id: string, waits: 'changes' | 'interrupted' | null): void {
    const row = this.store.get(id);
    if (!row?.state.stopping || row.state.stopping.waits === waits) return;
    row.state.stopping = { waits };
    this.store.save(row);
    if (waits) this.log(row, 'held', `The session for ${row.item.ref} ${waits === 'changes' ? 'has finished, and its changes wait for you' : 'was interrupted before it finished'}`, { sessionId: row.sessionId });
    this.publish();
  }

  /** Whether the session's worktree holds anything that is not on the pull request or where it started. */
  private async hasWork(row: WatchRow, session: Session): Promise<boolean> {
    const cwd = session.worktreePath;
    if (!cwd) return false;
    try {
      if ((await git(['status', '--porcelain'], { cwd })).trim()) return true;
      const head = (await git(['rev-parse', 'HEAD'], { cwd })).trim();
      for (const known of [row.state.pull?.headSha, session.baseCommit]) {
        if (known && (known === head || (await git(['merge-base', '--is-ancestor', head, known], { cwd }).then(() => true, () => false)))) return false;
      }
    } catch {
      // Not readable: say there is work rather than lose it.
    }
    return true;
  }

  private require(id: string): WatchRow {
    const row = this.store.get(id);
    if (!row) throw new RpcError('not_found', 'This item is not watched any more.');
    return row;
  }

  /** The user looked at what waited: it goes to the session, or away. */
  async held(id: string, action: 'handle' | 'dismiss'): Promise<void> {
    const row = this.require(id);
    const n = row.state.held.length;
    if (!n) return;
    if (action === 'handle') row.state.pending = [...row.state.pending, ...row.state.held];
    row.state.held = [];
    this.store.save(row);
    const user = await this.who(row.item).catch(() => null);
    this.log(row, 'held', `${action === 'handle' ? 'Let through' : 'Dismissed'} ${n} waiting ${n === 1 ? 'change' : 'changes'} on ${row.item.ref}${onBehalf(user, null)}`, { user });
    this.publish();
    if (action === 'dismiss') return;
    await this.deliver(id);
    const after = this.store.get(id)?.state;
    if (after?.pending.length && after.problem) throw new RpcError('not_started', after.problem);
  }

  /** Commits the session's work and pushes it to the pull request's branch. Never forced, and only from the button. */
  async push(id: string, message: string): Promise<{ committed: boolean; sha: string }> {
    const row = this.require(id);
    const pull = row.state.pull;
    const session = this.session(row);
    if (row.item.kind !== 'pull' || !pull || !row.item.repo) throw new RpcError('no_pull_request', 'Only a watched pull request can be pushed to.');
    if (!session?.worktreePath) throw new RpcError('no_session', 'No open session has changes for this pull request.');
    if (pull.fork) throw new RpcError('fork', 'This pull request comes from a fork, so ADE does not push to it. Push the session branch to the fork yourself.');
    if (this.deps.sessions.hasActiveTurn(session.id)) throw new RpcError('busy', 'Wait for the agent to finish first.');
    const cwd = session.worktreePath;
    const remote = await this.deps.pulls.remoteFor(cwd, row.item.repo);
    if (!remote) throw new RpcError('wrong_repository', `That repository has no remote for ${row.item.repo}.`);
    await git(['check-ref-format', `refs/heads/${pull.headRef}`], { cwd });
    const changed = !!(await git(['status', '--porcelain'], { cwd })).trim();
    if (changed) {
      const unsolved = (await git(['diff', '--name-only', '--diff-filter=U'], { cwd })).trim();
      if (unsolved) throw new RpcError('conflicts', `The session still has merge conflicts in ${oneLine(unsolved)}. Ask the agent to solve them first.`);
      await git(['add', '-A'], { cwd });
      await git(['commit', '-q', '-m', message], { cwd });
    }
    const sha = (await git(['rev-parse', 'HEAD'], { cwd })).trim();
    if (sha === pull.headSha) throw new RpcError('nothing_to_push', 'The session has nothing that is not on the pull request yet.');
    try {
      await git(['push', remote, `HEAD:refs/heads/${pull.headRef}`], { cwd, timeoutMs: PUSH_TIMEOUT_MS });
    } catch (err) {
      const why = (err as Error).message.trim().slice(0, 800);
      const behind = /non-fast-forward|fetch first/i.test(why);
      throw new RpcError('push_failed', behind ? 'Someone pushed to the pull request in the meantime. Ask the agent to merge its newest commit, then push again.' : `git push failed: ${why}`);
    }
    // Known at once, so a session that is ending sees that its work is on the pull request.
    const pushed = this.store.get(id);
    if (pushed?.state.pull) {
      pushed.state.pull = { ...pushed.state.pull, headSha: sha };
      this.store.save(pushed);
    }
    const user = await this.who(row.item).catch(() => null);
    const cli = AGENT_LABELS[session.agentId];
    this.deps.repos.audit.append({ workspaceId: session.workspaceId, sessionId: session.id, actor: 'user', action: 'sentinel.pushed', detail: { url: row.item.url, branch: pull.headRef, sha, committed: changed } });
    this.deps.sessions.record(session.id, { type: 'notice', level: 'info', text: `Pushed ${sha.slice(0, 8)} to ${pull.headRef} (${row.item.url}).` });
    this.log(row, 'push', `Pushed ${sha.slice(0, 8)} to ${pull.headRef} of ${row.item.ref}${onBehalf(user, cli)}: ${oneLine(message)}`, { sessionId: session.id, user, agent: cli });
    this.publish();
    if (pushed?.state.stopping) void this.finish(id);
    return { committed: changed, sha };
  }

  activity(query: SentinelActivityQuery): SentinelActivityPage {
    return this.store.activity(query.types ?? [], query.before ?? null, query.limit ?? 100);
  }

  // --- The picker ---------------------------------------------------------------------------------------------------

  private local(): Workspace[] {
    return this.deps.repos.workspaces.shown().filter((w) => !w.remote);
  }

  /** The user's repositories, the ones open in ADE first. */
  async repos(): Promise<SentinelRepo[]> {
    const [all, remotes] = await Promise.all([
      this.github.repos(),
      Promise.all(this.local().map((w) => git(['config', '--get-regexp', '^remote\\..*\\.url$'], { cwd: w.rootPath }).catch(() => ''))),
    ]);
    const open = new Set(remotes.flatMap((text) => text.split(/\r?\n/).map((l) => githubRepoOf(l.slice(l.indexOf(' ') + 1))?.toLowerCase())));
    return all.map((r) => ({ ...r, open: open.has(r.name.toLowerCase()) })).sort((a, b) => Number(b.open) - Number(a.open));
  }

  projects(): Promise<SentinelProject[]> {
    return this.github.projects();
  }

  items(from: SentinelListInput): Promise<SentinelItem[]> {
    if (from.from === 'shortcut') return this.shortcut.list();
    return from.from === 'repo' ? this.github.list(from.repo, from.kind) : this.github.projectItems(from.projectId);
  }

  lookup(url: string): Promise<SentinelItem> {
    return this.github.lookup(url);
  }

  async homes(repo: string | null): Promise<SentinelHomes> {
    const match = new Set(repo ? (await this.deps.pulls.homes(repo)).map((h) => h.workspace.id) : []);
    return {
      workspaces: this.local()
        .map((w) => ({ id: w.id, name: w.name, matches: match.has(w.id) }))
        .sort((a, b) => Number(b.matches) - Number(a.matches)),
    };
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    for (const off of this.off) off();
    await Promise.race([this.settled(), new Promise((r) => setTimeout(r, 2000))]);
  }
}
