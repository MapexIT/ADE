import { randomUUID } from 'node:crypto';
import {
  CROSSTALK_LIMITS,
  CROSSTALK_SETTING,
  RpcError,
  type CrosstalkClaim,
  type CrosstalkFile,
  type DistributiveOmit,
  type MessageOrigin,
  type NeedsYouItem,
  type NewSessionEvent,
  type NoteFrom,
  type PendingNote,
  type PromptBlock,
  type Session,
} from '@ade/contracts';
import type { changedFiles, git, snapshot } from '@ade/git';
import { fenceFrom, foldLandings, isTerminal, resolveIdentities } from '@ade/session-core';
import type { EventBus } from './bus.ts';
import { claimFrom, CrosstalkMcp, deliveredMessage, metaLine, noteText, type CrosstalkPort, type CrosstalkSnapshot, type LandedFact, type PeerFacts } from './crosstalk-mcp.ts';
import { FENCE_EVENTS } from './fences.ts';
import type { Repositories } from './repositories.ts';

type EventInput = DistributiveOmit<NewSessionEvent, 'sessionId'>;

/** Audit rows read for landings since a base; far more than one session's lifetime of landings. */
const AUDIT_WINDOW = 5000;
/** Checkout commits read for `landed_since_my_base`. */
const LOG_LIMIT = 50;

export const crosstalkSettingKey = (workspaceId: string) => `${CROSSTALK_SETTING}.${workspaceId}`;

export interface CrosstalkDeps {
  repos: Repositories;
  bus: EventBus;
  /** `SessionService.record`. */
  record(sessionId: string, event: EventInput): unknown;
  /** `SessionService.prompt`: sends now when idle, else queues. */
  prompt(sessionId: string, content: PromptBlock[], origin: MessageOrigin, noteFrom?: NoteFrom): Promise<{ queued: boolean }>;
  refreshInbox(): void;
  git: { changedFiles: typeof changedFiles; snapshot: typeof snapshot; git: typeof git };
  /** True on Windows: paths compare without case there. */
  caseInsensitive: boolean;
}

/**
 * CO-16 Crosstalk. Builds the metadata snapshot the crosstalk tools answer from (from the session list, the fence
 * events, the agent's plan, Git and the landings ledger), records claims and notes, and turns notes into Needs-you
 * items that only the user can deliver or drop. Nothing here sends anything to an agent on its own: `deliver` is
 * the only path from one session's agent to another, and it runs only from the user's press.
 */
export class CrosstalkService implements CrosstalkPort {
  readonly mcp: CrosstalkMcp;
  private readonly notes = new Map<string, PendingNote>();
  private readonly changeCache = new Map<string, CrosstalkFile[]>();
  private readonly off: () => void;

  constructor(private readonly deps: CrosstalkDeps) {
    this.mcp = new CrosstalkMcp(this);
    // An ended session's token is forgotten; its notes for others stay for the user to decide.
    this.off = deps.bus.on('session.changed', ({ session }) => {
      if (!isTerminal(session.state)) return;
      this.mcp.revoke(session.id);
      if ([...this.notes.values()].some((n) => n.toSessionId === session.id)) deps.refreshInbox();
    });
  }

  /** Whether new sessions of the workspace receive the server (off unless switched on in the MCP dialog). */
  enabled(workspaceId: string): boolean {
    return this.deps.repos.settings.get<boolean>(crosstalkSettingKey(workspaceId), false) === true;
  }

  /** Reads the notes still waiting from the stored events (after a restart). */
  recover(): void {
    for (const ws of this.deps.repos.workspaces.list()) {
      for (const s of this.deps.repos.sessions.list(ws.id)) {
        const events = this.deps.repos.events.listOfTypes(s.id, ['crosstalk.note', 'crosstalk.note_resolved']);
        const resolved = new Set(events.flatMap((e) => (e.type === 'crosstalk.note_resolved' ? [e.noteId] : [])));
        for (const e of events) {
          if (e.type !== 'crosstalk.note' || resolved.has(e.noteId)) continue;
          this.notes.set(e.noteId, { noteId: e.noteId, fromSessionId: s.id, fromName: this.name(s), toSessionId: e.toSessionId, toName: e.toName, text: e.text });
        }
      }
    }
  }

  dispose(): Promise<void> {
    this.off();
    return this.mcp.dispose();
  }

  // ------------------------------------------------------------------------------------------- port

  allowed(sessionId: string): boolean {
    const s = this.deps.repos.sessions.get(sessionId);
    return !!s && !isTerminal(s.state);
  }

