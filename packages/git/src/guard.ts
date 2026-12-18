import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { readdir, readFile, rename, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

/**
 * CN-13: Git runs programs named in a repository's own settings (filters, a credential helper, an SSH command) and in
 * its hooks. An agent that can write there would have ADE, outside the sandbox, run what it wrote. So ADE remembers
 * which of them were there before an agent worked in the repository, and runs Git only while nothing new was added.
 */

/** A setting that can run a program, or a hook, that the user has not accepted. */
export interface UntrustedGitItem {
  /** What it is and a hash of its value or content; the value itself is never kept, since it may hold a secret. */
  id: string;
  kind: 'setting' | 'hook';
  /** The setting's key (`filter.x.clean`) or the hook's name (`pre-commit`). */
  name: string;
  /** The file it is in. */
  file: string;
  /** What it runs: the setting's value, or the start of the hook. To show only; mask secrets first. */
  runs: string;
  /** False for a hook that is a file of the project: switching it off would change the work itself. */
  canTurnOff: boolean;
}

export interface GitPlace {
  /** The folder that holds `.git`. */
  top: string;
  gitDir: string;
  commonDir: string;
  /** `.git` is a file that points at the repository (a linked worktree). */
  linked: boolean;
}

const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 32);
/**
 * The folder's real path (links resolved, the case and long name Windows has for it). For a path that is gone, the real
 * path of the nearest folder above it that is there, with the rest as written.
 */
export const realFolder = (p: string): string => {
  const full = resolve(p);
  try {
    return realpathSync.native(full);
  } catch {
    const parent = dirname(full);
    return parent === full ? full : join(realFolder(parent), basename(full));
  }
};
/**
 * Whether two paths are the same folder: compared by their real paths (links, short names and case resolved as the
 * system has them), and without case on Windows.
 */
export const samePath = (a: string, b: string): boolean => {
  const [x, y] = [realFolder(a), realFolder(b)];
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
};
/** Whether `path` is `folder` or inside it, by real paths and without case on Windows. */
export const insideFolder = (path: string, folder: string): boolean => {
  const [p, f] = [realFolder(path), realFolder(folder)].map((x) => (process.platform === 'win32' ? x.toLowerCase() : x)) as [string, string];
  const r = relative(f, p);
  return r === '' || (!r.startsWith('..') && !isAbsolute(r));
};
const text = (p: string) => readFile(p, 'utf8').catch(() => null);

/** Where Git would find its repository from `cwd`, read without running Git. Null outside a repository. */
export async function gitPlace(cwd: string): Promise<GitPlace | null> {
  for (let top = resolve(cwd); ; top = dirname(top)) {
    const dotGit = join(top, '.git');
    const s = await stat(dotGit).catch(() => null);
    if (s) {
      let gitDir = dotGit;
      if (s.isFile()) {
        const to = /^gitdir:\s*(.+?)\s*$/m.exec((await text(dotGit)) ?? '')?.[1];
        if (!to) return null;
        gitDir = resolve(top, to);
      }
      const common = (await text(join(gitDir, 'commondir')))?.trim();
      return { top: realFolder(top), gitDir: realFolder(gitDir), commonDir: realFolder(common ? resolve(gitDir, common) : gitDir), linked: s.isFile() };
    }
    // A bare repository: the folder is the repository itself.
    if (existsSync(join(top, 'HEAD')) && existsSync(join(top, 'config')) && existsSync(join(top, 'objects'))) return { top: realFolder(top), gitDir: realFolder(top), commonDir: realFolder(top), linked: false };
    if (dirname(top) === top) return null;
  }
}

/**
 * The folders of every worktree of the repository whose common folder is `commonDir`, the main one first, read from
 * the repository's own records without running Git (as `git worktree list` would give them). Only those still there.
 */
