import { isUtf8 } from 'node:buffer';
import { existsSync, realpathSync } from 'node:fs';
import { readFile, readFile as readLocal, readdir, stat, writeFile } from 'node:fs/promises';
import { remoteFor } from '@ade/remote';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { AcpRuntime, UserPath } from '@ade/acp-client';
import { AGENT_LABELS, isDevicePath, isNetworkPath, RpcError, type AgentId, type AgentStatus, type AttachableFiles, type AttachScope, type FileContent, type FileToAttach, type FileEntry, type RunConfig, type Workspace } from '@ade/contracts';
import { git, gitPlace, isGitRepo, repoRoot } from '@ade/git';
import { isLive, isTerminal } from '@ade/session-core';
import { attachableFiles } from './attachable-files.ts';
import type { Repositories } from './repositories.ts';
import type { SessionService } from './session-service.ts';

/** Opening repositories (M1-T05). A folder that is none becomes one first, when the user says so (ST-13, folders.ts). */
export class WorkspaceService {
  constructor(
    private readonly repos: Repositories,
    /**
     * CN-13: the repository a workspace was opened on is the one ADE works with there, and what the user accepted for
     * it goes with it when it moves.
     */
    private readonly trust: { opened(path: string): Promise<void>; moved(from: string, to: string): Promise<void> } = { opened: () => Promise.resolve(), moved: () => Promise.resolve() },
  ) {}

  async list(): Promise<Workspace[]> {
    return Promise.all(
      this.repos.workspaces.shown().map(async (w) => {
        const there = w.remote || (await stat(w.rootPath).then(() => true, () => false));
        return there ? w : { ...w, missing: true };
      }),
    );
  }

  /**
   * HI-19: the folder of a workspace was moved. The new place must be the same repository, which its sessions' base
   * commits tell; `git worktree repair` then points the sessions' worktrees and the repository at each other again.
   */
  async relocate(workspaceId: string, path: string): Promise<Workspace> {
    const ws = this.repos.workspaces.get(workspaceId);
    if (!ws || ws.remote) throw new RpcError('not_found', 'Unknown workspace');
    if (existsSync(ws.rootPath)) throw new RpcError('not_missing', 'The folder of this workspace is still there.');
    if (!isAbsolute(path) || !existsSync(path)) throw new RpcError('not_found', 'That folder does not exist.');
    const sessions = this.repos.sessions.list(workspaceId);
    // Before any Git runs there: only what was accepted for the repository counts as known in the new folder.
    await this.trust.moved(ws.rootPath, path);
    if (!(await isGitRepo(path))) throw await notARepository(path);
    const root = await repoRoot(path);
    const other = this.repos.workspaces.byRoot(root);
    if (other && other.id !== ws.id && this.repos.sessions.list(other.id).length) {
      throw new RpcError('already_open', `"${other.name}" is already open from that folder and has sessions of its own.`);
    }
    const bases = [...new Set(sessions.flatMap((s) => (s.baseCommit ? [s.baseCommit] : [])))].slice(0, 20);
    const known = await Promise.all(bases.map((b) => git(['cat-file', '-e', `${b}^{commit}`], { cwd: root }).then(() => true, () => false)));
    if (bases.length && !known.includes(true)) throw new RpcError('other_repository', `That folder is another repository: it has none of the commits the sessions of "${ws.name}" started from.`);
    const worktrees = sessions.filter((s) => !isTerminal(s.state) && !s.inPlace && s.worktreePath && existsSync(s.worktreePath)).map((s) => s.worktreePath!);
    if (worktrees.length) {
      // The repository that moved still has the records of the sessions' worktrees; a copy or a fresh clone does not.
      const place = await gitPlace(root);
      const names = await Promise.all(worktrees.map(async (w) => /^gitdir:\s*(.+?)\s*$/m.exec(await readFile(join(w, '.git'), 'utf8').catch(() => ''))?.[1]));
      if (!place || names.some((n) => !n || !existsSync(join(place.commonDir, 'worktrees', basename(n))))) {
        throw new RpcError('other_repository', 'That folder is another copy of the repository, not the one that moved.');
      }
      await git(['worktree', 'repair', ...worktrees], { cwd: root }).catch((err: { stderr?: unknown }) => {
        const why = typeof err.stderr === 'string' ? err.stderr.trim().split(/\r?\n/)[0] : '';
        throw new RpcError('repair_failed', `Git could not point the sessions' worktrees at the moved repository${why ? `: ${why}` : ''}. The workspace still has its old folder.`);
      });
    }
    await this.trust.opened(root);
    const updated = this.repos.workspaces.relocate(ws.id, root, workspaceName(root));
    for (const s of sessions) if (s.inPlace && s.worktreePath === ws.rootPath) this.repos.sessions.update(s.id, { worktreePath: root });
    this.repos.audit.append({ workspaceId, sessionId: null, actor: 'user', action: 'workspace.relocated', detail: { from: ws.rootPath, to: root } });
    return updated;
  }

