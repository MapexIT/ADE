import { randomUUID } from 'node:crypto';
import {
  REMOTE_UNSUPPORTED,
  RpcError,
  TRIAL_CHECKOUT_BUSY,
  TRIAL_LIMITS,
  TRIAL_SETTING,
  TRIAL_STOP_FIRST,
  trialRefPrefix,
  type Session,
  type SessionEvent,
  type TrialFile,
  type TrialOffer,
  type TrialOutcome,
  type TrialPreflight,
  type TrialSeenEdit,
  type TrialState,
  type TrialStopChoice,
  type TrialStopResult,
  type TrialView,
} from '@ade/contracts';
import { LINKED_REFUSED } from '@ade/contracts'; // ST-12
import { hasLinks } from './linked-repos.ts'; // ST-12
import { deleteRefs, git, ignoredAt, keepEditsIn, operationInProgress, snapshot, trialChanges, trialChangesWithHash, trialPreflight, trialRestore, trialWrite, TrialWriteError, type TrialPlan } from '@ade/git';
import { isTerminal } from '@ade/session-core';
import type { EventBus } from './bus.ts';
import { onCurrentBase } from './moved-base.ts';
import type { Repositories } from './repositories.ts';
import { sessionName } from './session-names.ts';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export interface TrialDeps {
  repos: Repositories;
  bus: EventBus;
  /** Appends a session event (stored and published like every other). */
  record: (sessionId: string, event: DistributiveOmit<SessionEvent, 'sessionId' | 'seq' | 'ts'>) => void;
  hasActiveTurn: (sessionId: string) => boolean;
}

/** The active trial of a workspace, kept in the `trial.active.<workspaceId>` setting while the checkout shows it. */
interface TrialRecord {
  id: string;
  workspaceId: string;
  sessionId: string;
  turnNumber: number | null;
  /** The commit whose files the checkout shows (a turn's end checkpoint, or a snapshot of the worktree). */
  checkpoint: string;
  /** Raw snapshot of the checkout before the trial: what Stop puts back. */
  snapshot: string;
  /** Raw and normalised snapshots right after the trial wrote its files; null while writing (or after a crash then). */
  after: string | null;
  afterNorm: string | null;
  files: TrialFile[];
  startedAt: string;
  updatedAt: string;
}

const ref = (workspaceId: string, name: 'snapshot' | 'shown' | 'after' | 'after-norm') => `${trialRefPrefix(workspaceId)}${name}`;
const settingKey = (workspaceId: string) => `${TRIAL_SETTING}.${workspaceId}`;
const listOf = (paths: readonly string[], max = 5) => (paths.length > max ? `${paths.slice(0, max).join(', ')} and ${paths.length - max} more` : paths.join(', '));

/**
 * RV-26 Try in checkout. Writes a session's changes into the user's checkout as working-tree changes only, after a
 * raw snapshot of the checkout on a hidden ref; Stop puts the snapshot back exactly. Every write is a user's press:
 * no agent event calls into this service. Edits made in the checkout during a trial are found on Stop by comparing
 * with a snapshot taken right after the trial wrote, and are never dropped without the user's choice. A trial is
 * not a landing: nothing is committed, and the session goes on as it was.
 */
export class TrialService {
  /** Workspaces whose trial was found at start-up ("A trial was left in your checkout"). */
  private readonly leftOver = new Set<string>();
  private readonly queue = new Map<string, Promise<unknown>>();

  constructor(private readonly deps: TrialDeps) {}

  /** At start-up: a trial still in a workspace's setting was left by an earlier run (a crash or a forced quit). */
  recover(): void {
    for (const w of this.deps.repos.workspaces.list()) if (this.record(w.id)) this.leftOver.add(w.id);
  }

  private record(workspaceId: string): TrialRecord | null {
    return this.deps.repos.settings.get<TrialRecord | null>(settingKey(workspaceId), null);
  }

  private save(rec: TrialRecord | null, workspaceId: string) {
    this.deps.repos.settings.set(settingKey(workspaceId), rec);
  }