  async snapshot(sessionId: string): Promise<CrosstalkSnapshot> {
    const self = this.deps.repos.sessions.require(sessionId);
    const all = this.deps.repos.sessions.list(self.workspaceId);
    const ids = resolveIdentities(all);
    const live = all.filter((o) => o.id !== self.id && !isTerminal(o.state) && !o.benchRunId && !o.loopRunId);
    const peers: PeerFacts[] = [];
    for (const o of live) {
      const id = ids.get(o.id)!;
      peers.push({
        sessionId: o.id,
        name: id.name,
        mark: { shape: id.shape, fill: id.fill },
        agent: o.agentId,
        state: o.state,
        fence: fenceFrom(this.deps.repos.events.listOfTypes(o.id, [...FENCE_EVENTS])).globs,
        planEntry: this.planEntry(o.id),
        files: await this.checkpointFiles(o),
        claims: this.claims(o.id),
      });
    }
    return {
      self: { sessionId: self.id, name: ids.get(self.id)?.name ?? self.title, files: (await this.ownFiles(self)).map((f) => f.path) },
      peers,
      landed: await this.landedSince(self),
      caseInsensitive: this.deps.caseInsensitive,
    };
  }

  claim(sessionId: string, claim: { paths: string[]; reason: string }): void {
    const s = this.deps.repos.sessions.require(sessionId);
    this.deps.record(sessionId, { type: 'crosstalk.claim', paths: claim.paths, reason: claim.reason });
    this.deps.repos.audit.append({ workspaceId: s.workspaceId, sessionId, actor: 'agent', action: 'crosstalk.claim', detail: { paths: claim.paths, reason: claim.reason } });
  }

  leaveNote(sessionId: string, to: PeerFacts, text: string): void {
    const s = this.deps.repos.sessions.require(sessionId);
    const noteId = randomUUID();
    this.deps.record(sessionId, { type: 'crosstalk.note', noteId, toSessionId: to.sessionId, toName: to.name, text });
    const fromName = this.name(s);
    this.notes.set(noteId, { noteId, fromSessionId: sessionId, fromName, toSessionId: to.sessionId, toName: to.name, text });
    this.deps.repos.audit.append({ workspaceId: s.workspaceId, sessionId, actor: 'agent', action: 'crosstalk.note', detail: { noteId, to: to.sessionId, chars: text.length } });
    this.deps.refreshInbox();
    this.deps.bus.emit('notify', { sessionId, kind: 'crosstalk-note', title: `Note from ${fromName} for ${to.name}`, body: 'It waits in Needs you. Nothing is delivered until you say so.', target: 'inbox' });
  }

  // ------------------------------------------------------------------------------------------- user actions

  /** Needs-you items: one per waiting note whose target is still live. */
  inbox(): NeedsYouItem[] {
    const out: NeedsYouItem[] = [];
    for (const n of this.notes.values()) {
      const target = this.deps.repos.sessions.get(n.toSessionId);
      if (!target || isTerminal(target.state)) continue;
      const fromName = this.currentName(n.fromSessionId) ?? n.fromName;
      const toName = this.currentName(n.toSessionId) ?? n.toName;
      out.push({ id: `note:${n.noteId}`, sessionId: n.toSessionId, sessionTitle: toName, kind: 'note', title: `Note from ${fromName} for ${toName}`, createdAt: new Date().toISOString(), note: { ...n, fromName, toName } });
    }
    return out;
  }

  /** Deliver (perhaps edited): queues the note in the target as a message the user delivered. */
  async deliver(noteId: string, edited?: string): Promise<{ ok: true; queued: boolean }> {
    const n = this.require(noteId);
    const from = this.deps.repos.sessions.get(n.fromSessionId);
    const target = this.deps.repos.sessions.get(n.toSessionId);
    if (!target || isTerminal(target.state)) throw new RpcError('session_ended', `${n.toName} has ended, so the note cannot be delivered.`);
    const text = edited !== undefined ? noteText(edited) : n.text;
    if (!text) throw new RpcError('invalid', 'The note is empty.');
    const fromName = (from && this.name(from)) ?? n.fromName;
    const wasEdited = text !== n.text;
    this.notes.delete(noteId);
    this.deps.record(n.fromSessionId, { type: 'crosstalk.note_resolved', noteId, outcome: 'delivered', text, edited: wasEdited });
    this.deps.repos.audit.append({ workspaceId: target.workspaceId, sessionId: target.id, actor: 'user', action: 'crosstalk.delivered', detail: { noteId, from: n.fromSessionId, to: target.id, edited: wasEdited, chars: text.length } });
    this.deps.refreshInbox();
    const res = await this.deps.prompt(target.id, [{ type: 'text', text: deliveredMessage(fromName, text) }], 'crosstalk', { sessionId: n.fromSessionId, name: fromName });
    return { ok: true, queued: res.queued };
  }

