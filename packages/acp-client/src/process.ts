import { execFile, spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, statSync } from 'node:fs';
import { delimiter, dirname, extname, join, resolve } from 'node:path';

/** Kills a process and all its children. Windows uses taskkill /T; POSIX kills the process group. */
export function killTree(pid: number, platform: NodeJS.Platform = process.platform): Promise<void> {
  return new Promise((done) => {
    if (platform === 'win32') {
      execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => done());
      return;
    }
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        // already gone
      }
    }
    // PL-13: finished as soon as the group has exited; SIGKILL whatever is left after 1.5 s.
    const alive = () => {
      try {
        process.kill(-pid, 0);
        return true;
      } catch {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      }
    };
    const started = Date.now();
    const tick = () => {
      if (!alive()) return done();
      if (Date.now() - started >= 1500) {
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {
          // already gone
        }
        return done();
      }
      setTimeout(tick, 25).unref();
    };
    setTimeout(tick, 25).unref();
  });
}

export interface Command {
  command: string;
  args: string[];
}

/**
 * Spawns with an argument array (never a shell string). On POSIX the child leads its own process group
 * so `killTree` can end everything it started.
 */
export function spawnCommand(cmd: Command, options: SpawnOptions): ChildProcess {
  return spawn(cmd.command, cmd.args, {
    ...options,
    shell: false,
    windowsHide: true,
    detached: process.platform !== 'win32',
  });
}

/** Tracks every child process started for a session (TM-06) so ending the session ends them all. */
export class ProcessTracker {
  private readonly bySession = new Map<string, Map<number, string>>();

  add(sessionId: string, pid: number, label: string): void {
    const map = this.bySession.get(sessionId) ?? new Map<number, string>();
    map.set(pid, label);
    this.bySession.set(sessionId, map);
  }

  remove(sessionId: string, pid: number): void {
    this.bySession.get(sessionId)?.delete(pid);
  }

  list(sessionId: string): { pid: number; label: string }[] {
    return [...(this.bySession.get(sessionId) ?? new Map<number, string>())].map(([pid, label]) => ({ pid, label }));
  }

  async killSession(sessionId: string): Promise<void> {
    const map = this.bySession.get(sessionId);
    if (!map) return;
    await Promise.all([...map.keys()].map((pid) => killTree(pid)));
    this.bySession.delete(sessionId);
  }
}

const isFile = (p: string) => {
  try {
    return statSync(p).isFile();
  } catch (err) {
    // Windows app execution aliases (winget.exe in WindowsApps) are links whose target cannot be read, but they run.
    if ((err as NodeJS.ErrnoException).code !== 'EACCES') return false;
    try {
      return lstatSync(p).isSymbolicLink();
    } catch {
      return false;
    }
  }
};

/** Finds an executable on PATH. On Windows `.exe` wins over `.cmd`, which cannot be spawned without a shell. */
export function findOnPath(name: string, env: NodeJS.ProcessEnv = process.env, platform = process.platform): string | null {
  const pathVar = env.PATH ?? env.Path ?? '';
  const dirs = pathVar.split(platform === 'win32' ? ';' : delimiter).filter(Boolean);
  const exts = platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const ext of exts) {
    for (const dir of dirs) {
      const candidate = join(dir, name + ext);
      if (isFile(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * Turns a found executable into something spawnable without a shell. npm's Windows `.cmd` shims are
 * resolved to the script they wrap and run with node.
 *
 * On Windows the script runs with the console `node` on PATH when there is one (what the shim itself would run),
 * and only otherwise with `nodePath`. ADE's `nodePath` is Electron's own binary, a GUI program without a console:
 * a shim script such as Codex's or OpenCode's starts its native binary without hiding it, and from a process with
 * no console every such start opened a new terminal window. A console node started hidden has a console without a
 * window, which what it starts inherits.
 */
export function toSpawnable(
  path: string,
  nodePath: string = process.execPath,
  consoleNode: string | null = process.platform === 'win32' ? findOnPath('node') : null,
): Command | null {
  const node = consoleNode ?? nodePath;
  const ext = extname(path).toLowerCase();
  if (ext !== '.cmd' && ext !== '.bat') return { command: path, args: [] };
  const text = readFileSync(path, 'utf8');
  // npm cmd-shim: "%_prog%"  "%dp0%\node_modules\pkg\bin\cli.js" %*
  const js = /"%~?dp0%?\\([^"]+\.(?:c|m)?js)"/i.exec(text);
  if (js?.[1]) {
    const script = resolve(dirname(path), js[1]);
    if (existsSync(script)) return { command: node, args: [script] };
  }
  // Node's own npm.cmd and npx.cmd set the script in a variable, then run "%NODE_EXE%" "%NPM_CLI_JS%" %*.
  const sets = new Map<string, string>();
  for (const m of text.matchAll(/SET "(\w+)=%~?dp0%?\\([^"]+)"/gi)) sets.set(m[1]!.toUpperCase(), m[2]!);
  const call = /"%(\w+)%"\s+"%(\w+)%"\s+%\*/i.exec(text);
  const viaVar = call ? sets.get(call[2]!.toUpperCase()) : undefined;
  if (viaVar && /\.(?:c|m)?js$/i.test(viaVar)) {
    const script = resolve(dirname(path), viaVar);
    if (existsSync(script)) return { command: node, args: [script] };
  }
  // Native binary wrapped by a shim: "%dp0%\node_modules\pkg\bin\tool.exe" %*
  const exe = /"%~?dp0%?\\([^"]+\.exe)"/i.exec(text);
  if (exe?.[1]) {
    const bin = resolve(dirname(path), exe[1]);
    if (existsSync(bin)) return { command: bin, args: [] };
  }
  return null;
}

/**
 * A Windows batch file that wraps no script or program (`gradlew.bat`, `mvn.cmd`): only cmd.exe runs those. `call` comes
 * first because cmd.exe takes the outer quotes off a line that starts with one, which breaks a path with a space. For
 * the user's own commands only, never for text an agent wrote.
 */
export const batchCommand = (path: string): Command => ({ command: process.env.ComSpec ?? 'cmd.exe', args: ['/d', '/c', 'call', path] });

/** Runs a command and returns trimmed stdout, or null on failure. */
export function runForOutput(cmd: Command, extraArgs: string[], timeoutMs = 10_000, env?: NodeJS.ProcessEnv): Promise<string | null> {
  return new Promise((done) => {
    execFile(cmd.command, [...cmd.args, ...extraArgs], { timeout: timeoutMs, windowsHide: true, env: env ?? process.env }, (err, stdout) => {
      done(err ? null : stdout.toString().trim());
    });
  });
}
