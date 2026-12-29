import { randomUUID } from 'node:crypto';
import { readdir, rm, stat } from 'node:fs/promises';
import { remoteFor } from '@ade/remote';
import { join } from 'node:path';
import { purgeLater, trashDir } from './trash.ts';
import { LOOP_NO_LAND, BENCH_NO_LAND, redactSecrets, RpcError, type DiffText, type FileChange, type ReviewProgress, type Session } from '@ade/contracts';
import { mkdir, writeFile } from 'node:fs/promises';
import {
  applyToCheckout,
  blobContent,
  changedBlobs,
  changedFiles,
  commitFiles,
  deleteRefs,
  diffPatch,
  discardWorktree,
  fileAt,
  git,
  looksBinary,
  restoreFiles,
  restoreSnapshot,
  snapshot,
} from '@ade/git';
import { onCurrentBase } from './moved-base.ts';
import type { Repositories } from './repositories.ts';
import { landingAfter, landingBefore, landingCommit } from './landing-record.ts';
import type { LandingInfo } from './landed-blame.ts';
import { classifyReview, reviewedBlob, unreviewedAmong } from './review-progress.ts';
import { isIsolatedCopy, snapshotRefName, type HostPaths, type SessionService } from './session-service.ts';
import { givenTitle } from '@ade/session-core';

/** RV-28: the landing's id from RV-22's record, or a new one when keeping the refs failed. */
const idOf = (landing: Record<string, unknown>) => (typeof landing.landingId === 'string' ? landing.landingId : randomUUID());

const PATCH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * RV-07: the selected paths plus the old path of each selected rename. The review lists a rename under its new
 * path only; landing that path alone would add the new file and leave the old one behind.
 */
export function withRenameSources(files: readonly string[], changes: readonly FileChange[]): string[] {
  const out = new Set(files);
  for (const c of changes) if (c.oldPath && out.has(c.path)) out.add(c.oldPath);
  return [...out];
}

/**
 * An agent can switch its worktree to another branch. A commit would then go there, while ADE pushes and records the
 * session's branch as if it held the work.
 */