export async function worktreeFolders(commonDir: string): Promise<string[]> {
  const out: string[] = [];
  if (basename(commonDir) === '.git') out.push(dirname(commonDir));
  for (const e of await readdir(join(commonDir, 'worktrees'), { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory()) continue;
    const to = (await text(join(commonDir, 'worktrees', e.name, 'gitdir')))?.trim();
    if (to && existsSync(to)) out.push(dirname(resolve(commonDir, 'worktrees', e.name, to)));
  }
  return [...new Set(out.map(realFolder))];
}

/** Settings whose value Git runs, or that make it read more settings or write somewhere else. Keys are lower case but for the middle part. */
const RUNS: RegExp[] = [
  /^core\.(sshcommand|editor|pager|askpass|hookspath|gitproxy|alternaterefscommand|worktree)$/i,
  /^filter\..+\.(clean|smudge|process)$/i,
  /^diff\.external$/i,
  /^diff\..+\.(command|textconv)$/i,
  /^merge\..+\.driver$/i,
  /^(mergetool|difftool|browser|man)\..+\.(cmd|path)$/i,
  /^gpg\.(.+\.)?(program|defaultkeycommand)$/i,
  /^credential\.(.+\.)?helper$/i,
  /^(alias|pager|protocol|hook|guitool)\..+$/i,
  /^sequence\.editor$/i,
  /^interactive\.difffilter$/i,
  /^remote\..+\.(uploadpack|receivepack|vcs)$/i,
  /^url\..+\.(insteadof|pushinsteadof)$/i,
  /^trailer\..+\.(command|cmd)$/i,
  /^tar\..+\.command$/i,
  /^lfs\.(customtransfer|extension)\..+$/i,
  /^lfs\..*standalonetransferagent$/i,
  /^include\.path$/i,
  /^includeif\..+\.path$/i,
];

/** Whether a setting in a repository can make Git run something. Pure. */
export function runsProgram(key: string, value: string): boolean {
  // A yes or no turns Git's own watcher on or off; anything else names a program Git runs on every status.
  if (/^core\.fsmonitor$/i.test(key)) return !/^(true|false|yes|no|on|off|1|0|)$/i.test(value.trim());
  if (/^submodule\..+\.update$/i.test(key)) return value.trim().startsWith('!');
  if (/^remote\..+\.(url|pushurl)$/i.test(key)) return /^(-|[a-z0-9]+::)/i.test(value.trim());
  return RUNS.some((re) => re.test(key));
}

export interface ConfigEntry {
  scope: string;
  file: string;
  key: string;
  value: string;
}

/** Entries from `git config --list --show-scope --show-origin -z`. Pure. */
export function parseConfigList(out: string, cwd: string): ConfigEntry[] {
  const parts = out.split('\0');
  const entries: ConfigEntry[] = [];
  for (let i = 0; i + 2 < parts.length; i += 3) {
    const pair = parts[i + 2]!;
    const nl = pair.indexOf('\n');
    const origin = parts[i + 1]!;
    entries.push({
      scope: parts[i]!,
      file: origin.startsWith('file:') ? resolve(cwd, origin.slice(5)) : '',
      key: nl < 0 ? pair : pair.slice(0, nl),
      value: nl < 0 ? '' : pair.slice(nl + 1),
    });
  }
  return entries;
}

/** Git itself, without a guard. Listing and unsetting settings runs no program of the repository. */
function plainGit(args: string[], cwd: string): Promise<{ ok: boolean; stdout: string }> {
  return new Promise((done) => {
    execFile('git', args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => done({ ok: !err, stdout }));
  });
}

interface Settings {
  items: UntrustedGitItem[];
  /** `core.hooksPath` as Git will use it, and whether the repository or the user set it. */
  hooksPath: { value: string; own: boolean } | null;
  files: string[];
}

const inside = (path: string, folder: string) => {
  const r = relative(folder, path);
  return r === '' || (!r.startsWith('..') && !isAbsolute(r));
};

/** A listing is used again while the files it came from are the same, and at most this long (the user's own settings can change too). */
const CACHE_MS = 60_000;
const cache = new Map<string, { key: string; at: number; settings: Promise<Settings> }>();

async function stamp(files: string[]): Promise<string> {
  return hash((await Promise.all(files.map(async (f) => `${f}\n${(await text(f)) ?? ''}`))).join('\0'));
}

async function readSettings(place: GitPlace): Promise<Settings> {
  const r = await plainGit(['config', '--list', '--includes', '--show-scope', '--show-origin', '-z'], place.top);
  // A repository whose settings Git cannot read gives the same error to the command that follows.
  const entries = r.ok ? parseConfigList(r.stdout, place.top) : [];
  const own = entries.filter((e) => e.scope === 'local' || e.scope === 'worktree');
  const hooks = entries.filter((e) => e.key.toLowerCase() === 'core.hookspath').at(-1);
  return {
    items: own.flatMap((e) => (runsProgram(e.key, e.value) ? [{ id: `setting:${e.key}:${hash(e.value)}`, kind: 'setting' as const, name: e.key, file: e.file, runs: e.value.slice(0, 500), canTurnOff: inside(realFolder(e.file), place.commonDir) }] : [])),
    hooksPath: hooks ? { value: hooks.value, own: own.includes(hooks) } : null,
    files: [...new Set(own.map((e) => e.file).filter(Boolean))],
  };
}

async function settingsOf(place: GitPlace): Promise<Settings> {
  const base = [join(place.commonDir, 'config'), join(place.gitDir, 'config.worktree'), join(place.gitDir, 'HEAD')];
  const was = cache.get(place.gitDir);
  if (was && Date.now() - was.at < CACHE_MS) {
    const settings = await was.settings;
    if ((await stamp([...base, ...settings.files])) === was.key) return settings;
  }
  // Stamped before and after: a file that changes while Git reads it is read again by the next call.
  const before = await stamp(base);
  const settings = readSettings(place);
  const { files } = await settings;
  const key = await stamp([...base, ...files]);
  if ((await stamp(base)) === before) cache.set(place.gitDir, { key, at: Date.now(), settings });
  return settings;
}

const isHook = (name: string) => !/\.(sample|ade-off(-\d+)?|md|gitignore)$/i.test(name) && !name.startsWith('.');

/** The hooks in one folder. husky keeps the scripts it calls next to its own `_` folder, so those count as well. */
/** The start of a script without its `#!` line; a compiled hook has nothing to read. */
const firstLines = (text: string): string =>
  text.includes('\0') ? '' : text.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('#!')).slice(0, 4).join('\n').slice(0, 500);

