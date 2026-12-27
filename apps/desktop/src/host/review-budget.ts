import {
  HeldSessions,
  ReadingRate,
  readReviewBudget,
  REVIEW_BUDGET_SETTING,
  REVIEW_HELD_SETTING,
  REVIEW_RATE_SETTING,
  RpcError,
  type ReviewBudgetView,
  type ReviewWaiting,
  type Session,
} from '@ade/contracts';
import { changedBlobs, changedFiles, git } from '@ade/git';
import {
  budgetState,
  DEFAULT_READING_RATE,
  holdsNewSessions,
  learnRate,
  MAX_SAMPLE_SECONDS,
  measureSession,
  minutesFor,
  reviewNext,
  wholeMinutes,
  type ChangedFileLines,
  type SessionMeasure,
} from '@ade/session-core';
import type { EventBus } from './bus.ts';
import type { Repositories } from './repositories.ts';
import { classifyReview } from './review-progress.ts';

export interface ReviewBudgetDeps {
  repos: Repositories;
  bus: EventBus;
  /** PL-02: look at the queue again (a released session starts when a slot is free). */
  dequeue(): void;
  /** Appends a notice to a session's timeline. */
  notice(sessionId: string, text: string): void;
}

/** A session counts towards the waiting review once it is finished (Ready) and until it lands or is discarded. Bench attempts never land. */
export const isWaitingForReview = (s: Session): boolean => s.state === 'ready' && !s.benchRunId && !s.loopRunId && !!s.worktreePath && !!s.baseCommit;

const REFRESH_DELAY_MS = 750;

/**
 * PL-21: Review budget. Measures each finished session's unreviewed lines with Git (no model call, so the same for
 * every agent), reads them at the user's own rate as learnt here, and, in Hold mode over the budget, holds new
 * session starts as Queued until the review is under the budget again or the user presses Start anyway.
 */
export class ReviewBudgetService {
  private readonly measured = new Map<string, { key: string; measure: SessionMeasure }>();
  private readonly views = new Map<string, ReviewBudgetView>();
  private readonly dirty = new Set<string>();
  private readonly inFlight = new Map<string, Promise<ReviewBudgetView>>();
  private readonly reading = new Map<string, { baseline: number; seconds: number }>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly offs: (() => void)[] = [];
  private disposed = false;

  constructor(private readonly deps: ReviewBudgetDeps) {
    this.offs.push(
      deps.bus.on('session.changed', ({ workspaceId, session }) => {
        // A held session that started, or was discarded, is held no more.
        if (session.state !== 'queued' && this.heldIds().includes(session.id)) this.setHeld(this.heldIds().filter((id) => id !== session.id));
        this.touch(workspaceId);
      }),
      deps.bus.on('landings.changed', (e) => this.touch(e.workspaceId)),
      deps.bus.on('settings.changed', ({ key }) => {
        if (key !== REVIEW_BUDGET_SETTING) return;
        for (const w of deps.repos.workspaces.list()) this.touch(w.id);
      }),
    );
  }

