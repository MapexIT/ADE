import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { basename, isAbsolute, join, relative } from 'node:path';
import { redactCommand, RpcError, type GitTrustItem, type Session, type Workspace } from '@ade/contracts';
import { gitPlace, gitPrograms, realFolder, setGitGuard, turnOffGitItem, worktreeFolders, type GitGuard, type GitPlace, type UntrustedGitItem } from '@ade/git';
import { remoteFor } from '@ade/remote';
import { isTerminal } from '@ade/session-core';
import type { EventBus } from './bus.ts';
import type { Repositories } from './repositories.ts';

/** What `git()` fails with while something in the repository waits for the user. */
export class GitNotTrustedError extends RpcError {
  constructor(message: string) {
    super('git_not_trusted', message);
  }
}

const same = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
const settingKey = (commonDir: string) => `gitTrust.${createHash('sha256').update(same(commonDir)).digest('hex').slice(0, 24)}`;
/** The repository a workspace's folder had when the user opened it, by the folder's real path. */
const rootKey = (top: string) => `gitTrust.root.${createHash('sha256').update(same(top)).digest('hex').slice(0, 24)}`;

/**
 * CN-13: decides whether ADE may run Git in a folder. The programs a repository's settings and hooks named when ADE
 * first met it are accepted; anything added later waits for the user, because an agent may have added it. Only ids and
 * hashes are kept. Remote workspaces are not checked: their agents run on that computer without a sandbox anyway.
 */
export class GitTrust implements GitGuard {
  private readonly release: () => void;
  /** Repositories where something waits for the user, by their common folder. */
  private readonly waiting = new Map<string, Set<string>>();
  /** Workspaces opened before ADE kept their repository are looked at once, before the first check. */
  private readonly ready: Promise<void>;

  constructor(
    private readonly repos: Repositories,
    private readonly bus: EventBus,
    private readonly userData: string,
    private readonly isIsolated: (session: Session) => boolean,
  ) {
    this.release = setGitGuard(this);
    this.ready = this.rememberRoots().catch(() => undefined);
  }

  /** The repository Git finds now in each workspace opened before ADE kept it, when ADE already knows that repository. */
  private async rememberRoots(): Promise<void> {
    for (const w of this.repos.workspaces.shown()) {
      if (w.remote) continue;
      const place = await gitPlace(w.rootPath);
      if (place && this.repos.settings.get<string | null>(rootKey(place.top), null) === null && this.known(place.commonDir) !== null) this.repos.settings.set(rootKey(place.top), place.commonDir);
    }
  }

  /**
   * The user opened a workspace at `path` (or created one there): the repository Git finds there is the one ADE works
   * with from now on, and what it has when ADE first meets it is accepted.
   */
  async opened(path: string): Promise<void> {
    if (remoteFor(path)) return;
    const place = await gitPlace(path);
    if (!place) return;
    this.repos.settings.set(rootKey(place.top), place.commonDir);
    if (this.known(place.commonDir) !== null) return;
    const { settings, hooks } = await gitPrograms(place, true);
    this.accept(place.commonDir, [...settings, ...hooks].map((i) => i.id));
  }

  /**
   * A workspace's folder must still hold the repository the user opened. An agent working in the checkout could
   * point its `.git` at another repository, or delete it so that Git finds one in a folder above, whose settings ADE
   * would otherwise meet as new and accept.
   */
  private refuseOtherRepository(place: GitPlace, cwd?: string): void {
    const was = this.repos.settings.get<string | null>(rootKey(place.top), null);
    const at = cwd === undefined ? place.top : realFolder(cwd);
    const above = same(at) !== same(place.top) && this.repos.settings.get<string | null>(rootKey(at), null) !== null;
    if (above || (typeof was === 'string' && same(was) !== same(place.commonDir))) {
      throw new GitNotTrustedError(
        "This folder's .git no longer leads to the repository ADE opened here, so ADE does not run Git in it: an agent may have changed or removed it. Put it back, or, if you changed it yourself, open the folder again to work with the repository that is there now.",
      );
    }
  }

  dispose(): void {
    this.release();
  }

  private known(commonDir: string): Set<string> | null {
    const ids = this.repos.settings.get<string[] | null>(settingKey(commonDir), null);
    return Array.isArray(ids) ? new Set(ids) : null;
  }

  private accept(commonDir: string, ids: Iterable<string>): void {
    this.repos.settings.set(settingKey(commonDir), [...new Set([...(this.known(commonDir) ?? []), ...ids])]);
  }

  /**
   * HI-19: a repository that moved keeps what was accepted for it, so nothing added since is taken as known. Called
   * before ADE runs Git in the new folder, whose first look would otherwise accept everything there; the folder becomes
   * the workspace's (`opened`) only once it is known to be the same repository.
   */
  async moved(from: string, to: string): Promise<void> {
    const known = this.known(realFolder(join(from, '.git')));
    const place = await gitPlace(to);
    if (known && place && this.known(place.commonDir) === null) this.accept(place.commonDir, known);
  }

  /**
   * A worktree an agent works in must still be a worktree of a repository ADE knows. One whose `.git` was pointed at,
   * or replaced by, another repository would bring that repository's settings along.
   */
  private refuseSwapped(place: GitPlace): void {
    const own = relative(realFolder(this.userData), place.top);
    if (own.startsWith('..') || isAbsolute(own)) return;
    const session = place.linked ? undefined : this.repos.sessions.inWorktreeNamed(basename(place.top)).find((s) => realFolder(s.worktreePath!) === place.top);
    const swapped = place.linked ? this.known(place.commonDir) === null : !!session && !this.isIsolated(session);
    if (swapped) throw new GitNotTrustedError('The .git of this worktree no longer points at its repository, so ADE does not run Git in it. Discard the session, or put the file back.');
  }

