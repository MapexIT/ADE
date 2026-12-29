import { LOOP_NO_LAND } from '@ade/contracts'; // PL-22
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { remoteFor } from '@ade/remote';
import { redactSecrets, RpcError, type DiffText, type FileChange, type LandAllCheck, type LandAllRepoCheck, type LandAllResult, type LinkedRepo, type LinkedView, type Session } from '@ade/contracts';
import { applyToCheckout, changedFiles, diffPatch, discardWorktree, fileAt, git, looksBinary, snapshot } from '@ade/git';
import { givenTitle, isLive, landAllSummary, landAllVerdict, landedPositions, leftToLand, linkedReposOf } from '@ade/session-core';
import type { Repositories } from './repositories.ts';
import { commitChosen, withRenameSources, type LinkedLandingHooks } from './review-service.ts';
import type { HostPaths, SessionService } from './session-service.ts';
import { purgeLater, trashDir } from './trash.ts';

/** ST-12: whether a session has linked repositories (features that do not understand them refuse with LINKED_REFUSED). */
export function hasLinks(repos: Pick<Repositories, 'events'>, sessionId: string): boolean {
  return repos.events.listOfTypes(sessionId, ['links.set']).length > 0;
}

/** ST-12: one repository of a linked session, the session's own (position 0) or a linked one. */
interface Repo {
  position: number;
  workspaceId: string;
  name: string;
  root: string;
  worktree: string;
  baseCommit: string;
  branch: string | null;
}

export interface LinkedReposDeps {
  repos: Repositories;
  sessions: SessionService;
  paths: HostPaths;
  /** RV-26: refuses landing a session that shows as a trial, and an apply into a checkout that shows one. */
  trial?: { session(sessionId: string): void; checkout(workspaceId: string): void };
  /** Lands the session's own repository the way Review does (RV-07), with its warnings and records. */
  landPrimary(sessionId: string, mode: 'apply' | 'commit', files: string[], message?: string): Promise<unknown>;
  /** The session's own changed files across all turns (RV-01). */
  primaryChanges(sessionId: string): Promise<FileChange[]>;
  /** CO-05, CO-08: told when the session has landed. */
  onLanded?(session: Session, action: string, detail: Record<string, unknown>): Promise<void>;
}

/**
 * ST-12: the linked repositories of a session in Review: their changes and diffs, landing one at a time or all after a
 * check, and their removal with the session. Landing never happens without the user's explicit action.
 */
export class LinkedRepos implements LinkedLandingHooks {
  constructor(private readonly deps: LinkedReposDeps) {}

  private links(sessionId: string): LinkedRepo[] {
    return linkedReposOf(this.deps.repos.events.listOfTypes(sessionId, ['links.set']));
  }

  /** Whether the session has linked repositories. */
  has(sessionId: string): boolean {
    return this.links(sessionId).length > 0;
  }

  private landed(sessionId: string) {
    return landedPositions(this.deps.repos.events.listOfTypes(sessionId, ['link.landed']));
  }

  /** The session's own repository first, then each linked one. */
  private all(s: Session): Repo[] {
    const ws = this.deps.repos.workspaces.get(s.workspaceId);
    const own: Repo = { position: 0, workspaceId: s.workspaceId, name: ws?.name ?? 'This repository', root: ws?.rootPath ?? '', worktree: s.worktreePath ?? '', baseCommit: s.baseCommit ?? '', branch: s.branch };
    return [own, ...this.links(s.id).map((l) => ({ position: l.position, workspaceId: l.workspaceId, name: l.name, root: l.rootPath, worktree: l.worktreePath, baseCommit: l.baseCommit, branch: l.branch }))];
  }

  private active(sessionId: string): Session {
    const s = this.deps.repos.sessions.require(sessionId);
    if (s.state === 'landed' || s.state === 'discarded') throw new RpcError('session_ended', 'This session has ended.');
    return s;
  }

  private repo(sessionId: string, position: number): { s: Session; repo: Repo } {
    const s = this.active(sessionId);
    const repo = this.all(s).find((r) => r.position === position && position > 0);
    if (!repo) throw new RpcError('not_found', 'This session has no such linked repository.');
    if (!existsSync(join(repo.worktree, '.git'))) throw new RpcError('no_worktree', `The worktree of ${repo.name} is missing.`);
    return { s, repo };
  }

