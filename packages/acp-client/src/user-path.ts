import { spawn } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { killTree } from './process.ts';

/**
 * ST-01: the folders the user's CLIs are in on this computer, beyond the PATH ADE was started with. An app opened from
 * the desktop on Linux or macOS has no shell profile's PATH, and one on Windows keeps the PATH of the moment it
 * started, so a CLI installed since is not on it. (`packages/remote`'s helper does the same on a remote machine.)
 */
const BEGIN = 'ADE_PATH_BEGIN';
const END = 'ADE_PATH_END';

/** Where installers put CLIs: their own, npm with a prefix, bun, pnpm, volta, Homebrew, and each Node nvm keeps. */
export function usualDirs(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string[] {
  const at = (...p: string[]) => join(home, ...p);
  if (platform === 'win32') {
    const roaming = env.APPDATA ?? at('AppData', 'Roaming');
    const local = env.LOCALAPPDATA ?? at('AppData', 'Local');
    return [at('.local', 'bin'), join(roaming, 'npm'), join(local, 'Microsoft', 'WinGet', 'Links'), at('.opencode', 'bin'), at('.bun', 'bin'), join(local, 'pnpm'), join(local, 'Volta', 'bin'), at('scoop', 'shims')];
  }
  let nvm: string[] = [];
  try {
    const root = at('.nvm', 'versions', 'node');
    nvm = readdirSync(root)
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
      .map((v) => join(root, v, 'bin'));
  } catch {
    // no nvm
  }
  return [
    at('.local', 'bin'), at('bin'), at('.npm-global', 'bin'), at('.npm-packages', 'bin'), at('.opencode', 'bin'), at('.claude', 'local'),
    at('.bun', 'bin'), at('.local', 'share', 'pnpm'), at('.volta', 'bin'), at('.local', 'share', 'mise', 'shims'), at('.asdf', 'shims'),
    '/usr/local/bin', '/opt/homebrew/bin', '/home/linuxbrew/.linuxbrew/bin', '/snap/bin', ...nvm,
  ];
}

/** What `echo BEGIN; <the PATH>; echo END` printed, whatever a profile printed around it, or null. Pure. */
export function readPrintedPath(text: string): string | null {
  const from = text.lastIndexOf(BEGIN);
  const to = text.indexOf(END, from);
  return from === -1 || to === -1 ? null : text.slice(from + BEGIN.length, to).trim() || null;
}

/** Runs a program with no input and no terminal, and reads the PATH it prints; null when it fails or takes too long. */
function printedBy(command: string, args: string[], timeoutMs: number, home: string): Promise<string | null> {
  return new Promise((resolve) => {
    let text = '';
    const child = spawn(command, args, { cwd: home, env: { ...process.env, TERM: 'dumb' }, stdio: ['ignore', 'pipe', 'ignore'], detached: process.platform !== 'win32', windowsHide: true });
    const finish = () => {
      clearTimeout(timer);
      resolve(readPrintedPath(text));
    };
    const timer = setTimeout(() => {
      if (child.pid) void killTree(child.pid);
      finish();
    }, timeoutMs);
    child.stdout.on('data', (d: Buffer) => {
      if (text.length < 1024 * 1024) text += d.toString('utf8');
      // What a profile left running keeps the pipe open: the answer is all that is waited for.
      if (readPrintedPath(text)) finish();
    });
    child.on('error', finish);
    child.on('close', finish);
  });
}

/** Windows: the PATH a program started now would get. PowerShell, because `reg.exe` garbles a user name such as Máté. */
const WINDOWS_PATH = `[Console]::OutputEncoding=[Text.Encoding]::UTF8;'${BEGIN}';[Environment]::GetEnvironmentVariable('Path','User')+';'+[Environment]::GetEnvironmentVariable('Path','Machine');'${END}'`;

/** The PATH of the user's own shell, or on Windows the one kept for new programs. */
export async function askUserPath(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): Promise<string | null> {
  if (process.platform === 'win32') return printedBy('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_PATH], 10_000, home);
  const shell = env.SHELL || '/bin/sh';
  // Words bash, zsh and fish read alike.
  const words = `echo ${BEGIN}; printenv PATH; echo ${END}`;
  return (await printedBy(shell, ['-ilc', words], 5000, home)) ?? (await printedBy(shell, ['-lc', words], 3000, home));
}

const isFolder = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** `own` with the folders of `more` that exist and are not on it yet, after it: what is found today stays found. */
export function extendPath(own: string, more: readonly string[], exists: (p: string) => boolean = isFolder): string {
  const key = (d: string) => (process.platform === 'win32' ? d.replace(/[\\/]+$/, '').toLowerCase() : d);
  const out = own.split(delimiter).filter(Boolean);
  const seen = new Set(out.map(key));
  for (const d of more) {
    if (!isAbsolute(d) || seen.has(key(d)) || !exists(d)) continue;
    seen.add(key(d));
    out.push(d);
  }
  return out.join(delimiter);
}

/** Keeps `env.PATH` (this process's, so every program it finds or starts) extended with the user's folders. */
export class UserPath {
  private asked: Promise<void> | null = null;

  private readonly env: NodeJS.ProcessEnv;
  private readonly ask: () => Promise<string | null>;
  private readonly usual: () => string[];

  constructor(env: NodeJS.ProcessEnv = process.env, ask?: () => Promise<string | null>, usual?: () => string[]) {
    this.env = env;
    this.ask = ask ?? (() => askUserPath(env));
    this.usual = usual ?? (() => usualDirs(process.platform, env));
    this.extend(this.usual());
  }

  private extend(dirs: string[]): void {
    this.env.PATH = extendPath(this.env.PATH ?? '', dirs);
  }

  /** Resolves once the user's shell was asked; `refresh` asks again (something was installed meanwhile). */
  ready(refresh = false): Promise<void> {
    if (!this.asked || refresh) {
      this.asked = this.ask()
        .catch(() => null)
        .then((path) => this.extend([...(path ?? '').split(delimiter), ...this.usual()]));
    }
    return this.asked;
  }
}