  drop(noteId: string): void {
    const n = this.require(noteId);
    this.notes.delete(noteId);
    this.deps.record(n.fromSessionId, { type: 'crosstalk.note_resolved', noteId, outcome: 'dropped', text: null, edited: false });
    const from = this.deps.repos.sessions.get(n.fromSessionId);
    if (from) this.deps.repos.audit.append({ workspaceId: from.workspaceId, sessionId: from.id, actor: 'user', action: 'crosstalk.dropped', detail: { noteId, to: n.toSessionId } });
    this.deps.refreshInbox();
  }

  // ------------------------------------------------------------------------------------------- facts

  private require(noteId: string): PendingNote {
    const n = this.notes.get(noteId);
    if (!n) throw new RpcError('not_found', 'That note was already delivered or dropped.');
    return n;
  }

  private name(s: Session): string {
    return resolveIdentities(this.deps.repos.sessions.list(s.workspaceId)).get(s.id)?.name ?? s.title;
  }

  private currentName(sessionId: string): string | null {
    const s = this.deps.repos.sessions.get(sessionId);
    return s ? this.name(s) : null;
  }

  /** The plan entry in progress from the agent's latest plan (ACP `plan`), as one short line. */
  private planEntry(sessionId: string): string | null {
    const last = this.deps.repos.events.listOfTypes(sessionId, ['plan.updated']).at(-1);
    const entry = last?.type === 'plan.updated' ? last.entries.find((e) => e.status === 'in_progress') : undefined;
    return entry ? metaLine(entry.content, CROSSTALK_LIMITS.planEntry) : null;
  }

  private claims(sessionId: string): CrosstalkClaim[] {
    return this.deps.repos.events
      .listOfTypes(sessionId, ['crosstalk.claim'])
      .flatMap((e) => (e.type === 'crosstalk.claim' ? [{ ...claimFrom(e.paths, e.reason), at: e.ts }] : []))
      .slice(-CROSSTALK_LIMITS.claims);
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

  private async changes(cwd: string, from: string, to: string): Promise<CrosstalkFile[]> {
    const key = `${cwd}\0${from}\0${to}`;
    const hit = this.changeCache.get(key);
    if (hit) return hit;
    const files = (await this.deps.git.changedFiles(cwd, from, to).catch(() => [])).map((c) => ({ path: c.path, added: c.additions, removed: c.deletions }));
    if (this.changeCache.size > 200) this.changeCache.clear();
    this.changeCache.set(key, files);
    return files;
  }

  /** A peer's changes against its base as of its newest checkpoint (no snapshot of a worktree that is not ours). */
  private async checkpointFiles(s: Session): Promise<CrosstalkFile[]> {
    const cp = this.newestCheckpoint(s.id);
    if (!s.worktreePath || !s.baseCommit || !cp) return [];
    return this.changes(s.worktreePath, s.baseCommit, cp);
  }

  /** The asking session's changes as its worktree is now (a snapshot object, no ref), so this turn's edits count. */
  private async ownFiles(s: Session): Promise<CrosstalkFile[]> {
    if (!s.worktreePath || !s.baseCommit) return [];
    const now = await this.deps.git.snapshot(s.worktreePath, null, 'ADE crosstalk', s.inPlace).catch(() => null);
    return now ? this.changes(s.worktreePath, s.baseCommit, now) : this.checkpointFiles(s);
  }

  /** Landings of other sessions after this one started, and commits in the checkout since its base. */
  private async landedSince(self: Session): Promise<LandedFact[]> {
    const since = self.createdAt;
    const landings = foldLandings(this.deps.repos.audit.byActionPrefix(self.workspaceId, ['session.land.', 'landing.'], AUDIT_WINDOW))
      .filter((r) => r.sessionId !== self.id && r.ts > since && r.files.length)
      .map<LandedFact>((r) => ({ kind: 'landing', id: r.id, title: metaLine(r.title ?? 'a session', 120), at: r.ts, files: r.files }));
    const ws = this.deps.repos.workspaces.get(self.workspaceId);
    if (!ws || !self.baseCommit) return landings;
    const log = await this.deps.git
      .git(['-c', 'core.quotePath=false', 'log', `-n${LOG_LIMIT}`, '--name-only', '--format=%x1e%H%x1f%cI%x1f%s', `${self.baseCommit}..HEAD`, '--'], { cwd: ws.rootPath })
      .catch(() => '');
    return [...landings, ...parseLog(log)];
  }
}

/** `git log --name-only --format=%x1e%H%x1f%cI%x1f%s` as commits with their files. Pure. */
export function parseLog(out: string): LandedFact[] {
  return out
    .split('\x1e')
    .filter((r) => r.trim())
    .flatMap((record) => {
      const [head = '', ...lines] = record.split(/\r?\n/);
      const [hash = '', at = '', subject = ''] = head.split('\x1f');
      if (!hash) return [];
      return [{ kind: 'commit' as const, id: hash.slice(0, 12), title: metaLine(subject, 120), at, files: lines.map((l) => l.trim()).filter(Boolean) }];
    });
}
