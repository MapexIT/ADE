import { execFile } from 'node:child_process';
import { readdir, readFile, readlink } from 'node:fs/promises';
import { join } from 'node:path';
import { parseBootTime, parseCmdline, parseNetstat, parseProcStat, parseSs, parseVmRss, parseWindowsProcesses, type ProbePort, type ProbeProcess } from '@ade/session-core';

/**
 * CN-11: what the system says about processes and listening ports. One implementation per platform, chosen by
 * `process.platform` and injected, so tests pass a fake. Every spawn is a fixed argument array (rule 10). macOS
 * would read `lsof -iTCP -sTCP:LISTEN -nP`; it is not built before v1.
 */
export type ProbeResult<T> = { ok: true; items: T[]; ms: number } | { ok: false; reason: string };

export interface SystemProbe {
  processes(): Promise<ProbeResult<ProbeProcess>>;
  listeningPorts(): Promise<ProbeResult<ProbePort>>;
}

const run = (file: string, args: string[], timeoutMs: number) =>
  new Promise<{ out: string; error: NodeJS.ErrnoException | null; ms: number }>((done) => {
    const started = Date.now();
    execFile(file, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' }, (err, stdout) =>
      done({ out: stdout, error: err as NodeJS.ErrnoException | null, ms: Date.now() - started }),
    );
  });

const WIN_PROCESS_QUERY =
  'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,ExecutablePath,CommandLine,WorkingSetSize,CreationDate | ConvertTo-Json -Compress';

/** Windows: one PowerShell call for processes, `netstat.exe` for IPv4 and IPv6 listeners. */
export class WindowsProbe implements SystemProbe {
  async processes(): Promise<ProbeResult<ProbeProcess>> {
    const res = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WIN_PROCESS_QUERY], 15_000);
    if (res.error) return { ok: false, reason: res.error.code === 'ENOENT' ? 'Windows PowerShell was not found.' : `Windows did not list its processes (${res.error.message.split('\n')[0]}).` };
    try {
      return { ok: true, items: parseWindowsProcesses(res.out), ms: res.ms };
    } catch {
      return { ok: false, reason: 'Windows gave a process list ADE could not read.' };
    }
  }

  async listeningPorts(): Promise<ProbeResult<ProbePort>> {
    const [v4, v6] = await Promise.all([run('netstat.exe', ['-ano', '-p', 'TCP'], 10_000), run('netstat.exe', ['-ano', '-p', 'TCPv6'], 10_000)]);
    if (v4.error) return { ok: false, reason: v4.error.code === 'ENOENT' ? 'netstat.exe was not found.' : 'netstat.exe did not answer.' };
    return { ok: true, items: [...parseNetstat(v4.out), ...(v6.error ? [] : parseNetstat(v6.out))], ms: Math.max(v4.ms, v6.ms) };
  }
}

/** Linux: `/proc` read directly (no spawn) and `ss -ltnpH` for listeners. */
export class LinuxProbe implements SystemProbe {
  constructor(
    private readonly proc = '/proc',
    /** USER_HZ; 100 on every mainstream Linux build (sysconf(_SC_CLK_TCK)). */
    private readonly clockTicks = 100,
  ) {}

  async processes(): Promise<ProbeResult<ProbeProcess>> {
    const started = Date.now();
    let names: string[];
    let boot: number | null;
    try {
      names = (await readdir(this.proc)).filter((n) => /^\d+$/.test(n));
      boot = parseBootTime(await readFile(join(this.proc, 'stat'), 'utf8'));
    } catch {
      return { ok: false, reason: '/proc could not be read.' };
    }
    const items: ProbeProcess[] = [];
    const quiet = <T>(p: Promise<T>) => p.catch(() => null);
    for (let i = 0; i < names.length; i += 64) {
      const batch = await Promise.all(
        names.slice(i, i + 64).map(async (n) => {
          const dir = join(this.proc, n);
          const stat = await quiet(readFile(join(dir, 'stat'), 'utf8'));
          const parsed = stat ? parseProcStat(stat) : null;
          if (!parsed) return null;
          const [cmdline, exe, cwd, status] = await Promise.all([quiet(readFile(join(dir, 'cmdline'), 'utf8')), quiet(readlink(join(dir, 'exe'))), quiet(readlink(join(dir, 'cwd'))), quiet(readFile(join(dir, 'status'), 'utf8'))]);
          return {
            pid: parsed.pid,
            parentPid: parsed.parentPid,
            name: parsed.name,
            exe,
            commandLine: cmdline ? parseCmdline(cmdline) || null : null,
            cwd,
            memoryBytes: status ? parseVmRss(status) : null,
            startedAt: boot !== null ? Math.round((boot + parsed.startTicks / this.clockTicks) * 1000) : null,
          } satisfies ProbeProcess;
        }),
      );
      for (const p of batch) if (p) items.push(p);
    }
    return { ok: true, items, ms: Date.now() - started };
  }

  async listeningPorts(): Promise<ProbeResult<ProbePort>> {
    const res = await run('ss', ['-ltnpH'], 10_000);
    if (res.error) return { ok: false, reason: res.error.code === 'ENOENT' ? 'ss is not installed (it comes with iproute2).' : 'ss did not answer.' };
    return { ok: true, items: parseSs(res.out), ms: res.ms };
  }
}

/** A platform ADE does not probe yet (macOS before v1): every column reads "Not available". */
export class NoProbe implements SystemProbe {
  constructor(private readonly reason: string) {}
  processes(): Promise<ProbeResult<ProbeProcess>> {
    return Promise.resolve({ ok: false, reason: this.reason });
  }
  listeningPorts(): Promise<ProbeResult<ProbePort>> {
    return Promise.resolve({ ok: false, reason: this.reason });
  }
}

/**
 * Tests and end-to-end runs only (enabled by `ADE_FAKE_PROBE`, as the fake `gh` is): reads
 * `{ processes: ProbeProcess[], ports: ProbePort[] }` from a JSON file on every call. A missing file lists nothing.
 */
export class FileProbe implements SystemProbe {
  constructor(private readonly file: string) {}
  private async read(): Promise<{ processes?: ProbeProcess[]; ports?: ProbePort[] }> {
    try {
      return JSON.parse(await readFile(this.file, 'utf8')) as { processes?: ProbeProcess[]; ports?: ProbePort[] };
    } catch {
      return {};
    }
  }
  async processes(): Promise<ProbeResult<ProbeProcess>> {
    return { ok: true, items: (await this.read()).processes ?? [], ms: 1 };
  }
  async listeningPorts(): Promise<ProbeResult<ProbePort>> {
    return { ok: true, items: (await this.read()).ports ?? [], ms: 1 };
  }
}

export function createProbe(platform: NodeJS.Platform = process.platform): SystemProbe {
  if (platform === 'win32') return new WindowsProbe();
  if (platform === 'linux') return new LinuxProbe();
  return new NoProbe('ADE does not read processes and ports on this system yet.');
}