async function hooksIn(folder: string, canTurnOff: boolean): Promise<UntrustedGitItem[]> {
  const folders = basename(folder) === '_' ? [folder, dirname(folder)] : [folder];
  const out: UntrustedGitItem[] = [];
  for (const f of folders) {
    for (const e of await readdir(f, { withFileTypes: true }).catch(() => [])) {
      if (e.isDirectory() || !isHook(e.name)) continue;
      const content = await readFile(join(f, e.name)).catch(() => null);
      // Git may have written the same hook with other line endings in another worktree.
      if (content) out.push({ id: `hook:${e.name}:${hash(content.toString('latin1').replace(/\r\n/g, '\n'))}`, kind: 'hook', name: e.name, file: join(f, e.name), runs: firstLines(content.toString('utf8')), canTurnOff });
    }
  }
  return out;
}

export interface GitPrograms {
  settings: UntrustedGitItem[];
  hooks: UntrustedGitItem[];
  /** Hook contents the user's own checkout has: agents do not write there, so a worktree may have the same ones. */
  checkoutHooks: string[];
}

/**
 * The repositories of submodules, kept under `modules` of the repository (and of a linked worktree's own folder), with
 * the submodules of submodules. Git reads their settings when it looks into a submodule, for `git status` too.
 */
async function submoduleDirs(place: GitPlace): Promise<string[]> {
  const out: string[] = [];
  const walk = async (folder: string, depth: number): Promise<void> => {
    if (depth > 12 || out.length >= 500) return;
    for (const e of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
      if (!e.isDirectory()) continue;
      const dir = join(folder, e.name);
      // A submodule's name may hold slashes, so a folder without a repository may be part of a name.
      if (existsSync(join(dir, 'HEAD')) && existsSync(join(dir, 'config'))) {
        out.push(dir);
        await walk(join(dir, 'modules'), depth + 1);
      } else await walk(dir, depth + 1);
    }
  };
  for (const root of new Set([join(place.commonDir, 'modules'), join(place.gitDir, 'modules')])) await walk(root, 0);
  return out;
}