  view(sessionId: string): LinkedView {
    const s = this.deps.repos.sessions.require(sessionId);
    if (!this.has(sessionId)) return { repos: [], directories: null };
    const landed = this.landed(sessionId);
    const ended = s.state === 'landed' || s.state === 'discarded';
    const told = this.deps.repos.events.listOfTypes(sessionId, ['links.directories']).at(-1);
    return {
      repos: this.all(s).map((r) => ({
        position: r.position,
        workspaceId: r.workspaceId,
        name: r.name,
        rootPath: r.root,
        branch: r.branch,
        worktreePath: r.worktree || null,
        landed: landed.get(r.position) ? { mode: landed.get(r.position)!.mode, at: landed.get(r.position)!.at } : null,
        missing: ended || !r.worktree || !existsSync(join(r.worktree, '.git')),
      })),
      directories: told?.type === 'links.directories' ? told.how : null,
    };
  }

  /** RV-01 for a linked repository: its changes against its base, across all turns. */
  async changes(sessionId: string, position: number): Promise<FileChange[]> {
    const { repo } = this.repo(sessionId, position);
    const to = await snapshot(repo.worktree, null, 'ADE review');
    return (await changedFiles(repo.worktree, repo.baseCommit, to)).map((c) => ({ ...c, editedByUser: false }));
  }

  async diff(sessionId: string, position: number, path: string): Promise<DiffText> {
    const { repo } = this.repo(sessionId, position);
    const to = await snapshot(repo.worktree, null, 'ADE review');
    const changes = await changedFiles(repo.worktree, repo.baseCommit, to);
    const oldPath = changes.find((c) => c.path === path)?.oldPath ?? path;
    const [oldBuf, newBuf] = await Promise.all([fileAt(repo.worktree, repo.baseCommit, oldPath), fileAt(repo.worktree, to, path)]);
    const binary = looksBinary(oldBuf) || looksBinary(newBuf);
    return { path, oldText: binary ? '' : (oldBuf?.toString('utf8') ?? ''), newText: binary ? '' : (newBuf?.toString('utf8') ?? ''), binary };
  }

  /** RV-07 for a linked repository: apply to its checkout, or commit on its session branch. Never automatic. */
  land(sessionId: string, position: number, mode: 'apply' | 'commit', files: string[], message?: string): Promise<'clean' | 'three-way' | null> {
    return this.deps.sessions.whileLanding(sessionId, () => this.landNow(sessionId, position, mode, files, message));
  }

  private async landNow(sessionId: string, position: number, mode: 'apply' | 'commit', files: string[], message?: string): Promise<'clean' | 'three-way' | null> {
    const { s, repo } = this.repo(sessionId, position);
    if (this.deps.sessions.hasActiveTurn(sessionId) || isLive(s.state)) throw new RpcError('busy', 'Wait for the turn to finish before landing.');
    if (this.landed(sessionId).has(position)) throw new RpcError('already_landed', `${repo.name} has already landed.`);
    this.deps.trial?.session(sessionId);
    let how: 'clean' | 'three-way' | null = null;
    let commit: string | null = null;
    let landed: string[];
    if (mode === 'apply') {
      this.deps.trial?.checkout(repo.workspaceId);
      const head = await snapshot(repo.worktree, null, 'ADE land');
      landed = withRenameSources(files, await changedFiles(repo.worktree, repo.baseCommit, head));
      how = await applyToCheckout(repo.worktree, repo.root, repo.baseCommit, head, landed);
    } else {
      const done = await commitChosen(repo.worktree, repo.branch, repo.baseCommit, files, message?.trim() || givenTitle(s));
      commit = done.commit;
      landed = done.files;
    }
    this.deps.sessions.record(sessionId, { type: 'link.landed', position, name: repo.name, mode, files: landed, how, commit, ...(await this.landedAs(repo.worktree)) });
    this.deps.repos.audit.append({ workspaceId: s.workspaceId, sessionId, actor: 'user', action: `session.land.linked.${mode}`, detail: { repository: repo.name, root: repo.root, files: landed, how, commit, branch: repo.branch, agent: s.agentId, title: redactSecrets(s.title) } });
    await this.finishIfDone(sessionId, mode);
    return how;
  }