  /** HI-19: off the list. Sessions, worktrees and the folder stay as they are. */
  remove(workspaceId: string): void {
    const ws = this.repos.workspaces.get(workspaceId);
    if (!ws) throw new RpcError('not_found', 'Unknown workspace');
    const busy = this.repos.sessions.list(workspaceId).filter((s) => isLive(s.state) || s.state === 'queued');
    if (busy.length) throw new RpcError('busy', `${busy.length === 1 ? 'A session is' : `${busy.length} sessions are`} still running in "${ws.name}". Let ${busy.length === 1 ? 'it' : 'them'} finish or cancel ${busy.length === 1 ? 'it' : 'them'} first.`);
    const runs = this.repos.workflowRuns.inStatuses(['running', 'waiting-gate', 'paused']).filter((r) => r.workspaceId === workspaceId).length;
    if (runs) throw new RpcError('busy', `${runs === 1 ? 'A workflow run is' : `${runs} workflow runs are`} not finished in "${ws.name}". Let ${runs === 1 ? 'it' : 'them'} finish or cancel ${runs === 1 ? 'it' : 'them'} first.`);
    const watches = this.repos.workspaces.sentinelWatches(workspaceId);
    if (watches) throw new RpcError('busy', `The Sentinel watches ${watches === 1 ? 'an item' : `${watches} items`} from "${ws.name}". Stop watching ${watches === 1 ? 'it' : 'them'} in the Sentinel first.`);
    this.repos.workspaces.remove(workspaceId);
    this.repos.audit.append({ workspaceId, sessionId: null, actor: 'user', action: 'workspace.removed', detail: { path: ws.rootPath } });
  }

  async open(path: string): Promise<Workspace> {
    if (!isAbsolute(path) || !existsSync(path)) throw new RpcError('not_found', 'That folder does not exist.');
    await this.trust.opened(path);
    if (!(await isGitRepo(path))) throw await notARepository(path);
    const root = await repoRoot(path);
    const ws = this.repos.workspaces.upsert(root, workspaceName(root));
    this.repos.settings.set('lastWorkspaceId', ws.id);
    return ws;
  }
}

/**
 * The name a workspace is shown by: its folder's name, or the whole path for a repository at the top of a drive
 * (`S:\`, a `subst` drive many Windows users map to a deep project folder), whose folder name is empty. Pure.
 */
export const workspaceName = (root: string): string => basename(root) || root;

/**
 * Why a folder cannot be opened when Git does not see a repository there. Git refuses a repository another user owns
 * (a second drive, a network share, a folder an administrator made) with "dubious ownership"; telling the user to
 * choose a Git repository then sends them away from the one they chose. ADE never changes Git's settings itself.
 */
export async function notARepository(path: string): Promise<RpcError> {
  const stderr = await git(['rev-parse', '--is-inside-work-tree'], { cwd: path }).then(
    () => '',
    (err: { stderr?: unknown }) => (typeof err.stderr === 'string' ? err.stderr : ''),
  );
  if (/dubious ownership/i.test(stderr)) {
    // Git names the repository's top folder, which is what safe.directory needs (the chosen folder may be inside it).
    const top = /repository at '([^'\n]+)'/.exec(stderr)?.[1] ?? path.replace(/\\/g, '/');
    return new RpcError(
      'not_trusted',
      `Git does not trust this repository because another user owns its folder. If you trust it, run git config --global --add safe.directory "${top}" in a terminal, then open it again.`,
    );
  }
  return new RpcError('not_a_repo', 'ADE works on Git repositories. Choose a folder that contains one.');
}

/** Agent detection and health (ST-01). Capabilities are read from `initialize` when a session starts. */
export class AgentService {
  private cache: AgentStatus[] | null = null;
  private readonly needsSignIn = new Set<AgentId>();

  constructor(
    private readonly runtimes: Map<AgentId, AcpRuntime>,
    /** Finds the folders the user's CLIs are in; asked again on Check again. */
    private readonly userPath: Pick<UserPath, 'ready'> | null = null,
  ) {}

  /** What the last start of an agent said about its sign-in. True when that changed. */
  setNeedsSignIn(id: AgentId, needed: boolean): boolean {
    if (this.needsSignIn.has(id) === needed) return false;
    if (needed) this.needsSignIn.add(id);
    else this.needsSignIn.delete(id);
    this.cache = null;
    return true;
  }