  private async untrusted(place: GitPlace, hooks: boolean): Promise<UntrustedGitItem[]> {
    const known = this.known(place.commonDir);
    // Read before anything is accepted, and with the hooks even when this command runs none: this is the first look.
    const programs = await gitPrograms(place, hooks || known === null);
    const all = [...programs.settings, ...programs.hooks];
    if (known === null) {
      this.accept(place.commonDir, all.map((i) => i.id));
      return [];
    }
    return all.filter((i) => !known.has(i.id) && !programs.checkoutHooks.includes(i.id));
  }

  async check(cwd: string, hooks: boolean): Promise<void> {
    if (remoteFor(cwd)) return;
    const place = await gitPlace(cwd);
    if (!place) return;
    await this.ready;
    this.refuseSwapped(place);
    this.refuseOtherRepository(place, cwd);
    const found = await this.untrusted(place, hooks);
    this.note(place.commonDir, found, hooks);
    if (!found.length) return;
    const names = [...new Set(found.map((i) => i.name))];
    throw new GitNotTrustedError(
      `ADE did not run Git: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''} ${names.length === 1 ? 'was' : 'were'} added to this repository's Git ${found.every((i) => i.kind === 'hook') ? 'hooks' : 'settings'} and can run programs. Look at ${names.length === 1 ? 'it' : 'them'} in the bar at the top first.`,
    );
  }

  async accepted(cwd: string): Promise<void> {
    if (remoteFor(cwd)) return;
    const place = await gitPlace(cwd);
    if (!place) return;
    const { settings, hooks } = await gitPrograms(place, true);
    this.accept(place.commonDir, [...settings, ...hooks].map((i) => i.id));
  }

  /** The bar in the window follows what the checks find. A check without hooks says nothing about hooks. */
  private note(commonDir: string, found: UntrustedGitItem[], hooks: boolean): void {
    const was = this.waiting.get(commonDir) ?? new Set<string>();
    const now = new Set([...found.map((i) => i.id), ...(hooks ? [] : [...was].filter((id) => id.startsWith('hook:')))]);
    if (now.size === was.size && [...now].every((id) => was.has(id))) return;
    if (now.size) this.waiting.set(commonDir, now);
    else this.waiting.delete(commonDir);
    this.bus.emit('gitTrust.changed', {});
  }

  /**
   * The checkout, every worktree of its repository (the Git page acts on any of them) and every open session worktree
   * of a workspace: each may have settings or hooks of its own.
   */
  private async places(workspace: Workspace): Promise<GitPlace[]> {
    const sessions = this.repos.sessions.list(workspace.id).filter((s) => s.worktreePath && !s.inPlace && !isTerminal(s.state) && existsSync(s.worktreePath));
    const checkout = await gitPlace(workspace.rootPath);
    const folders = [workspace.rootPath, ...(checkout ? await worktreeFolders(checkout.commonDir) : []), ...sessions.map((s) => s.worktreePath!)];
    const found = await Promise.all([...new Set(folders.map(realFolder))].map((p) => gitPlace(p)));
    const seen = new Set<string>();
    return found.flatMap((p) => {
      if (!p || seen.has(same(p.top))) return [];
      seen.add(same(p.top));
      try {
        this.refuseSwapped(p);
        this.refuseOtherRepository(p);
        return [p];
      } catch {
        return []; // said by the command that meets it; accepting its settings would not help
      }
    });
  }

  private async items(workspaceId: string): Promise<Map<string, { place: GitPlace; item: UntrustedGitItem }>> {
    const workspace = this.repos.workspaces.get(workspaceId);
    if (!workspace) throw new RpcError('not_found', 'Unknown workspace');
    const out = new Map<string, { place: GitPlace; item: UntrustedGitItem }>();
    if (workspace.remote) return out;
    for (const place of await this.places(workspace)) {
      const found = await this.untrusted(place, true);
      this.note(place.commonDir, [...found, ...[...out.values()].filter((o) => o.place.commonDir === place.commonDir).map((o) => o.item)], true);
      for (const item of found) if (!out.has(`${item.id}\n${item.file}`)) out.set(`${item.id}\n${item.file}`, { place, item });
    }
    return out;
  }

  /** What waits for the user in a workspace. */
  async list(workspaceId: string): Promise<GitTrustItem[]> {
    return [...(await this.items(workspaceId)).values()].map(({ item }) => ({ id: item.id, kind: item.kind, name: item.name, file: item.file, runs: redactCommand(item.runs), canTurnOff: item.canTurnOff }));
  }

  /** The user accepts the listed items, or has them switched off. Anything that appeared since stays waiting. */
  async answer(workspaceId: string, ids: string[], how: 'trust' | 'turn-off'): Promise<GitTrustItem[]> {
    const chosen = [...(await this.items(workspaceId)).values()].filter(({ item }) => ids.includes(item.id));
    for (const { place, item } of chosen) {
      if (how === 'trust') this.accept(place.commonDir, [item.id]);
      else if (item.canTurnOff && existsSync(item.file)) await turnOffGitItem(item);
    }
    this.repos.audit.append({ workspaceId, sessionId: null, actor: 'user', action: how === 'trust' ? 'git.programs.trusted' : 'git.programs.turnedOff', detail: { names: chosen.map(({ item }) => item.name), files: [...new Set(chosen.map(({ item }) => item.file))] } });
    const left = await this.list(workspaceId);
    if (!left.length) this.bus.emit('gitTrust.changed', {});
    return left;
  }
}