/** What the settings files and hooks of submodules' repositories can run. Read each time: a new submodule adds files. */
async function submodulePrograms(place: GitPlace, withHooks: boolean): Promise<{ settings: UntrustedGitItem[]; hooks: UntrustedGitItem[] }> {
  const settings: UntrustedGitItem[] = [];
  const hooks: UntrustedGitItem[] = [];
  for (const dir of await submoduleDirs(place)) {
    for (const file of [join(dir, 'config'), join(dir, 'config.worktree')]) {
      if (!existsSync(file)) continue;
      const r = await plainGit(['config', '--file', file, '--list', '-z'], place.top);
      for (const pair of r.ok ? r.stdout.split('\0') : []) {
        if (!pair) continue;
        const nl = pair.indexOf('\n');
        const key = nl < 0 ? pair : pair.slice(0, nl);
        const value = nl < 0 ? '' : pair.slice(nl + 1);
        // Git writes `core.worktree` into every submodule's settings itself; ADE does not go on into submodules.
        if (key.toLowerCase() !== 'core.worktree' && runsProgram(key, value)) settings.push({ id: `setting:${key}:${hash(value)}`, kind: 'setting', name: key, file, runs: value.slice(0, 500), canTurnOff: true });
      }
    }
    if (withHooks) hooks.push(...(await hooksIn(join(dir, 'hooks'), true)));
  }
  return { settings, hooks };
}

/** Every setting and hook of the repository at `place`, and of its submodules' repositories, that can run a program. */
export async function gitPrograms(place: GitPlace, withHooks: boolean): Promise<GitPrograms> {
  const [own, subs] = await Promise.all([ownPrograms(place, withHooks), submodulePrograms(place, withHooks)]);
  return { settings: [...own.settings, ...subs.settings], hooks: [...own.hooks, ...subs.hooks], checkoutHooks: own.checkoutHooks };
}

async function ownPrograms(place: GitPlace, withHooks: boolean): Promise<GitPrograms> {
  const { items, hooksPath } = await settingsOf(place);
  if (!withHooks) return { settings: items, hooks: [], checkoutHooks: [] };
  const value = hooksPath?.value;
  if (!value) return { settings: items, hooks: await hooksIn(join(place.commonDir, 'hooks'), true), checkoutHooks: [] };
  // A folder the user named for every repository, outside this one, is theirs.
  if (isAbsolute(value) || value.startsWith('~')) return { settings: items, hooks: hooksPath.own && isAbsolute(value) ? await hooksIn(value, inside(realFolder(value), place.commonDir)) : [], checkoutHooks: [] };
  const hooks = await hooksIn(join(place.top, value), false);
  const checkout = basename(place.commonDir) === '.git' ? dirname(place.commonDir) : null;
  return { settings: items, hooks, checkoutHooks: checkout ? (await hooksIn(join(checkout, value), false)).map((h) => h.id) : [] };
}

