import { existsSync } from 'node:fs';
import { join, posix, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ShellKind } from '@ade/contracts';

/** Folder with the integration scripts. The packaged app overrides this with its resources path. */
export const DEFAULT_SCRIPTS_DIR = fileURLToPath(new URL('../scripts/', import.meta.url));

export interface ShellLaunch {
  file: string;
  args: string[];
  env: Record<string, string>;
  /** False when ADE cannot inject integration into this shell; it then runs as a plain terminal. */
  integrated: boolean;
}

export function shellKindOf(path: string): ShellKind | null {
  // Split on both separators: a Windows path must be recognised on any platform.
  const name = (path.split(/[\\/]/).pop() ?? path).toLowerCase().replace(/\.exe$/, '');
  if (name === 'pwsh') return 'pwsh';
  if (name === 'powershell') return 'powershell';
  if (name === 'zsh') return 'zsh';
  if (name === 'fish') return 'fish';
  if (name === 'bash') return path.toLowerCase().includes('git') ? 'git-bash' : 'bash';
  return null;
}

/**
 * How to start each shell with integration injected (SM-02). Argument arrays only. Smart terminals call
 * this; plain terminals start the shell with no arguments.
 */
export function smartLaunch(kind: ShellKind, file: string, scriptsDir = DEFAULT_SCRIPTS_DIR): ShellLaunch {
  const script = (name: string) => join(scriptsDir, name);
  switch (kind) {
    case 'bash':
    case 'git-bash':
      return { file, args: ['--init-file', script('ade.bash'), '-i'], env: {}, integrated: true };
    case 'zsh':
      // ZDOTDIR points at our folder; its .zshrc sources the user's own then adds the hooks.
      return { file, args: ['-i'], env: { ADE_USER_ZDOTDIR: process.env.ZDOTDIR ?? process.env.HOME ?? '', ZDOTDIR: join(scriptsDir, 'zsh') }, integrated: true };
    case 'fish':
      return { file, args: ['--init-command', `source ${JSON.stringify(script('ade.fish'))}`], env: {}, integrated: true };
    case 'pwsh':
    case 'powershell':
      // Dot-sourced with -Command so the prompt function lands in the global scope.
      return {
        file,
        args: ['-NoLogo', '-NoExit', '-ExecutionPolicy', 'Bypass', '-Command', `. '${script('ade.ps1').replace(/'/g, "''")}'`],
        env: {},
        integrated: true,
      };
  }
}

export function plainLaunch(file: string): ShellLaunch {
  return { file, args: [], env: {}, integrated: false };
}

export interface ShellProbe {
  exists: (path: string) => boolean;
  env: NodeJS.ProcessEnv;
}

/** Every folder on the PATH joined with `name` (with `.exe` on Windows), in PATH order. */
function onPath(name: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  const p = platform === 'win32' ? win32 : posix;
  const raw = (platform === 'win32' ? (env.Path ?? env.PATH ?? env.path) : env.PATH) ?? '';
  const file = platform === 'win32' ? `${name}.exe` : name;
  return raw
    .split(platform === 'win32' ? ';' : ':')
    .map((d) => d.trim().replace(/^"(.*)"$/, '$1'))
    .filter((d) => d && p.isAbsolute(d))
    .map((d) => p.join(d, file));
}

/**
 * Where each shell may be. Windows: the usual install folders under the system's own Program Files and Windows
 * folders (not always on C:), Git for Windows installed for one user, and PowerShell 7 or Git found on the PATH.
 * `bash.exe` itself is never taken from the PATH there: System32's is WSL's launcher, not Git Bash. Linux: the usual
 * folders, then the PATH (NixOS, Homebrew on Linux, a shell built into /usr/local or ~/.local).
 */
function candidates(platform: NodeJS.Platform, { env, exists }: ShellProbe): { kind: ShellKind; label: string; paths: string[] }[] {
  if (platform === 'win32') {
    const programFiles = [...new Set([env.ProgramW6432, env.ProgramFiles, 'C:\\Program Files'].filter((d): d is string => !!d))];
    const programFiles86 = [...new Set([env['ProgramFiles(x86)'], 'C:\\Program Files (x86)'].filter((d): d is string => !!d))];
    const systemRoot = env.SystemRoot ?? env.windir ?? 'C:\\Windows';
    const gitOnPath = onPath('git', platform, env).filter((g) => exists(g));
    const gitRoots = [
      ...programFiles.map((d) => win32.join(d, 'Git')),
      ...programFiles86.map((d) => win32.join(d, 'Git')),
      ...(env.LOCALAPPDATA ? [win32.join(env.LOCALAPPDATA, 'Programs', 'Git')] : []),
      // git.exe on the PATH lives in <Git>\cmd (or <Git>\bin, or <Git>\mingw64\bin).
      ...gitOnPath.map((g) => win32.dirname(win32.dirname(g))),
      ...gitOnPath.map((g) => win32.dirname(win32.dirname(win32.dirname(g)))),
    ];
    return [
      { kind: 'pwsh', label: 'PowerShell 7', paths: [...programFiles.map((d) => win32.join(d, 'PowerShell', '7', 'pwsh.exe')), ...onPath('pwsh', platform, env)] },
      { kind: 'powershell', label: 'Windows PowerShell', paths: [win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')] },
      { kind: 'git-bash', label: 'Git Bash', paths: gitRoots.map((r) => win32.join(r, 'bin', 'bash.exe')) },
    ];
  }
  return [
    { kind: 'bash', label: 'bash', paths: ['/bin/bash', '/usr/bin/bash', ...onPath('bash', platform, env)] },
    { kind: 'zsh', label: 'zsh', paths: ['/bin/zsh', '/usr/bin/zsh', ...onPath('zsh', platform, env)] },
    { kind: 'fish', label: 'fish', paths: ['/usr/bin/fish', '/usr/local/bin/fish', '/bin/fish', ...onPath('fish', platform, env)] },
  ];
}

/** Shells available on this machine (PowerShell and Git Bash on Windows; bash, zsh, fish on Linux). */
export function detectShells(platform: NodeJS.Platform = process.platform, probe: ShellProbe = { exists: existsSync, env: process.env }): { id: ShellKind; label: string; path: string }[] {
  const out: { id: ShellKind; label: string; path: string }[] = [];
  for (const c of candidates(platform, probe)) {
    const found = c.paths.find((p) => probe.exists(p));
    if (found) out.push({ id: c.kind, label: c.label, path: found });
  }
  return out;
}