  dispose(): void {
    this.disposed = true;
    for (const off of this.offs) off();
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  // ------------------------------------------------------------------ settings and stored state

  settings() {
    return readReviewBudget(this.deps.repos.settings.raw(REVIEW_BUDGET_SETTING));
  }

  rate(): ReadingRate {
    const parsed = ReadingRate.safeParse(this.deps.repos.settings.raw(REVIEW_RATE_SETTING));
    return parsed.success ? parsed.data : DEFAULT_READING_RATE;
  }

  private heldIds(): string[] {
    const parsed = HeldSessions.safeParse(this.deps.repos.settings.raw(REVIEW_HELD_SETTING));
    return parsed.success ? parsed.data : [];
  }

  private setHeld(ids: string[]): void {
    this.deps.repos.settings.set(REVIEW_HELD_SETTING, [...new Set(ids)]);
  }

  isHeld(sessionId: string): boolean {
    return this.heldIds().includes(sessionId);
  }

  // ------------------------------------------------------------------ the view

  /** Something that can change the waiting review happened: the view is worked out again, once things settle. */
  private touch(workspaceId: string): void {
    if (this.disposed) return;
    this.dirty.add(workspaceId);
    const old = this.timers.get(workspaceId);
    if (old) clearTimeout(old);
    this.timers.set(
      workspaceId,
      setTimeout(() => {
        this.timers.delete(workspaceId);
        if (this.disposed) return;
        // With sessions held here the host decides by itself whether they go; otherwise the page asks when it shows.
        const held = this.heldIds().some((id) => this.deps.repos.sessions.get(id)?.workspaceId === workspaceId);
        if (held) void this.get(workspaceId).catch(() => undefined);
        this.deps.bus.emit('reviewBudget.changed', { workspaceId });
      }, REFRESH_DELAY_MS),
    );
  }

  /** The workspace's waiting review, worked out again when something changed since the last time. */
  async get(workspaceId: string): Promise<ReviewBudgetView> {
    if (!this.deps.repos.workspaces.get(workspaceId)) throw new RpcError('not_found', 'Unknown workspace');
    const cached = this.views.get(workspaceId);
    if (cached && !this.dirty.has(workspaceId)) return cached;
    const running = this.inFlight.get(workspaceId);
    if (running) return running;
    this.dirty.delete(workspaceId);
    const work = this.compute(workspaceId).finally(() => this.inFlight.delete(workspaceId));
    this.inFlight.set(workspaceId, work);
    return work;
  }

  private async compute(workspaceId: string): Promise<ReviewBudgetView> {
    const settings = this.settings();
    const rate = this.rate();
    const all = this.deps.repos.sessions.list(workspaceId);
    const waiting: ReviewWaiting[] = [];
    let unmeasured = 0;
    for (const s of all.filter(isWaitingForReview)) {
      const m = await this.measure(s.id).catch(() => null);
      if (!m) {
        unmeasured++;
        continue;
      }
      waiting.push({
        sessionId: s.id,
        lines: m.waiting.lines,
        skimLines: m.waiting.skimLines,
        files: m.waiting.files,
        minutes: Math.round(minutesFor(m.waiting, rate) * 100) / 100,
        finishedAt: this.finishedAt(s.id),
      });
    }
    const minutesWaiting = wholeMinutes(waiting.reduce((n, w) => n + w.minutes, 0));
    const state = budgetState(settings, minutesWaiting);
    const ids = new Set(all.map((s) => s.id));
    let held = this.heldIds().filter((id) => ids.has(id));
    if (held.length && !holdsNewSessions(settings, state)) {
      // Under the budget again (or no longer in Hold mode): held sessions start as slots allow.
      this.setHeld(this.heldIds().filter((id) => !held.includes(id)));
      const why = settings.mode === 'hold' ? 'The review waiting is within the budget again' : 'The review budget no longer holds new sessions';
      for (const id of held) this.deps.notice(id, `${why}, so this session starts when a slot is free.`);
      held = [];
      this.deps.dequeue();
    }
    const view: ReviewBudgetView = {
      workspaceId,
      settings,
      state,
      minutesWaiting,
      sessions: waiting.sort((a, b) => b.minutes - a.minutes || a.sessionId.localeCompare(b.sessionId)),
      next: reviewNext(waiting),
      rate: { ...rate, learnt: rate.samples > 0 },
      held,
      unmeasured,
    };
    this.views.set(workspaceId, view);
    return view;
  }

  /** When the session last became Ready. */
  private finishedAt(sessionId: string): string | null {
    const changes = this.deps.repos.events.listOfTypes(sessionId, ['session.state_changed']);
    for (let i = changes.length - 1; i >= 0; i--) {
      const e = changes[i]!;
      if (e.type === 'session.state_changed' && e.to === 'ready') return e.ts;
    }
    return null;
  }

  /**
   * One session's waiting review and reviewed lines, from Git: base to its last checkpoint, so an edit made and
   * redone over many turns counts once. A finished session's last checkpoint is what it finished with; no snapshot
   * is taken (it takes seconds in a large worktree), so an edit the user made afterwards counts from the next turn.
   * Cached per base, checkpoint and review marks.
   */
  async measure(sessionId: string): Promise<SessionMeasure> {
    const s = this.deps.repos.sessions.get(sessionId);
    if (!s?.worktreePath || !s.baseCommit) throw new RpcError('no_worktree', 'This session has no worktree.');
    const worktree = s.worktreePath;
    const from = s.baseCommit;
    const to = this.deps.repos.turns
      .list(sessionId)
      .map((t) => t.endCheckpoint)
      .filter((c): c is string => !!c)
      .pop();
    if (!to) return { waiting: { lines: 0, skimLines: 0, files: 0 }, reviewedWeighted: 0 };
    const marks = this.deps.repos.reviewMarks.list(sessionId);
    const key = `${from} ${to} ${marks.map((m) => `${m.path}\0${m.fingerprint}`).sort().join('\0')}`;
    const hit = this.measured.get(sessionId);
    if (hit?.key === key) return hit.measure;
    const [files, quiet, blobs] = await Promise.all([changedFiles(worktree, from, to), numstatIgnoringSpace(worktree, from, to), changedBlobs(worktree, from, to)]);
    const progress = classifyReview(blobs, marks);
    const reviewed = new Set(progress.files.filter((f) => f.state === 'reviewed').map((f) => f.path));
    const lines: ChangedFileLines[] = files.map((f) => {
      const q = quiet.get(f.path);
      return { path: f.path, status: f.status, additions: f.additions, deletions: f.deletions, additionsIgnoringSpace: q?.add ?? 0, deletionsIgnoringSpace: q?.del ?? 0 };
    });
    const measure = measureSession(lines, reviewed);
    this.measured.set(sessionId, { key, measure });
    return measure;
  }

  // ------------------------------------------------------------------ hold

  /**
   * Called by the session service for a new session the user starts. In Hold mode over the budget it holds the id
   * and returns the reason, said in words; otherwise null. Off and Warn never measure here.
   */
  async holdNew(workspaceId: string, sessionId: string): Promise<string | null> {
    const settings = this.settings();
    if (settings.mode !== 'hold') return null;
    this.dirty.add(workspaceId);
    const view = await this.get(workspaceId).catch(() => null);
    if (!view || !holdsNewSessions(view.settings, view.state)) return null;
    this.setHeld([...this.heldIds(), sessionId]);
    return `Held by the review budget: ${view.minutesWaiting} of ${view.settings.minutes} min of review waiting`;
  }

  /** Start anyway: the user's choice, recorded in the audit log. The session still waits for a free slot (PL-02). */
  startAnyway(sessionId: string): { ok: true } {
    const session = this.deps.repos.sessions.get(sessionId);
    if (!session) throw new RpcError('not_found', 'Unknown session');
    if (!this.isHeld(sessionId) || session.state !== 'queued') throw new RpcError('not_held', 'This session is not held by the review budget.');
    const view = this.views.get(session.workspaceId);
    this.setHeld(this.heldIds().filter((id) => id !== sessionId));
    this.deps.repos.audit.append({
      workspaceId: session.workspaceId,
      sessionId,
      actor: 'user',
      action: 'reviewBudget.startAnyway',
      detail: { minutesWaiting: view?.minutesWaiting ?? null, budgetMinutes: this.settings().minutes },
    });
    this.deps.notice(sessionId, 'Started anyway over the review budget. It starts when a slot is free.');
    this.deps.dequeue();
    this.touch(session.workspaceId);
    return { ok: true };
  }

  // ------------------------------------------------------------------ learning the rate

  /**
   * Seconds the user spent on the Review screen of this session since the last report; `start` begins a stretch. Once a
   * stretch has a minute or more of reading and 20 or more weighted lines newly marked reviewed, it teaches the rate.
   */
  async readingReport(sessionId: string, seconds: number, start = false): Promise<{ ok: true }> {
    const session = this.deps.repos.sessions.get(sessionId);
    if (!session) throw new RpcError('not_found', 'Unknown session');
    const m = await this.measure(sessionId).catch(() => null);
    if (!m) return { ok: true };
    const now = m.reviewedWeighted;
    const stretch = this.reading.get(sessionId);
    if (!stretch || start) {
      this.reading.set(sessionId, { baseline: now, seconds: 0 });
    } else {
      stretch.seconds += seconds;
      const gained = now - stretch.baseline;
      if (gained < 0) {
        stretch.baseline = now; // marks taken back: start again from here
      } else {
        const before = this.rate();
        const after = learnRate(before, stretch.seconds, gained);
        if (after !== before) {
          this.deps.repos.settings.set(REVIEW_RATE_SETTING, after);
          this.reading.set(sessionId, { baseline: now, seconds: 0 });
          for (const w of this.deps.repos.workspaces.list()) this.dirty.add(w.id);
        } else if (stretch.seconds > MAX_SAMPLE_SECONDS) {
          // A screen left open: this stretch says nothing about reading.
          this.reading.set(sessionId, { baseline: now, seconds: 0 });
        }
      }
    }
    this.touch(session.workspaceId);
    return { ok: true };
  }
}

/** Added and deleted lines per path once whitespace and blank lines are ignored. Renames are listed under the new path. */
async function numstatIgnoringSpace(cwd: string, from: string, to: string): Promise<Map<string, { add: number; del: number }>> {
  const out = new Map<string, { add: number; del: number }>();
  const entries = (await git(['diff', '--numstat', '-M', '-z', '-w', '--ignore-blank-lines', from, to], { cwd })).split('\0');
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry) continue;
    const [add = '0', del = '0', ...rest] = entry.split('\t');
    const path = rest.join('\t');
    const target = path === '' ? (entries[(i += 2)] ?? '') : path;
    out.set(target, { add: add === '-' ? 0 : Number(add), del: del === '-' ? 0 : Number(del) });
  }
  return out;
}