/** Removes a setting from its file, or moves a hook aside (`pre-commit.ade-off`). */
export async function turnOffGitItem(item: UntrustedGitItem): Promise<void> {
  if (!item.canTurnOff) throw new Error('That hook is a file of the project. Change it there.');
  if (item.kind === 'hook') {
    let to = `${item.file}.ade-off`;
    for (let n = 2; existsSync(to); n++) to = `${item.file}.ade-off-${n}`;
    await rename(item.file, to);
    return;
  }
  const folder = dirname(item.file);
  const r = await plainGit(['config', '--file', item.file, '--list', '-z'], folder);
  const values = r.stdout.split('\0').flatMap((pair) => {
    const nl = pair.indexOf('\n');
    const key = nl < 0 ? pair : pair.slice(0, nl);
    const value = nl < 0 ? '' : pair.slice(nl + 1);
    return key === item.name && `setting:${key}:${hash(value)}` === item.id ? [value] : [];
  });
  for (const value of new Set(values)) {
    const done = await plainGit(['config', '--file', item.file, '--fixed-value', '--unset-all', item.name, value], folder);
    if (!done.ok) throw new Error(`Git could not remove ${item.name} from ${item.file}.`);
  }
}

// ------------------------------------------------------------------------------------------------- the runner's side

export interface GitGuard {
  /** Throws when Git must not run in `cwd`. `hooks`: the command runs the repository's hooks. */
  check(cwd: string, hooks: boolean): Promise<void>;
  /** The user ran a command that changes settings or hooks on purpose, and it ended well. */
  accepted(cwd: string): Promise<void>;
}

let guard: GitGuard | null = null;

/** Set by the host. Returns how to take it away again (only if it is still the one in use). */
export function setGitGuard(next: GitGuard): () => void {
  guard = next;
  return () => {
    if (guard === next) guard = null;
  };
}

/** The Git command among the arguments, past the options that come before it. Pure. */
export function gitCommand(args: readonly string[]): { name: string; first: string | undefined } {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '-c' || a === '-C' || a === '--git-dir' || a === '--work-tree' || a === '--namespace') i++;
    else if (!a.startsWith('-')) return { name: a, first: args.slice(i + 1).find((x) => !x.startsWith('-')) };
  }
  return { name: '', first: undefined };
}

/** Commands whose hooks people rely on. Every other command ADE runs is its own bookkeeping and runs no hook. */
const WITH_HOOKS = new Set(['commit', 'merge', 'push', 'pull', 'checkout', 'switch', 'rebase', 'cherry-pick', 'revert', 'am', 'bisect', 'lfs']);
export const runsHooks = (args: readonly string[]): boolean => {
  const { name, first } = gitCommand(args);
  return WITH_HOOKS.has(name) || (name === 'worktree' && first === 'add');
};

/** Options that go before every command: no file-watching program, no command that goes on into submodules, and no hooks unless the command is meant to run them. */
export const safeArgs = (args: readonly string[]): string[] => ['-c', 'core.quotepath=false', '-c', 'core.fsmonitor=false', '-c', 'submodule.recurse=false', ...(runsHooks(args) ? [] : ['-c', 'core.hooksPath=/dev/null'])];

/**
 * The same options for a program that runs Git itself (`gh`), through Git's `GIT_CONFIG_COUNT` variables, after any the
 * environment already has. Pure.
 */
export function safeGitEnv(env: NodeJS.ProcessEnv, hooks: boolean): NodeJS.ProcessEnv {
  const options = safeArgs(hooks ? ['commit'] : []).filter((a) => a !== '-c');
  const count = Number(env.GIT_CONFIG_COUNT) || 0;
  const out: NodeJS.ProcessEnv = { ...env, GIT_CONFIG_COUNT: String(count + options.length) };
  options.forEach((option, i) => {
    const at = option.indexOf('=');
    out[`GIT_CONFIG_KEY_${count + i}`] = option.slice(0, at);
    out[`GIT_CONFIG_VALUE_${count + i}`] = option.slice(at + 1);
  });
  return out;
}

/** Throws when the guard refuses Git in this folder. Also asked before `gh`, which runs Git itself. */
export async function assertGitTrusted(cwd: string, hooks: boolean): Promise<void> {
  await guard?.check(cwd, hooks);
}

const CHANGES_PROGRAMS = new Set(['config', 'lfs']);
export async function gitRan(cwd: string, args: readonly string[]): Promise<void> {
  if (guard && CHANGES_PROGRAMS.has(gitCommand(args).name)) await guard.accepted(cwd);
}