export async function requireBranch(worktree: string, branch: string | null): Promise<void> {
  if (!branch) return;
  const on = (await git(['symbolic-ref', '-q', 'HEAD'], { cwd: worktree, okCodes: [1] })).trim().replace(/^refs\/heads\//, '');
  if (on === branch) return;
  throw new RpcError('other_branch', `This worktree is on ${on ? `the branch ${on}` : 'no branch'}, not on the session's branch ${branch}, so nothing was committed. Ask the agent to bring its work back to ${branch}, or switch in the session's terminal, then try again.`);
}

/**
 * RV-07: commits the chosen files on the branch of `worktree`, as one commit on top of `base` (a workflow run's base,
 * else `baseCommit`). ST-12 uses it for linked repositories too.
 */
export async function commitChosen(worktree: string, branch: string | null, baseCommit: string, files: string[], message: string, base?: string): Promise<{ commit: string; files: string[] }> {
  await requireBranch(worktree, branch);
  if (base && base !== baseCommit) await git(['reset', '--soft', base], { cwd: worktree });
  const now = await snapshot(worktree, null, 'ADE land');
  const onto = base ?? baseCommit;
  const landed = withRenameSources(files, await changedFiles(worktree, onto, now));
  // The agent may have committed files itself, also ones the user left out: those commits are taken apart, so only
  // the chosen files are in what lands. The rest stays in the worktree. What was pushed already is left as it is.
  const chosen = new Set(landed);
  const extra = (await changedFiles(worktree, onto, 'HEAD')).some((c) => !chosen.has(c.path) || (!!c.oldPath && !chosen.has(c.oldPath)));
  if (extra && !(await git(['for-each-ref', '--count=1', `refs/remotes/*/${branch}`], { cwd: worktree })).trim()) await git(['reset', '-q', '--soft', onto], { cwd: worktree });
  return { commit: await commitFiles(worktree, landed, message, base ?? baseCommit), files: landed };
}

/** ST-12: how Review hands the session's own repository to the linked repositories' landing. */
export interface LinkedLandingHooks {
  /** Refuses landing the session's own repository again once it landed. */
  beforePrimaryLand(sessionId: string): void;
  /** Records the own repository as landed; true when other repositories are still to land, so the session goes on. */
  primaryLanded(session: Session, mode: 'apply' | 'commit', files: string[], commit: string | null, how: 'clean' | 'three-way' | null): Promise<boolean>;
  /** Whether a repository landed as a commit on its branch, which Discard then keeps. */
  keepsBranch(sessionId: string, position: number): boolean;
  /** Removes every linked worktree as Discard removes the session's own; the final patches kept. */
  discard(sessionId: string): Promise<{ patches: string[]; problems: string[] }>;
}

/** Changes view, per-turn diffs, undo, land and discard (RV-01 to RV-08). Git computes every diff. */
export class ReviewService {
  constructor(
    private readonly repos: Repositories,
    private readonly sessions: SessionService,
    private readonly paths: HostPaths,
  ) {}

  private requireWorktree(sessionId: string): Session & { worktreePath: string; baseCommit: string } {
    const s = this.repos.sessions.require(sessionId);
    if (!s.worktreePath || !s.baseCommit) throw new RpcError('no_worktree', 'This session has no worktree.');
    if (s.state === 'landed' || s.state === 'discarded') throw new RpcError('session_ended', 'This session has ended.');
    return s as Session & { worktreePath: string; baseCommit: string };
  }

  /** Commit range for "all turns" (base to now) or for one turn (its start to its end checkpoint). */
  private async range(sessionId: string, turnIndex: number | null): Promise<{ from: string; to: string; worktree: string }> {
    const s = this.requireWorktree(sessionId);
    if (turnIndex === null) return { from: s.baseCommit, to: await snapshot(s.worktreePath, null, 'ADE review', s.inPlace), worktree: s.worktreePath };
    const turn = this.repos.turns.byIndex(sessionId, turnIndex);
    if (!turn?.startCheckpoint) throw new RpcError('no_checkpoint', 'That turn has no checkpoint.');
    const to = turn.endCheckpoint ?? (await snapshot(s.worktreePath, null, 'ADE review', s.inPlace));
    return { from: turn.startCheckpoint, to, worktree: s.worktreePath };
  }

  async changes(sessionId: string, turnIndex: number | null): Promise<FileChange[]> {
    const { from, to, worktree } = await this.range(sessionId, turnIndex);
    const userEdits = new Set(this.repos.audit.forSession(sessionId, 'user.edit').map((e) => String(e.detail.path)));
    return (await changedFiles(worktree, from, to)).map((c) => ({ ...c, editedByUser: userEdits.has(c.path) }));
  }

  async diff(sessionId: string, path: string, turnIndex: number | null): Promise<DiffText> {
    const { from, to, worktree } = await this.range(sessionId, turnIndex);
    const changes = await changedFiles(worktree, from, to);
    const oldPath = changes.find((c) => c.path === path)?.oldPath ?? path;
    const [oldBuf, newBuf] = await Promise.all([fileAt(worktree, from, oldPath), fileAt(worktree, to, path)]);
    const binary = looksBinary(oldBuf) || looksBinary(newBuf);
    return { path, oldText: binary ? '' : (oldBuf?.toString('utf8') ?? ''), newText: binary ? '' : (newBuf?.toString('utf8') ?? ''), binary };
  }

  /** RV-15: the review state of every file changed across all turns. */
  async progress(sessionId: string): Promise<ReviewProgress> {
    const current = await this.currentBlobs(sessionId);
    return classifyReview(current, this.repos.reviewMarks.list(sessionId));
  }

  /** RV-23: the all-turns range, base to a fresh snapshot of the worktree. */
  allTurnsRange(sessionId: string): Promise<{ from: string; to: string; worktree: string }> {
    return this.range(sessionId, null);
  }

  /** RV-23: marks files as reviewed with their fingerprints at snapshot `at` (what a reviewed group showed). */
  async markReviewedNow(sessionId: string, paths: readonly string[], at: string): Promise<ReviewProgress> {
    const s = this.requireWorktree(sessionId);
    const shown = await changedBlobs(s.worktreePath, s.baseCommit, at);
    return this.markReviewed(sessionId, paths.flatMap((path) => (shown.has(path) ? [{ path, fingerprint: shown.get(path)! }] : [])));
  }

  private async currentBlobs(sessionId: string): Promise<Map<string, string>> {
    const { from, to, worktree } = await this.range(sessionId, null);
    return changedBlobs(worktree, from, to);
  }

  /**
   * RV-15: marks files as reviewed with the fingerprint the client was shown (AC5), so a change made between
   * loading the list and clicking shows as changed since review. Paths outside the change set are ignored.
   */
  async markReviewed(sessionId: string, files: { path: string; fingerprint: string }[]): Promise<ReviewProgress> {
    const current = await this.currentBlobs(sessionId);
    this.repos.db.transaction(() => {
      for (const f of files) if (current.has(f.path)) this.repos.reviewMarks.set(sessionId, f.path, f.fingerprint);
    });
    return classifyReview(current, this.repos.reviewMarks.list(sessionId));
  }

  async unmarkReviewed(sessionId: string, paths: string[]): Promise<ReviewProgress> {
    this.requireWorktree(sessionId);
    this.repos.db.transaction(() => {
      for (const p of paths) this.repos.reviewMarks.remove(sessionId, p);
    });
    return this.progress(sessionId);
  }

  /** RV-15 (AC6): the diff from the content the user reviewed to the file as it is now. */
  async diffSinceReviewed(sessionId: string, path: string): Promise<DiffText> {
    const { to, worktree } = await this.range(sessionId, null);
    const mark = this.repos.reviewMarks.list(sessionId).find((m) => m.path === path);
    if (!mark) throw new RpcError('not_reviewed', 'This file has not been marked as reviewed.');
    const sha = reviewedBlob(mark.fingerprint);
    const oldBuf = await blobContent(worktree, sha);
    if (oldBuf === null && !/^0+$/.test(sha)) {
      throw new RpcError('not_available', 'The reviewed version of this file is no longer available. Showing the full diff instead.');
    }
    const newBuf = await fileAt(worktree, to, path);
    const binary = looksBinary(oldBuf) || looksBinary(newBuf);
    return { path, oldText: binary ? '' : (oldBuf?.toString('utf8') ?? ''), newText: binary ? '' : (newBuf?.toString('utf8') ?? ''), binary };
  }

  /** RV-04: restore the worktree to the state before `turnIndex` started. */
  async undoTurn(sessionId: string, turnIndex: number): Promise<void> {
    const s = this.requireWorktree(sessionId);
    this.trialGuard?.session(sessionId); // RV-26
    if (this.sessions.hasActiveTurn(sessionId)) throw new RpcError('busy', 'Wait for the turn to finish or cancel it first.');
    const turn = this.repos.turns.byIndex(sessionId, turnIndex);
    if (!turn?.startCheckpoint) throw new RpcError('no_checkpoint', 'That turn has no checkpoint.');
    await restoreSnapshot(s.worktreePath, s.inPlace ? turn.startCheckpoint : await onCurrentBase(this.repos, s, turn.startCheckpoint, turn.startedAt), s.inPlace);
    this.sessions.record(sessionId, { type: 'notice', level: 'info', text: `Undid turn ${turnIndex + 1} and every change after it.` });
    this.repos.audit.append({ workspaceId: s.workspaceId, sessionId, actor: 'user', action: 'turn.undone', detail: { turnIndex, checkpoint: turn.startCheckpoint } });
  }

  /**
   * RV-07: nothing lands without this explicit call. `base` lets a workflow land everything since the run
   * started (its sessions chain from one another's checkpoints) instead of only the last session's part.
   */
  async land(sessionId: string, mode: 'apply' | 'commit', files: string[], message?: string, base?: string): Promise<'clean' | 'three-way' | null> {
    const s = this.requireWorktree(sessionId);
    if (s.loopRunId) throw new RpcError('loop', LOOP_NO_LAND); // PL-22
    if (s.benchRunId) throw new RpcError('bench', BENCH_NO_LAND); // HI-16: nothing lands from a bench attempt
    return this.sessions.whileLanding(sessionId, () => this.landNow(sessionId, mode, files, message, base));
  }

  private async landNow(sessionId: string, mode: 'apply' | 'commit', files: string[], message?: string, base?: string): Promise<'clean' | 'three-way' | null> {
    const s = this.requireWorktree(sessionId);
    this.linked?.beforePrimaryLand(sessionId); // ST-12
    // RV-26: the tried session cannot land, and nothing is applied into a checkout that shows a trial.
    this.trialGuard?.session(sessionId);
    if (mode === 'apply') this.trialGuard?.checkout(s.workspaceId);
    if (this.sessions.hasActiveTurn(sessionId)) throw new RpcError('busy', 'Wait for the turn to finish before landing.');
    // RV-15 (AC8): which landed files were not reviewed as they are now. Never allowed to fail a landing.
    const unreviewed = await this.progress(sessionId)
      .then((p) => unreviewedAmong(p, files))
      .catch(() => files);
    // RV-16 (AC12): the receipts' open items. Never allowed to fail a landing either.
    let receiptWarnings: string[] = [];
    try {
      receiptWarnings = this.receiptWarnings?.(sessionId) ?? [];
    } catch {
      receiptWarnings = [];
    }
    // RV-18 (AC): sensitive changes in the landed files not marked as seen. Never allowed to fail a landing.
    const sensitive = (await this.sensitiveWarnings?.(sessionId, files).catch(() => [] as string[])) ?? [];
    // RV-24: acceptance criteria not shown. Never fails or blocks a landing.
    const acceptanceOpen = (await this.acceptanceWarnings?.(sessionId).catch(() => [] as string[])) ?? [];
    // RV-25: added lines no test ran, one sentence. Never fails or blocks a landing.
    const untested = (await this.coverageWarnings?.(sessionId).catch(() => [] as string[])) ?? [];
    const acceptance = { ...(acceptanceOpen.length ? { acceptance: acceptanceOpen } : {}), ...(untested.length ? { untested } : {}) };
    if (s.inPlace) {
      await this.keepInPlace(s, mode, files, unreviewed, receiptWarnings, sensitive, acceptance);
      return null;
    }
    // PL-10 (AC13): files the agent read that changed elsewhere and are not marked seen. Never fails a landing.
    const stale = (await this.staleWarnings?.(sessionId).catch(() => [] as string[])) ?? [];
    const staleReads = stale.length ? { staleReads: stale } : {};
    // PL-12 (PL12-T06): open drift findings with other sessions. Never fails a landing.
    const driftOpen = (await this.driftWarnings?.(sessionId).catch(() => [] as string[])) ?? [];
    if (driftOpen.length) Object.assign(staleReads, { drift: driftOpen });
    const workspace = this.repos.workspaces.get(s.workspaceId)!;
    const from = base ?? s.baseCommit;
    if (mode === 'apply') {
      const head = await snapshot(s.worktreePath, null, 'ADE land');
      // A renamed file lands with its old path, so the old file goes from the checkout.
      const landed = withRenameSources(files, await changedFiles(s.worktreePath, from, head));
      // RV-22: the checkout's blobs before and after, kept under refs/ade/landings/<id>/. Never fails a landing.
      const before = await landingBefore(workspace.rootPath, landed).catch(() => null);
      const how = await applyToCheckout(s.worktreePath, workspace.rootPath, from, head, landed);
      const landing = before ? await landingAfter(before, from, head).catch(() => ({})) : {};
      await this.keepForBlame(s, { landingId: idOf(landing), mode: 'apply', from, to: head, commit: null, files: landed });
      await this.recordLanding(sessionId, 'apply', landed, { how, unreviewed, receiptWarnings, sensitive, ...staleReads, ...acceptance, ...landing }, 'apply');
      return how;
    }
    const { commit, files: landed } = await this.commitForLanding(sessionId, files, message, base);
    const landing = await landingCommit(workspace.rootPath, from, commit, landed).catch(() => ({})); // RV-22, never fails a landing
    await this.keepForBlame(s, { landingId: idOf(landing), mode: 'commit', from, to: commit, commit, files: landed });
    await this.recordLanding(sessionId, 'commit', landed, { commit, branch: s.branch, unreviewed, receiptWarnings, sensitive, ...staleReads, ...acceptance, ...landing }, 'commit');
    return null;
  }

  /**
   * Commits the selected files on the session branch, as one commit on top of `base` (a workflow run's base)
   * so checkpoint commits never reach the branch history. Does not end the session. `files` in the result adds
   * the old path of each selected rename, which the commit deletes.
   */
  async commitForLanding(sessionId: string, files: string[], message?: string, base?: string): Promise<{ commit: string; files: string[] }> {
    const s = this.requireWorktree(sessionId);
    if (s.loopRunId) throw new RpcError('loop', LOOP_NO_LAND); // PL-22
    if (s.benchRunId) throw new RpcError('bench', BENCH_NO_LAND); // HI-16
    if (this.sessions.hasActiveTurn(sessionId)) throw new RpcError('busy', 'Wait for the turn to finish before landing.');
    if (s.inPlace) throw new RpcError('in_place', 'A session in your checkout keeps its changes where they are; commit them yourself.');
    this.trialGuard?.session(sessionId); // RV-26
    return commitChosen(s.worktreePath, s.branch, s.baseCommit, files, message?.trim() || givenTitle(s), base);
  }

  /** ST-12: set by the composition root; a session with linked repositories lands one repository at a time. */
  linked: LinkedLandingHooks | null = null;

  /** CO-05, CO-08: told about every land (action: apply, commit, keep or merged). Set by the composition root. */
  onLanded: ((session: Session, action: string, detail: Record<string, unknown>) => Promise<void>) | null = null;

  /** RV-16: the session's open receipt items, one line each, for the land audit entry. Set by the composition root. */
  receiptWarnings: ((sessionId: string) => string[]) | null = null;

  /** RV-18: unseen sensitive changes in the landed files, one line each, for the land audit entry. Set by the composition root. */
  sensitiveWarnings: ((sessionId: string, files: string[]) => Promise<string[]>) | null = null;

  /** PL-10: open stale reads, one line each, for the land audit entry. Set by the composition root. */
  staleWarnings: ((sessionId: string) => Promise<string[]>) | null = null;

  /** PL-12: open drift findings that name the session, one line each, for the land audit entry. Set by the composition root. */
  driftWarnings: ((sessionId: string) => Promise<string[]>) | null = null;

  /** RV-24: acceptance criteria not shown, one line each, for the land audit entry. Set by the composition root. */
  acceptanceWarnings: ((sessionId: string) => Promise<string[]>) | null = null;

  /** RV-26: refuses Land, Discard and Undo turn of a tried session, and an apply into a checkout that shows a trial. Set by the composition root. */
  trialGuard: { session(sessionId: string): void; checkout(workspaceId: string): void } | null = null;

  /** RV-28: keeps what landed and where each line came from, for blame after landing. Set by the composition root. */
  landedBlame: ((session: Session & { worktreePath: string }, land: LandingInfo) => Promise<unknown>) | null = null;

  /** RV-28: never fails or blocks a landing. */
  private async keepForBlame(session: Session & { worktreePath: string }, land: LandingInfo): Promise<void> {
    await this.landedBlame?.(session, land).catch(() => undefined);
  }

  /** RV-25: the untested-lines sentence for the land audit entry. Set by the composition root. */
  coverageWarnings: ((sessionId: string) => Promise<string[]>) | null = null;

  /** Records a land in the audit log and the timeline, then ends the session. */
  async recordLanding(sessionId: string, mode: 'apply' | 'commit', files: string[], detail: Record<string, unknown>, action: string): Promise<void> {
    const s = this.repos.sessions.require(sessionId);
    // ST-12: with linked repositories this is one of them; the session ends with the last one that lands.
    const goesOn = this.linked && action !== 'merged' ? await this.linked.primaryLanded(s, mode, files, typeof detail.commit === 'string' ? detail.commit : null, detail.how === 'clean' || detail.how === 'three-way' ? detail.how : null) : false;
    this.repos.audit.append({ workspaceId: s.workspaceId, sessionId, actor: action === 'merged' ? 'github' : 'user', action: `session.land.${action}`, detail: { files, ...detail, agent: s.agentId, title: redactSecrets(s.title), ...(s.identity ? { identity: s.identity } : {}), ...(goesOn ? { linkedLeft: true } : {}) } }); // RV-22: title and mark outlive Delete history
    if (goesOn) return;
    this.sessions.record(sessionId, { type: 'session.landed', mode, files });
    await this.sessions.finish(sessionId, 'land');
    await this.onLanded?.(s, action, detail).catch(() => undefined);
  }

  /**
   * CN-08: the changes are already in the checkout. Landing keeps the selected files and puts every other
   * changed file back to the snapshot. Committing is left to the user, because the checkout may hold their
   * own uncommitted work too.
   */
  private async keepInPlace(
    s: Session & { worktreePath: string; baseCommit: string },
    mode: 'apply' | 'commit',
    files: string[],
    unreviewed: string[],
    receiptWarnings: string[],
    sensitive: string[],
    acceptance: { acceptance?: string[]; untested?: string[] } = {},
  ): Promise<void> {
    if (mode === 'commit') {
      throw new RpcError('in_place', 'A session in your checkout keeps its changes where they are. Choose "Keep changes" and commit them yourself.');
    }
    const now = await snapshot(s.worktreePath, null, 'ADE land in place', true);
    const changes = await changedFiles(s.worktreePath, s.baseCommit, now);
    const changed = changes.flatMap((c) => (c.oldPath ? [c.path, c.oldPath] : [c.path]));
    // A kept rename keeps its old path deleted too, instead of putting the old file back.
    const keep = new Set(withRenameSources(files, changes));
    const reverted = changed.filter((f) => !keep.has(f));
    await restoreFiles(s.worktreePath, s.baseCommit, reverted);
    await this.dropSessionRefs(s);
    this.repos.audit.append({ workspaceId: s.workspaceId, sessionId: s.id, actor: 'user', action: 'session.land.keep', detail: { files, reverted, unreviewed, receiptWarnings, sensitive, ...acceptance, agent: s.agentId } });
    this.sessions.record(s.id, { type: 'session.landed', mode: 'apply', files });
    await this.sessions.finish(s.id, 'land');
    await this.onLanded?.(s, 'keep', { files }).catch(() => undefined);
  }

  private async dropSessionRefs(s: Session) {
    const root = this.repos.workspaces.get(s.workspaceId)!.rootPath;
    await deleteRefs(root, `refs/ade/checkpoints/${s.id}/`);
    await git(['update-ref', '-d', snapshotRefName(s.id)], { cwd: root }).catch(() => undefined);
  }

  /** RV-08: remove worktree and branch; the final patch is kept for 30 days. */
  async discard(sessionId: string): Promise<string | null> {
    const s = this.repos.sessions.require(sessionId);
    this.trialGuard?.session(sessionId); // RV-26
    await this.sessions.stopAgent(sessionId);
    // TM-06: a terminal working in the worktree locks it on Windows; end the session's terminals first.
    await this.sessions.releaseSessionProcesses(sessionId);
    let patchPath: string | null = null;
    if (s.inPlace && s.worktreePath && s.baseCommit) {
      // CN-08: never remove the checkout. Keep the patch, then put every file back to the snapshot.
      const final = await snapshot(s.worktreePath, null, 'ADE final', true);
      patchPath = join(this.paths.patches, `${sessionId}.patch`);
      await mkdir(this.paths.patches, { recursive: true });
      await writeFile(patchPath, await diffPatch(s.worktreePath, s.baseCommit, final));
      await restoreSnapshot(s.worktreePath, s.baseCommit, true);
      await this.dropSessionRefs(s);
    } else if (s.worktreePath && isIsolatedCopy(s)) {
      // HI-16: an isolated copy is a temporary repository of its own; remove the folder, never a branch of the checkout.
      await rm(s.worktreePath, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined);
    } else if (s.worktreePath && s.baseCommit) {
      const workspace = this.repos.workspaces.get(s.workspaceId)!;
      patchPath = await discardWorktree({
        repo: workspace.rootPath,
        worktree: s.worktreePath,
        // ST-12: a repository of a linked session that already landed as a commit keeps that branch.
        branch: this.linked?.keepsBranch(sessionId, 0) ? null : s.branch,
        baseCommit: s.baseCommit,
        sessionId,
        patchPath: join(this.paths.patches, `${sessionId}.patch`),
        // HI-17: a remote worktree is removed on its own machine; the trash folder is on this one.
        ...(remoteFor(s.worktreePath) ? {} : { trashDir: trashDir(this.paths.worktrees) }),
        onTrashed: purgeLater,
      });
    }
    // ST-12: every linked worktree goes the same way; one that cannot is named, and the rest still go.
    const linked = this.linked && !s.inPlace && !isIsolatedCopy(s) ? await this.linked.discard(sessionId) : null;
    for (const problem of linked?.problems ?? []) this.sessions.record(sessionId, { type: 'notice', level: 'warning', text: problem });
    this.repos.audit.append({ workspaceId: s.workspaceId, sessionId, actor: 'user', action: 'session.discarded', detail: { patchPath, ...(linked ? { linkedPatches: linked.patches } : {}) } });
    this.sessions.record(sessionId, { type: 'session.discarded', patchPath });
    this.repos.problems.deleteForSession(sessionId); // SM-18: snapshots go with the session
    await this.sessions.finish(sessionId, 'discard');
    return patchPath;
  }

  /** Deletes discarded-session patches older than 30 days. */
  async prunePatches(nowMs = Date.now()): Promise<number> {
    let removed = 0;
    let entries: string[] = [];
    try {
      entries = await readdir(this.paths.patches);
    } catch {
      return 0;
    }
    for (const name of entries) {
      const p = join(this.paths.patches, name);
      const info = await stat(p).catch(() => null);
      if (info && nowMs - info.mtimeMs > PATCH_RETENTION_MS) {
        // A discarded session's nested repositories are kept as a folder. One that cannot go does not stop the rest.
        const gone = await rm(p, { recursive: true, force: true }).then(() => true, () => false);
        if (gone) removed++;
      }
    }
    return removed;
  }
}