  /** The number of changed files of each repository now, and whether it landed. */
  private async state(s: Session): Promise<{ repo: Repo; files: FileChange[]; landed: boolean }[]> {
    const landed = this.landed(s.id);
    return Promise.all(
      this.all(s).map(async (repo) => {
        const files = repo.position === 0 ? await this.deps.primaryChanges(s.id).catch(() => []) : existsSync(join(repo.worktree, '.git')) ? await this.changes(s.id, repo.position).catch(() => []) : [];
        return { repo, files, landed: landed.has(repo.position) };
      }),
    );
  }

  private async landedAs(worktree: string): Promise<{ snapshot?: string }> {
    const now = await snapshot(worktree, null, 'ADE landed').catch(() => null);
    return now ? { snapshot: now } : {};
  }

  /**
   * Work the agent did in a repository after that repository landed is only in the session's worktree. The session does
   * not end over it: the timeline names the files, and the user decides.
   */
  private async changedSince(sessionId: string): Promise<boolean> {
    const landed = this.landed(sessionId);
    const newer: string[] = [];
    for (const r of this.all(this.deps.repos.sessions.require(sessionId))) {
      const then = landed.get(r.position)?.snapshot;
      const now = then ? (await this.landedAs(r.worktree)).snapshot : undefined;
      if (then && now) newer.push(...(await changedFiles(r.worktree, then, now).catch(() => [])).map((c) => `${r.name}/${c.path}`));
    }
    if (!newer.length) return false;
    this.deps.sessions.record(sessionId, { type: 'notice', level: 'warning', text: `Every repository has landed, but these files changed after theirs did and are not in your checkout: ${newer.slice(0, 10).join(', ')}${newer.length > 10 ? ` and ${newer.length - 10} more` : ''}. The session stays open. A repository lands once, so take them from the worktree yourself, then discard the session.` });
    return true;
  }

  /** Ends the session once every repository with changes has landed. */
  private async finishIfDone(sessionId: string, mode: 'apply' | 'commit'): Promise<void> {
    const s = this.deps.repos.sessions.require(sessionId);
    const state = await this.state(s);
    if (leftToLand(state.map((r) => ({ position: r.repo.position, files: r.files.length, landed: r.landed }))).length || (await this.changedSince(sessionId))) return;
    const files = this.deps.repos.events.listOfTypes(sessionId, ['link.landed']).flatMap((e) => (e.type === 'link.landed' ? e.files.map((f) => (e.position ? `${e.name}/${f}` : f)) : []));
    this.deps.sessions.record(sessionId, { type: 'session.landed', mode, files });
    await this.deps.sessions.finish(sessionId, 'land');
    await this.deps.onLanded?.(s, mode, { files, linked: true }).catch(() => undefined);
  }

  // LinkedLandingHooks, called by Review for the session's own repository.

  beforePrimaryLand(sessionId: string): void {
    if (this.has(sessionId) && this.landed(sessionId).has(0)) throw new RpcError('already_landed', 'This repository has already landed. Land the linked repositories that are left.');
  }

  async primaryLanded(session: Session, mode: 'apply' | 'commit', files: string[], commit: string | null, how: 'clean' | 'three-way' | null): Promise<boolean> {
    if (!this.has(session.id)) return false;
    const name = this.deps.repos.workspaces.get(session.workspaceId)?.name ?? 'This repository';
    this.deps.sessions.record(session.id, { type: 'link.landed', position: 0, name, mode, files, how, commit, ...(await this.landedAs(session.worktreePath ?? '')) });
    const state = await this.state(this.deps.repos.sessions.require(session.id));
    return leftToLand(state.map((r) => ({ position: r.repo.position, files: r.files.length, landed: r.landed }))).length > 0 || (await this.changedSince(session.id));
  }

  keepsBranch(sessionId: string, position: number): boolean {
    return this.landed(sessionId).get(position)?.mode === 'commit';
  }

  async discard(sessionId: string): Promise<{ patches: string[]; problems: string[] }> {
    const patches: string[] = [];
    const problems: string[] = [];
    for (const l of this.links(sessionId)) {
      try {
        const patch = await discardWorktree({
          repo: l.rootPath,
          worktree: l.worktreePath,
          // A linked repository that landed as a commit keeps its branch, like the session's own.
          branch: this.keepsBranch(sessionId, l.position) ? null : l.branch,
          baseCommit: l.baseCommit,
          sessionId,
          patchPath: join(this.deps.paths.patches, `${sessionId}-linked-${l.position}.patch`),
          ...(remoteFor(l.worktreePath) ? {} : { trashDir: trashDir(this.deps.paths.worktrees) }),
          onTrashed: purgeLater,
        });
        if (patch) patches.push(patch);
      } catch (err) {
        problems.push(`The worktree of the linked repository ${l.name} was not removed: ${(err as Error).message}`);
      }
    }
    return { patches, problems };
  }