  /** One trial action at a time per workspace. */
  private serial<T>(workspaceId: string, run: () => Promise<T>): Promise<T> {
    const prev = this.queue.get(workspaceId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(run);
    this.queue.set(workspaceId, next.catch(() => undefined));
    return next;
  }

  private root(workspaceId: string): string {
    const ws = this.deps.repos.workspaces.get(workspaceId);
    if (!ws) throw new RpcError('not_found', 'Unknown workspace');
    return ws.rootPath;
  }

  // ---------------------------------------------------------------------------------------------- guards

  /** The active trial's session in a workspace, or null. */
  activeSession(workspaceId: string): string | null {
    return this.record(workspaceId)?.sessionId ?? null;
  }

  /** Land, Discard and Undo turn of the tried session ask the user to stop the trial first. */
  guardSession(sessionId: string): void {
    const s = this.deps.repos.sessions.get(sessionId);
    if (s && this.record(s.workspaceId)?.sessionId === sessionId) throw new RpcError('trial_active', TRIAL_STOP_FIRST);
  }

  /** Nothing else writes into a checkout that shows a trial (an apply landing, Take back, Land again). */
  guardCheckout(workspaceId: string): void {
    if (this.record(workspaceId)) throw new RpcError('trial_active', TRIAL_CHECKOUT_BUSY);
  }

  /** CN-08: a session in the checkout cannot start while a trial shows there. */
  inPlaceBlock(workspaceId: string): string | null {
    return this.record(workspaceId) ? 'Your checkout is showing a trial. Stop trying before a session works in your checkout.' : null;
  }

  // ---------------------------------------------------------------------------------------------- view

  view(workspaceId: string): TrialView {
    const rec = this.record(workspaceId);
    if (!rec) return { trial: null };
    const s = this.deps.repos.sessions.get(rec.sessionId);
    const newest = s ? this.newestTurn(s.id) : null;
    const trial: TrialState = {
      id: rec.id,
      workspaceId,
      sessionId: rec.sessionId,
      sessionName: s ? sessionName(this.deps.repos, s) : 'a session that is gone',
      turnNumber: rec.turnNumber,
      files: rec.files.slice(0, TRIAL_LIMITS.files),
      startedAt: rec.startedAt,
      updatedAt: rec.updatedAt,
      newerTurn: newest && rec.after && (rec.turnNumber === null || newest.number > rec.turnNumber) ? newest.number : null,
      leftOver: this.leftOver.has(workspaceId),
      sessionTakesEdits: !!s && !!s.worktreePath && !isTerminal(s.state) && !this.deps.hasActiveTurn(s.id),
    };
    return { trial };
  }

  /** The newest ended turn with an end checkpoint (1-based number). */
  private newestTurn(sessionId: string): { index: number; number: number; checkpoint: string } | null {
    const turns = this.deps.repos.turns.list(sessionId).filter((t) => t.endedAt && t.endCheckpoint);
    const last = turns.sort((a, b) => a.index - b.index).at(-1);
    return last ? { index: last.index, number: last.index + 1, checkpoint: last.endCheckpoint! } : null;
  }

  // ---------------------------------------------------------------------------------------------- offer and preflight

  /** Why Try in checkout is not offered for a session (and turn), in words; null when it is. */
  async offer(sessionId: string, turnIndex: number | null): Promise<TrialOffer> {
    return { reason: await this.unavailable(sessionId, turnIndex) };
  }

  private async unavailable(sessionId: string, turnIndex: number | null): Promise<string | null> {
    const s = this.deps.repos.sessions.get(sessionId);
    if (!s || !s.worktreePath || !s.baseCommit || isTerminal(s.state)) return 'This session has ended.';
    const ws = this.deps.repos.workspaces.get(s.workspaceId);
    if (!ws) return 'Unknown workspace.';
    if (ws.remote) return `${REMOTE_UNSUPPORTED}.`;
    if (s.inPlace) return 'This session already works in your checkout.';
    if (hasLinks(this.deps.repos, s.id)) return LINKED_REFUSED; // ST-12
    if (s.loopRunId) return 'This session belongs to a loop that has not ended.'; // PL-22
    if (s.benchRunId) return 'A bench attempt works in a copy of its own and cannot be tried in your checkout.';
    if (turnIndex === null) {
      if (s.state !== 'ready' || this.deps.hasActiveTurn(s.id)) return 'Offered when the session is ready, or for a turn that has ended.';
    } else {
      const t = this.deps.repos.turns.byIndex(s.id, turnIndex);
      if (!t?.endedAt || !t.endCheckpoint) return 'Offered for turns that have ended.';
    }
    const inPlace = this.deps.repos.sessions.list(s.workspaceId).find((o) => o.inPlace && !isTerminal(o.state));
    if (inPlace) return `"${sessionName(this.deps.repos, inPlace)}" works in your checkout. Land or discard it first.`;
    const rec = this.record(s.workspaceId);
    if (rec) {
      if (rec.sessionId === s.id) return 'Your checkout already shows this session. Use Update or Stop trying in the banner.';
      const other = this.deps.repos.sessions.get(rec.sessionId);
      return `Your checkout is showing ${other ? sessionName(this.deps.repos, other) : 'another trial'}. Stop that trial first.`;
    }
    return operationInProgress(ws.rootPath).catch(() => null);
  }

  /** The commits a trial of the session (at a turn or now) writes between, and the turn number it shows. */
  private async target(s: Session, turnIndex: number | null): Promise<{ from: string; to: string; turnNumber: number | null }> {
    if (turnIndex !== null) {
      const t = this.deps.repos.turns.byIndex(s.id, turnIndex);
      if (!t?.endCheckpoint) throw new RpcError('no_checkpoint', 'That turn has no checkpoint.');
      return { from: s.baseCommit!, to: await onCurrentBase(this.deps.repos, s as Session & { worktreePath: string; baseCommit: string }, t.endCheckpoint, t.endedAt), turnNumber: turnIndex + 1 };
    }
    const to = await snapshot(s.worktreePath!, null, 'ADE trial');
    return { from: s.baseCommit!, to, turnNumber: this.newestTurn(s.id)?.number ?? null };
  }

  async preflight(sessionId: string, turnIndex: number | null): Promise<TrialPreflight> {
    const s = this.deps.repos.sessions.require(sessionId);
    const blocked = await this.unavailable(sessionId, turnIndex);
    const name = sessionName(this.deps.repos, s);
    if (blocked) return { sessionName: name, turnNumber: turnIndex === null ? null : turnIndex + 1, files: [], moreFiles: 0, conflicts: [], moreConflicts: 0, blocked };
    const { from, to, turnNumber } = await this.target(s, turnIndex);
    const plan = await trialPreflight(this.root(s.workspaceId), from, to);
    const max = TRIAL_LIMITS.listed;
    return {
      sessionName: name,
      turnNumber,
      files: plan.files.slice(0, max),
      moreFiles: Math.max(0, plan.files.length - max),
      conflicts: plan.conflicts.slice(0, max),
      moreConflicts: Math.max(0, plan.conflicts.length - max),
      blocked: plan.files.length ? (plan.files.length > TRIAL_LIMITS.files ? `More than ${TRIAL_LIMITS.files} files changed; land them instead.` : null) : 'The session has no changes to try.',
    };
  }

  // ---------------------------------------------------------------------------------------------- start, update, stop

  start(sessionId: string, turnIndex: number | null): Promise<TrialView> {
    const s = this.deps.repos.sessions.require(sessionId);
    return this.serial(s.workspaceId, async () => {
      const reason = await this.unavailable(sessionId, turnIndex);
      if (reason) throw new RpcError('trial_unavailable', reason);
      const root = this.root(s.workspaceId);
      const { from, to, turnNumber } = await this.target(s, turnIndex);
      const plan = await this.checkedPlan(root, from, to);
      const snap = await snapshot(root, ref(s.workspaceId, 'snapshot'), 'ADE snapshot before a trial', true);
      await git(['update-ref', ref(s.workspaceId, 'shown'), to], { cwd: root });
      const now = new Date().toISOString();
      const rec: TrialRecord = { id: randomUUID(), workspaceId: s.workspaceId, sessionId, turnNumber, checkpoint: to, snapshot: snap, after: null, afterNorm: null, files: plan.files, startedAt: now, updatedAt: now };
      // Saved before the first write, so a crash while writing leaves a trial the next start offers to stop.
      this.save(rec, s.workspaceId);
      try {
        await this.write(root, rec, from, to, plan);
      } catch (err) {
        await this.forget(rec);
        throw err;
      }
      this.save(rec, s.workspaceId);
      const files = rec.files.map((f) => f.path);
      this.deps.record(sessionId, { type: 'trial.started', trialId: rec.id, turnNumber, checkpointRef: ref(s.workspaceId, 'shown'), snapshotRef: ref(s.workspaceId, 'snapshot'), files });
      this.deps.repos.audit.append({ workspaceId: s.workspaceId, sessionId, actor: 'user', action: 'trial.started', detail: { trialId: rec.id, turnNumber, checkpoint: to, snapshot: snap, files } });
      this.changed(s.workspaceId);
      return this.view(s.workspaceId);
    });
  }

  /** A preflight that refuses conflicts and empty or oversized changes, naming the files. Nothing is written. */
  private async checkedPlan(root: string, from: string, to: string): Promise<TrialPlan> {
    const plan = await trialPreflight(root, from, to);
    if (plan.conflicts.length) {
      const paths = plan.conflicts.map((c) => c.path);
      throw new RpcError('trial_conflicts', `${paths.length === 1 ? '1 file conflicts' : `${paths.length} files conflict`} with your checkout's own changes: ${listOf(paths)}. Nothing was written.`);
    }
    if (!plan.files.length) throw new RpcError('nothing_to_try', 'The session has no changes to try.');
    if (plan.files.length > TRIAL_LIMITS.files) throw new RpcError('too_many', `More than ${TRIAL_LIMITS.files} files changed; land them instead.`);
    return plan;
  }

  /**
   * Writes the plan; on a failure (a file locked on Windows, a folder in the way) the checkout goes back to the
   * snapshot and the error names the file. On success the record gains the snapshots taken right after writing.
   */
  private async write(root: string, rec: TrialRecord, from: string, to: string, plan: TrialPlan): Promise<void> {
    try {
      await trialWrite(root, from, to, plan);
    } catch (err) {
      const failed = await this.restore(root, rec, new Set());
      const what = err instanceof TrialWriteError ? err.message : `Could not write the files: ${(err as Error).message}`;
      if (failed.length) {
        // The snapshot could not be put back in full: keep the trial, so Stop can try again.
        throw new RpcError('trial_restore_failed', `${what}. Putting your checkout back also failed for ${listOf(failed)}; the trial stays so you can press Stop trying again.`);
      }
      throw new RpcError('trial_write_failed', `${what}. Your checkout was put back as it was.`);
    }
    rec.after = await snapshot(root, ref(rec.workspaceId, 'after'), 'ADE checkout after a trial wrote', true);
    rec.afterNorm = await snapshot(root, ref(rec.workspaceId, 'after-norm'), 'ADE checkout after a trial wrote (normalised)');
  }

  /** Clears a trial whose checkout is back to the snapshot: setting and refs go. */
  private async forget(rec: TrialRecord): Promise<void> {
    const current = this.record(rec.workspaceId);
    // A failed restore keeps the trial (see `write`); only a trial whose checkout is clean is forgotten.
    if (current?.id === rec.id && !(await this.restorePending(rec))) {
      this.save(null, rec.workspaceId);
      await deleteRefs(this.root(rec.workspaceId), trialRefPrefix(rec.workspaceId)).catch(() => undefined);
    }
  }

  private async restorePending(rec: TrialRecord): Promise<boolean> {
    const root = this.root(rec.workspaceId);
    const now = await snapshot(root, null, 'ADE checkout now', true);
    return (await trialChanges(root, rec.snapshot, now)).length > 0;
  }

  /**
   * Puts the checkout back to the trial's snapshot, except `keep` (edits the user keeps in the checkout). Returns
   * the files that could not be put back.
   */
  private async restore(root: string, rec: TrialRecord, keep: ReadonlySet<string>): Promise<string[]> {
    const now = await snapshot(root, null, 'ADE checkout now', true);
    const changed = (await trialChanges(root, rec.snapshot, now)).map((c) => c.path);
    // The session may have changed what Git ignores: the user's own ignored files then look new, and must not go.
    const own = await ignoredAt(root, rec.snapshot, changed);
    const wrote = new Set(rec.files.map((f) => f.path));
    const paths = [...new Set([...changed.filter((p) => wrote.has(p) || !own.has(p)), ...wrote])].filter((p) => !keep.has(p));
    const res = await trialRestore(root, rec.snapshot, paths);
    return res.failed.map((f) => f.path);
  }

  /** Files changed in the checkout since the trial wrote (by the user, an editor or a tool), with their content now. */
  private async edited(root: string, rec: TrialRecord): Promise<(TrialFile & { hash: string })[]> {
    const now = await snapshot(root, null, 'ADE checkout now', true);
    if (rec.after) return trialChangesWithHash(root, rec.after, now);
    // Left while writing: what the trial meant to write is not an edit; everything else that changed is.
    const tried = new Set(rec.files.map((f) => f.path));
    return (await trialChangesWithHash(root, rec.snapshot, now)).filter((f) => !tried.has(f.path));
  }

  /** "Update to turn M": always a press. Refused while the checkout holds edits made during the trial. */
  update(workspaceId: string): Promise<TrialView> {
    return this.serial(workspaceId, async () => {
      const rec = this.record(workspaceId);
      if (!rec) throw new RpcError('not_found', 'No trial is active in this workspace.');
      const s = this.deps.repos.sessions.get(rec.sessionId);
      if (!s || !s.worktreePath || !s.baseCommit || isTerminal(s.state)) throw new RpcError('session_ended', 'The tried session has ended. Stop trying instead.');
      const newer = this.view(workspaceId).trial?.newerTurn ?? null;
      const turn = newer ? this.newestTurn(s.id) : null;
      if (!turn) throw new RpcError('up_to_date', 'Your checkout already shows the newest turn.');
      const root = this.root(workspaceId);
      const edits = await this.edited(root, rec);
      if (edits.length) throw new RpcError('trial_edited', `Files changed in your checkout during this trial (${listOf(edits.map((e) => e.path))}). Stop trying first to choose what happens to them.`);
      const failed = await this.restore(root, rec, new Set());
      if (failed.length) throw new RpcError('trial_restore_failed', `Could not put back ${listOf(failed)}. Close what holds them and try again.`);
      const from = s.baseCommit;
      const next: TrialRecord = { ...rec, turnNumber: turn.number, checkpoint: turn.checkpoint, after: null, afterNorm: null, updatedAt: new Date().toISOString() };
      try {
        const plan = await this.checkedPlan(root, from, turn.checkpoint);
        next.files = plan.files;
        // Saved before writing, so a crash now leaves a trial whose new files are not taken for the user's edits.
        this.save(next, workspaceId);
        await this.write(root, next, from, turn.checkpoint, plan);
      } catch (err) {
        // The checkout is back at the snapshot; show what it showed before, as the user left it.
        await this.reapply(root, rec, from).catch(() => this.save({ ...rec, after: null, afterNorm: null, files: next.files }, workspaceId));
        throw err;
      }
      const files = next.files;
      await git(['update-ref', ref(workspaceId, 'shown'), turn.checkpoint], { cwd: root });
      this.save(next, workspaceId);
      const paths = files.map((f) => f.path);
      this.deps.record(s.id, { type: 'trial.updated', trialId: rec.id, turnNumber: turn.number, checkpointRef: ref(workspaceId, 'shown'), files: paths });
      this.deps.repos.audit.append({ workspaceId, sessionId: s.id, actor: 'user', action: 'trial.updated', detail: { trialId: rec.id, turnNumber: turn.number, checkpoint: turn.checkpoint, files: paths } });
      this.changed(workspaceId);
      return this.view(workspaceId);
    });
  }

  /** Writes the record's checkpoint again after a failed update (the checkout is at the snapshot). */
  private async reapply(root: string, rec: TrialRecord, from: string): Promise<void> {
    const plan = await this.checkedPlan(root, from, rec.checkpoint);
    const again = { ...rec };
    await this.write(root, again, from, rec.checkpoint, plan);
    this.save({ ...rec, after: again.after, afterNorm: again.afterNorm }, rec.workspaceId);
  }

  /**
   * "Stop trying". Without edits made during the trial the checkout goes back to the snapshot exactly. With edits,
   * a call without `choice` lists them and changes nothing; the user then keeps them in the session, keeps them in
   * the checkout, or throws them away (the renderer arms that choice first). Throw away takes the list the user saw
   * (`seen`) and discards exactly those edits: if a file not on it changed, or one on it changed again since, it
   * refuses, changes nothing and answers with the fresh list to confirm again.
   */
  stop(workspaceId: string, choice: TrialStopChoice | null, seen?: readonly TrialSeenEdit[]): Promise<TrialStopResult> {
    return this.serial(workspaceId, async () => {
      const rec = this.record(workspaceId);
      if (!rec) throw new RpcError('not_found', 'No trial is active in this workspace.');
      const root = this.root(workspaceId);
      const edits = await this.edited(root, rec);
      const max = TRIAL_LIMITS.listed;
      const listing = (refused: string | null): TrialStopResult => ({
        stopped: false,
        outcome: null,
        edited: edits.slice(0, max).map(({ path, change }) => ({ path, change })),
        moreEdited: Math.max(0, edits.length - max),
        seen: edits.slice(0, TRIAL_LIMITS.files).map(({ path, hash }) => ({ path, hash })),
        refused,
      });
      if (edits.length && !choice) return listing(null);
      if (choice === 'throw-away') {
        const unseen = unseenEdits(edits, seen ?? []);
        if (unseen.length) {
          const what = unseen.length === 1 ? `${unseen[0]} changed` : `${unseen.length} files changed (${listOf(unseen)})`;
          return listing(`${what} after the list was made, so nothing was thrown away. Check the list again and confirm.`);
        }
      }
      const paths = edits.map((e) => e.path);
      let outcome: TrialOutcome = 'restored';
      let kept: string[] = [];
      let keep = new Set<string>();
      if (edits.length && choice === 'keep-in-session') {
        const s = this.deps.repos.sessions.get(rec.sessionId);
        if (!s?.worktreePath || isTerminal(s.state)) throw new RpcError('session_ended', 'The tried session has ended, so it cannot take the edits. Keep them in the checkout instead.');
        if (this.deps.hasActiveTurn(s.id)) throw new RpcError('busy', 'Wait for the turn to finish, then keep the edits in the session.');
        if (!rec.afterNorm) throw new RpcError('not_available', 'This trial was left while writing, so ADE cannot tell what to put in the session. Keep the edits in the checkout instead.');
        const res = await keepEditsIn(s.worktreePath, root, rec.afterNorm, paths);
        if (res.refused.length) throw new RpcError('trial_keep_refused', `These files changed in the session too: ${listOf(res.refused)}. Nothing was written; keep the edits in the checkout instead.`);
        for (const path of res.written) this.deps.repos.audit.append({ workspaceId, sessionId: s.id, actor: 'user', action: 'user.edit', detail: { path } }); // RV-06: attributed to the user
        outcome = 'kept-in-session';
        kept = paths;
      } else if (edits.length && choice === 'keep-in-checkout') {
        outcome = 'kept-in-checkout';
        kept = paths;
        keep = new Set(paths);
      } else if (edits.length) outcome = 'thrown-away';
      const failed = await this.restore(root, rec, keep);
      if (failed.length) throw new RpcError('trial_restore_failed', `Could not put back ${listOf(failed)}. Close what holds them and press Stop trying again; the trial stays until then.`);
      this.save(null, workspaceId);
      this.leftOver.delete(workspaceId);
      await deleteRefs(root, trialRefPrefix(workspaceId)).catch(() => undefined);
      if (this.deps.repos.sessions.get(rec.sessionId)) {
        this.deps.record(rec.sessionId, { type: 'trial.stopped', trialId: rec.id, outcome, keptFiles: kept.slice(0, TRIAL_LIMITS.files) });
      }
      this.deps.repos.audit.append({ workspaceId, sessionId: rec.sessionId, actor: 'user', action: 'trial.stopped', detail: { trialId: rec.id, outcome, keptFiles: kept, edited: paths } });
      this.changed(workspaceId);
      return { stopped: true, outcome, edited: edits.slice(0, max).map(({ path, change }) => ({ path, change })), moreEdited: Math.max(0, edits.length - max), seen: [], refused: null };
    });
  }

  private changed(workspaceId: string) {
    this.deps.bus.emit('trial.changed', { workspaceId });
  }
}

/**
 * RV-26 Throw away: the edits the user did not see as they are now, by path. An edit is seen when the list had its
 * path with the same content. An edit is never thrown away unseen; a listed file that is no longer an edit loses
 * nothing of the user's, so it does not count. Pure.
 */
export function unseenEdits(edits: readonly { path: string; hash: string }[], seen: readonly TrialSeenEdit[]): string[] {
  const shown = new Map(seen.map((e) => [e.path, e.hash]));
  return edits.filter((e) => shown.get(e.path) !== e.hash).map((e) => e.path);
}