  async status(refresh: boolean): Promise<AgentStatus[]> {
    if (this.cache && !refresh) return this.cache;
    // The user may have signed in since, which only a start can tell: Check again offers the agent again.
    if (refresh) this.needsSignIn.clear();
    await this.userPath?.ready(refresh);
    const out: AgentStatus[] = [];
    for (const rt of this.runtimes.values()) {
      const [install, launch] = await Promise.all([rt.detect(), rt.launchable()]);
      out.push({
        id: rt.id,
        label: AGENT_LABELS[rt.id],
        health: !launch.ok ? 'not-installed' : this.needsSignIn.has(rt.id) ? 'needs-sign-in' : 'ready',
        path: install?.path ?? null,
        version: install?.version ?? null,
        reason: launch.ok ? null : launch.reason,
        fullAccessWithoutSandbox: rt.fullAccessWithoutSandbox,
      });
    }
    this.cache = out;
    return out;
  }
}

/** HI-17: the file system a path is on (this machine, or a remote one over its connection). */
const fsOf = (path: string): { stat(p: string): Promise<{ size: number; mtimeMs: number; isFile(): boolean }>; readFile(p: string): Promise<Buffer>; writeFile(p: string, data: string): Promise<void> } =>
  remoteFor(path)?.fs ?? { stat, readFile: (p: string) => readFile(p), writeFile: (p: string, data: string) => writeFile(p, data) };

const SKIP_DIRS = new Set(['.git', 'node_modules', 'bin', 'obj', 'dist', 'out', '.venv', 'target']);
const MAX_FILES = 20_000;
const MAX_READ = 5 * 1024 * 1024;
/** ST-03: typing after an `@` asks again and again; walking ignored folders once per this long is enough. */
const ATTACHABLE_KEPT_MS = 10_000;
const PICTURES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

/** ED-01: whether the editor can round-trip a file: valid UTF-8 with no NUL byte. Anything else would be corrupted by a save. */
export const isUtf8Text = (buf: Buffer): boolean => !buf.includes(0) && isUtf8(buf);

/** File tree, read and write for the editor (ED-01) with external-change detection and RV-06 attribution. */
/**
 * Whether a `path.relative` result stays inside its root. Only a `..` segment leaves it: a file or folder whose name
 * merely starts with two dots (`..env`, `...`) is inside.
 */
export const insideRoot = (rel: string): boolean => rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith('../'));

export class FileService {
  constructor(
    private readonly repos: Repositories,
    private readonly sessions: SessionService,
  ) {}

  /** Allowed roots: workspace checkouts and session worktrees. Nothing outside them is readable or writable. */
  assertAllowed(path: string) {
    const roots = [
      ...this.repos.workspaces.list().map((w) => w.rootPath),
      ...this.repos.workspaces.list().flatMap((w) => this.repos.sessions.list(w.id).map((s) => s.worktreePath).filter((p): p is string => !!p)),
    ];
    // Hunt 7: a UNC or device path is refused before realpath, which would contact the server and offer it the user's
    // credentials. Only a workspace that is itself on a network share makes such paths possible.
    if (isNetworkPath(path, process.platform) && (isDevicePath(path, process.platform) || !roots.some((r) => isNetworkPath(r, process.platform)))) throw new RpcError('forbidden', 'That path is outside every workspace and worktree.');
    const full = resolve(path);
    // Compare real paths so Windows short (8.3) names and symlinks cannot slip past the check.
    const real = (p: string): string => {
      // HI-17: a remote stand-in path is never on this disk; it is compared as it is.
      if (remoteFor(p)) return p;
      try {
        return realpathSync.native(p);
      } catch {
        const parent = dirname(p);
        return parent === p ? p : join(real(parent), basename(p));
      }
    };
    const fullReal = real(full);
    const ok = roots.some((r) => {
      return insideRoot(relative(real(resolve(r)), fullReal));
    });
    if (!ok) throw new RpcError('forbidden', 'That path is outside every workspace and worktree.');
    return full;
  }

  /** The deepest workspace or worktree folder that holds `path` (ED-03 starts language servers there). */
  rootOf(path: string): string {
    const full = this.assertAllowed(path);
    const roots = [
      ...this.repos.workspaces.list().map((w) => w.rootPath),
      ...this.repos.workspaces.list().flatMap((w) => this.repos.sessions.list(w.id).map((s) => s.worktreePath).filter((p): p is string => !!p)),
    ].map((r) => resolve(r));
    const holders = roots.filter((r) => {
      return insideRoot(relative(r, full));
    });
    return holders.sort((a, b) => b.length - a.length)[0] ?? dirname(full);
  }