  // Land all.

  /** Checks every repository that has not landed, changing nothing: a clean checkout and a patch that applies. */
  async check(sessionId: string, mode: 'apply' | 'commit'): Promise<LandAllCheck> {
    const s = this.active(sessionId);
    if (!this.has(sessionId)) throw new RpcError('invalid', 'This session has no linked repositories.');
    const busy = this.deps.sessions.hasActiveTurn(sessionId) || isLive(s.state);
    const out: LandAllRepoCheck[] = [];
    for (const { repo, files, landed } of await this.state(s)) {
      out.push({ position: repo.position, name: repo.name, files: files.length, alreadyLanded: landed, problem: landed || !files.length ? null : busy ? 'Wait for the turn to finish' : await this.problem(s, repo, mode, files) });
    }
    return landAllVerdict(out);
  }

  private async problem(s: Session, repo: Repo, mode: 'apply' | 'commit', files: FileChange[]): Promise<string | null> {
    try {
      if (!existsSync(join(repo.worktree, '.git'))) return 'Its worktree is missing';
      this.deps.trial?.session(s.id);
      if (s.loopRunId) return LOOP_NO_LAND; // PL-22
      if (s.benchRunId) return 'Bench attempts never land';
      if (mode === 'commit') return null;
      this.deps.trial?.checkout(repo.workspaceId);
      if ((await git(['status', '--porcelain', '--untracked-files=no'], { cwd: repo.root })).trim()) return 'The checkout has uncommitted changes';
      const paths = withRenameSources(files.map((f) => f.path), files);
      const head = await snapshot(repo.worktree, null, 'ADE land check');
      const patch = await diffPatch(repo.worktree, repo.baseCommit, head, paths);
      if (patch.length && !(await git(['apply', '--check', '--whitespace=nowarn', '-'], { cwd: repo.root, input: patch }).then(() => true, () => false))) return 'Its changes conflict with the checkout';
      return null;
    } catch (err) {
      return (err as Error).message;
    }
  }

  /**
   * Checks again, then lands every repository left, in order, with all its changed files. One explicit action of the
   * user; if a later repository fails anyway, the result names which landed and which did not.
   */
  async landAll(sessionId: string, mode: 'apply' | 'commit', message?: string): Promise<LandAllResult> {
    const s = this.active(sessionId);
    const verdict = await this.check(sessionId, mode);
    if (!verdict.ok) throw new RpcError('land_all_blocked', verdict.summary);
    const todo = verdict.repos.filter((r) => !r.alreadyLanded && r.files > 0);
    const landed: LandAllResult['landed'] = [];
    const notLanded: LandAllResult['notLanded'] = [];
    for (const [i, r] of todo.entries()) {
      try {
        const files = (r.position === 0 ? await this.deps.primaryChanges(sessionId) : await this.changes(sessionId, r.position)).map((c) => c.path);
        if (r.position === 0) await this.deps.landPrimary(sessionId, mode, files, message);
        else await this.land(sessionId, r.position, mode, files, message);
        landed.push({ position: r.position, name: r.name });
      } catch (err) {
        notLanded.push({ position: r.position, name: r.name, reason: (err as Error).message });
        for (const rest of todo.slice(i + 1)) notLanded.push({ position: rest.position, name: rest.name, reason: `Not tried, because ${r.name} did not land` });
        break;
      }
    }
    const summary = landAllSummary(landed, notLanded);
    this.deps.repos.audit.append({ workspaceId: s.workspaceId, sessionId, actor: 'user', action: 'session.land.all', detail: { mode, landed: landed.map((r) => r.name), notLanded: notLanded.map((r) => ({ name: r.name, reason: r.reason })) } });
    if (notLanded.length) this.deps.sessions.record(sessionId, { type: 'notice', level: 'warning', text: summary });
    return { landed, notLanded, summary };
  }
}
