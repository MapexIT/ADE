import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { folderNameProblem, freeFolderName, RpcError, type FolderLook, type NewFolderCheck, type Workspace } from '@ade/contracts';
import { git, GitError, hasCommit, isGitRepo, isThere, newFiles, realFolder, repoRoot, startRepository } from '@ade/git';
import { remoteFor } from '@ade/remote';
import { mkdir, readdir, rmdir, stat } from 'node:fs/promises';
import type { RemoteService } from './remote.ts';
import type { Repositories } from './repositories.ts';
import { notARepository, type WorkspaceService } from './services.ts';

/** A folder on this computer or, under its stand-in path, on a remote one (HI-17). */
interface Place {
  /** The path host code uses. */
  at: string;
  home: string;
  /** The path as that computer's user knows it. */
  shown(path: string): string;
}

const samePath = (a: string, b: string, remote: boolean) => (!remote && process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

const isFolder = (path: string): Promise<boolean> => (remoteFor(path)?.fs.stat(path) ?? stat(path)).then((s) => s.isDirectory(), () => false);
const namesIn = (path: string): Promise<string[]> => (remoteFor(path)?.fs.readdir(path) ?? readdir(path)).catch(() => []);

/**
 * ST-13: any folder as a workspace, as it is, and new folders. A folder that is no Git repository becomes one only
 * after the user said so, and a new folder never takes the place of anything: `mkdir` fails when the name is taken,
 * also when that happened after the check.
 */
export class FolderService {
  constructor(
    private readonly deps: {
      repos: Repositories;
      workspaces: WorkspaceService;
      remote: RemoteService;
      trust: { opened(path: string): Promise<void> };
      homeDir?: string | undefined;
    },
  ) {}

  private async on<T>(host: string | null, path: string, work: (place: Place) => Promise<T>): Promise<T> {
    if (host !== null) return this.deps.remote.at(host, path, (t, at) => work({ at, home: t.toHost(t.info!.home), shown: (p) => t.toRemote(p) }));
    const home = this.deps.homeDir ?? homedir();
    const full = path === '~' ? home : /^~[\\/]/.test(path) ? join(home, path.slice(2)) : path;
    if (!isAbsolute(full)) throw new RpcError('invalid', 'Give the full path of a folder, or start it with ~/ for your home folder.');
    return work({ at: resolve(full), home, shown: (p) => p });
  }

  look(host: string | null, path: string): Promise<FolderLook> {
    return this.on(host, path, (p) => this.lookAt(p));
  }

  private async lookAt({ at, home, shown }: Place): Promise<FolderLook> {
    if (!(await isFolder(at))) throw new RpcError('not_found', `${shown(at)} does not exist, or is not a folder.`);
    await needGit(at);
    // The user chose this folder: the repository in it now is the one meant (CN-13), as when a workspace opens.
    await this.deps.trust.opened(at);
    const look = { path: shown(at), name: basename(at) || shown(at), repository: null, files: 0, privateFiles: [], privateCount: 0, repositories: 0 };
    if (await isGitRepo(at)) {
      // A linked folder's own name differs from its real one: Git says whether the folder is below the top.
      const inside = (await git(['rev-parse', '--show-prefix'], { cwd: at })).trim() !== '';
      const top = inside ? await repoRoot(at) : at;
      const repository = inside ? shown(top) : null;
      if (await hasCommit(top)) return { ...look, state: 'repo', repository };
      const staged = (await git(['ls-files', '-z'], { cwd: top })).split('\0').filter(Boolean).length;
      return { ...look, ...(await this.filesFor(top, true, staged)), state: 'no-commits', repository };
    }
    const why = await notARepository(at);
    if (why.code !== 'not_a_repo') throw why;
    if (await isThere(join(at, '.git'))) throw new RpcError('broken_repo', `${shown(at)} has a .git that Git cannot read as a repository. Repair it, or choose another folder.`);
    // Inside a `.git` folder, or in a bare repository, Git answers but there is no checkout.
    if ((await git(['rev-parse', '--is-inside-work-tree'], { cwd: at }).catch(() => '')).trim() === 'false') {
      throw new RpcError('not_a_repo', `${shown(at)} holds a repository's own data and no files to work on. Choose a clone of it.`);
    }
    if (dirname(at) === at || shown(at) === '/' || samePath(realFolderOf(at), realFolderOf(home), !!remoteFor(at))) {
      throw new RpcError('too_wide', `${shown(at)} is ${shown(at) === '/' || dirname(at) === at ? 'a whole drive' : 'your home folder'}, which should not become one repository. Choose a folder inside it.`);
    }
    return { ...look, ...(await this.filesFor(at, false, 0)), state: 'plain' };
  }

  private async filesFor(folder: string, isRepository: boolean, staged: number): Promise<Pick<FolderLook, 'files' | 'privateFiles' | 'privateCount' | 'repositories'>> {
    const found = await newFiles(folder, isRepository).catch(() => null);
    if (!found) return { files: null, privateFiles: [], privateCount: 0, repositories: 0 };
    return { files: found.files.length + staged, privateFiles: found.privateFiles.slice(0, 10), privateCount: found.privateFiles.length, repositories: found.repositories.length };
  }

  /** The user said yes: the folder becomes a repository with a first commit, and the workspace opens. */
  makeRepository(host: string | null, path: string, commitFiles: boolean): Promise<Workspace> {
    return this.on(host, path, async (p) => {
      const look = await this.lookAt(p);
      if (look.state !== 'repo') await this.start(look.repository ? await repoRoot(p.at) : p.at, commitFiles, p);
      return this.open(host, p, 'workspace.repository-made');
    });
  }

  check(host: string | null, parent: string, name: string): Promise<NewFolderCheck> {
    return this.on(host, parent, (p) => this.checkIn(p, name));
  }

  private async checkIn(p: Place, wanted: string): Promise<NewFolderCheck> {
    const no = (problem: string, suggestion: string | null = null, path: string | null = null): NewFolderCheck => ({ path, problem, suggestion, notes: [] });
    if (!(await isFolder(p.at))) return no(`${p.shown(p.at)} does not exist, or is not a folder. Choose a folder that is there.`);
    const bad = folderNameProblem(wanted);
    if (bad) return no(bad);
    const name = cleanName(wanted);
    const at = join(p.at, name);
    const path = p.shown(at);
    const remembered = this.remembered(at);
    const there = await isThere(at);
    if (there || remembered) {
      const taken = [...(await namesIn(p.at)), name];
      let suggestion = freeFolderName(name, taken);
      while (this.remembered(join(p.at, suggestion))) {
        taken.push(suggestion);
        suggestion = freeFolderName(name, taken);
      }
      if (!there) return no(`ADE keeps the sessions of an earlier workspace that was at ${path}. A new folder there would be taken for it.`, suggestion, path);
      const folder = await isFolder(at);
      return no(folder ? `There is already a folder called "${name}" here. Use another name, or open that folder instead.` : `There is already a file called "${name}" here. Use another name.`, suggestion, path);
    }
    const notes: string[] = [];
    if (await isGitRepo(p.at)) notes.push(`This is inside the repository ${p.shown(await repoRoot(p.at))}. The new folder gets a repository of its own there.`);
    const twin = this.deps.repos.workspaces.shown().find((w) => w.name.toLowerCase() === name.toLowerCase());
    if (twin) notes.push(`Another workspace is called "${twin.name}" too, at ${twin.remote ? `${twin.remote.host}:${twin.remote.path}` : twin.rootPath}.`);
    return { path, problem: null, suggestion: null, notes };
  }

  /** A workspace that was at this path and still has sessions: its folder is gone, its history is not. */
  private remembered(at: string): boolean {
    const remote = !!remoteFor(at);
    const real = realFolderOf(at);
    return this.deps.repos.workspaces.list().some((w) => (samePath(w.rootPath, at, remote) || samePath(w.rootPath, real, remote)) && this.deps.repos.sessions.list(w.id).length > 0);
  }

  create(host: string | null, parent: string, name: string): Promise<Workspace> {
    return this.on(host, parent, async (p) => {
      await needGit(p.at);
      const check = await this.checkIn(p, name);
      if (check.problem) throw new RpcError('name_taken', check.problem);
      const at = join(p.at, cleanName(name));
      const made: Place = { ...p, at };
      const target = remoteFor(at);
      await (target ? target.fs.mkdir(at) : mkdir(at)).catch((err: Error & { code?: string }) => {
        if (err.code === 'EEXIST') throw new RpcError('name_taken', `${p.shown(at)} was made by something else just now. Use another name.`);
        if (err.code === 'EACCES' || err.code === 'EPERM' || err.code === 'EROFS') throw new RpcError('no_access', `You may not make folders in ${p.shown(p.at)}. Choose another place.`);
        throw new RpcError('failed', `${p.shown(at)} could not be made: ${err.message}`);
      });
      try {
        await this.start(at, false, made);
      } catch (err) {
        // Only the folder made here, and only while it is empty.
        await (target ? target.fs.rmdir(at) : rmdir(at)).catch(() => undefined);
        throw err;
      }
      return this.open(host, made, 'workspace.created');
    });
  }

  private async start(at: string, commitFiles: boolean, place: Place): Promise<void> {
    try {
      await startRepository(at, commitFiles);
    } catch (err) {
      const has = async (key: string) => (await git(['config', key], { cwd: at, okCodes: [1] }).catch(() => '')).trim() !== '';
      if (!(await has('user.name')) || !(await has('user.email'))) {
        throw new RpcError(
          'no_identity',
          `Git${remoteFor(at) ? ' on that computer' : ''} does not know your name and email, which every commit needs. Run git config --global user.name "Your Name" and git config --global user.email "you@example.com" in a terminal there, then try again.`,
        );
      }
      throw err instanceof GitError ? new RpcError('git_failed', `${place.shown(at)} could not become a repository. Git said: ${err.stderr.trim() || 'nothing, or it took too long'}`) : err;
    }
  }

  private async open(host: string | null, place: Place, action: string): Promise<Workspace> {
    const ws = host === null ? await this.deps.workspaces.open(place.at) : await this.deps.remote.open(host, place.shown(place.at));
    this.deps.repos.audit.append({ workspaceId: ws.id, sessionId: null, actor: 'user', action, detail: { path: ws.remote?.path ?? ws.rootPath } });
    return ws;
  }
}

const cleanName = (name: string) => name.trim().normalize('NFC');

/** Links resolved on this computer; a remote path stays as it is. */
const realFolderOf = (path: string) => (remoteFor(path) ? path : realFolder(path));

async function needGit(at: string): Promise<void> {
  await git(['--version'], { cwd: at }).catch(() => {
    throw new RpcError('no_git', `Git was not found${remoteFor(at) ? ' on that computer' : ''}. Install it there, then try again.`);
  });
}