  async list(root: string): Promise<FileEntry[]> {
    const base = this.assertAllowed(root);
    if (!remoteFor(base) && !existsSync(base)) return []; // HI-19: the bar at the top says that the folder is gone
    let files: string[];
    if (await isGitRepo(base)) {
      const out = await git(['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: base });
      files = out.split('\0').filter(Boolean).slice(0, MAX_FILES);
    } else {
      files = [];
      const remote = remoteFor(base);
      const walk = async (dir: string) => {
        for (const e of remote ? await remote.fs.readdirTypes(dir) : await readdir(dir, { withFileTypes: true })) {
          if (files.length >= MAX_FILES) return;
          if (e.isDirectory()) {
            if (!SKIP_DIRS.has(e.name)) await walk(join(dir, e.name));
          } else files.push(relative(base, join(dir, e.name)).split(sep).join('/'));
        }
      };
      await walk(base);
    }
    const dirs = new Set<string>();
    for (const f of files) {
      const parts = f.split('/');
      for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
    }
    return [
      ...[...dirs].sort().map((d) => ({ path: d, name: d.split('/').pop()!, isDir: true })),
      ...files.sort().map((f) => ({ path: f, name: f.split('/').pop()!, isDir: false })),
    ];
  }

  private readonly attachableLists = new Map<string, { at: number; list: Promise<AttachableFiles> }>();

  /** ST-03: the files `@` and Attach file offer in a session. */
  attachable(sessionId: string, scope: AttachScope): Promise<AttachableFiles> {
    const session = this.repos.sessions.get(sessionId);
    if (!session?.worktreePath) return Promise.resolve({ files: [], checkout: [], truncated: false });
    const now = Date.now();
    for (const [key, kept] of this.attachableLists) if (now - kept.at > ATTACHABLE_KEPT_MS) this.attachableLists.delete(key);
    const key = `${scope} ${session.worktreePath}`;
    const kept = this.attachableLists.get(key);
    if (kept) return kept.list;
    const list = attachableFiles(session.worktreePath, this.repos.workspaces.get(session.workspaceId)?.rootPath ?? null, scope);
    this.attachableLists.set(key, { at: now, list });
    list.catch(() => this.attachableLists.delete(key));
    return list;
  }

  /**
   * ST-03: a file made ready to send. Text goes as it is and a picture as a picture; anything else, or a file that is
   * too large, goes as the place where the agent can open it itself.
   */
  async attachment(path: string, pictures: boolean): Promise<FileToAttach> {
    const full = this.assertAllowed(path);
    const fs = fsOf(full);
    const info = await fs.stat(full);
    if (!info.isFile()) throw new RpcError('not_file', 'That is not a regular file, so ADE does not attach it.');
    const place = remoteFor(full)?.toRemote(full) ?? full;
    const onlyPlace = (why: string): FileToAttach => ({ type: 'text', text: `${why}, so its contents are not included here. The file is at: ${place}` });
    if (info.size > MAX_READ) return onlyPlace('This file is larger than 5 MB');
    const buf = await fs.readFile(full);
    const mimeType = PICTURES[extname(full).slice(1).toLowerCase()];
    if (mimeType && pictures) return { type: 'image', data: buf.toString('base64'), mimeType };
    return isUtf8Text(buf) ? { type: 'text', text: buf.toString('utf8') } : onlyPlace('This file is not text');
  }

  /** SM-12: an image inside a workspace or worktree, as a data URL (the renderer's CSP allows data: images). */
  async readImage(path: string): Promise<{ dataUrl: string }> {
    const full = this.assertAllowed(path);
    const ext = extname(full).slice(1).toLowerCase();
    const mime = ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' } as Record<string, string>)[ext];
    if (!mime) throw new RpcError('not_image', 'That file is not an image ADE shows.');
    const fs = fsOf(full);
    const info = await fs.stat(full);
    if (info.size > 5 * 1024 * 1024) throw new RpcError('too_large', 'The image is larger than 5 MB.');
    return { dataUrl: `data:${mime};base64,${(await fs.readFile(full)).toString('base64')}` };
  }

  async read(path: string): Promise<FileContent> {
    const full = this.assertAllowed(path);
    const fs = fsOf(full);
    const info = await fs.stat(full);
    // Hunt 7: a FIFO or a device would block the read for ever (a folder has nothing to show as text).
    if (!info.isFile()) throw new RpcError('not_file', 'That is not a regular file, so ADE does not open it.');
    if (info.size > MAX_READ) throw new RpcError('too_large', 'The file is too large to open in ADE.');
    const buf = await fs.readFile(full);
    return { path: full, content: buf.toString('utf8'), mtimeMs: info.mtimeMs, ...(isUtf8Text(buf) ? {} : { notText: true }) };
  }

  async write(path: string, content: string, expectedMtimeMs: number | null, sessionId?: string) {
    const full = this.assertAllowed(path);
    const fs = fsOf(full);
    const current = await fs.stat(full).catch(() => null);
    // Deleted or renamed since it was opened: writing would bring the old file back.
    if (!current && expectedMtimeMs !== null) return { ok: false as const, conflict: true as const };
    if (current && expectedMtimeMs !== null && Math.abs(current.mtimeMs - expectedMtimeMs) > 1) return { ok: false as const, conflict: true as const };
    // The editor opens such a file read-only; this guards against any other caller writing text over it.
    if (current && !isUtf8Text(await fs.readFile(full))) throw new RpcError('not_text', 'This file is not UTF-8 text, so ADE does not save over it.');
    await fs.writeFile(full, content);
    const info = await fs.stat(full);
    if (sessionId) {
      const s = this.repos.sessions.get(sessionId);
      // RV-06: edits made while the agent is idle are attributed to the user.
      if (s?.worktreePath && !this.sessions.hasActiveTurn(sessionId)) {
        const rel = relative(s.worktreePath, full).split(sep).join('/');
        this.repos.audit.append({ workspaceId: s.workspaceId, sessionId, actor: 'user', action: 'user.edit', detail: { path: rel } });
        this.sessions.record(sessionId, { type: 'notice', level: 'info', text: `You edited ${rel}.` });
      }
    }
    return { ok: true as const, mtimeMs: info.mtimeMs };
  }
}

type DetectedConfig = Omit<RunConfig, 'id' | 'workspaceId' | 'source'>;

/** CR-01: run, test and build commands detected from project manifests. */
export async function detectRunConfigs(root: string): Promise<DetectedConfig[]> {
  const out: DetectedConfig[] = [];
  // HI-17: a remote workspace's manifests are read on the remote machine (its top folder listed once).
  const remote = remoteFor(root);
  const rootEntries = remote ? new Set(await remote.fs.readdir(root).catch(() => [] as string[])) : null;
  const has = (f: string) => (rootEntries ? rootEntries.has(f) : existsSync(join(root, f)));
  const readFile = (file: string, _enc: 'utf8') => (remote ? remote.fs.readFile(file, 'utf8') : readLocal(file, 'utf8'));
  if (has('package.json')) {
    try {
      const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
      const pm = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : has('bun.lockb') || has('bun.lock') ? 'bun' : 'npm';
      for (const name of Object.keys(pkg.scripts ?? {})) out.push({ name: `${pm} ${name}`, command: [pm, 'run', name], cwd: '.' });
    } catch {
      // invalid package.json
    }
  }
  const entries = rootEntries ? [...rootEntries] : await readdir(root).catch(() => [] as string[]);
  const dotnet = entries.find((e) => e.endsWith('.sln') || e.endsWith('.slnx')) ?? entries.find((e) => e.endsWith('.csproj'));
  if (dotnet) {
    out.push({ name: 'dotnet build', command: ['dotnet', 'build', dotnet], cwd: '.' });
    out.push({ name: 'dotnet test', command: ['dotnet', 'test', dotnet], cwd: '.' });
    if (dotnet.endsWith('.csproj')) out.push({ name: 'dotnet run', command: ['dotnet', 'run', '--project', dotnet], cwd: '.' });
  }
  if (has('Makefile')) {
    const text = await readFile(join(root, 'Makefile'), 'utf8').catch(() => '');
    for (const m of text.matchAll(/^([A-Za-z0-9][\w.-]*):(?!=)/gm)) {
      if (m[1] && !m[1].startsWith('.')) out.push({ name: `make ${m[1]}`, command: ['make', m[1]], cwd: '.' });
    }
  }
  if (has('pyproject.toml') || has('pytest.ini') || has('setup.py')) out.push({ name: 'pytest', command: ['python', '-m', 'pytest'], cwd: '.' });
  if (has('Cargo.toml')) {
    out.push({ name: 'cargo build', command: ['cargo', 'build'], cwd: '.' });
    out.push({ name: 'cargo test', command: ['cargo', 'test'], cwd: '.' });
  }
  if (has('go.mod')) out.push({ name: 'go test', command: ['go', 'test', './...'], cwd: '.' });
  return out;
}
