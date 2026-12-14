import type { LossVerdict, ProcessReason, WorktreeFolder } from '@ade/contracts';

/**
 * CN-11 Worktrees: the pure part. Parsers for what the system says about processes and ports, attribution of a
 * process to a worktree, the "what would be lost" verdict, the wrong-server count, slim candidates and the
 * sentences. Nothing here touches the file system or spawns anything.
 */

export interface ProbeProcess {
  pid: number;
  parentPid: number;
  name: string;
  exe: string | null;
  commandLine: string | null;
  /** Linux only: the working folder (`/proc/<pid>/cwd`). Windows gives no answer without native code. */
  cwd: string | null;
  memoryBytes: number | null;
  /** Epoch milliseconds. */
  startedAt: number | null;
}

export interface ProbePort {
  port: number;
  /** Null when the system does not say (another user's process on Linux). */
  pid: number | null;
  address: string;
}

// ------------------------------------------------------------------ parsers

/** The port at the end of `0.0.0.0:3000`, `[::1]:5173` or `*:8080`. */
function portOf(address: string): number | null {
  const m = /:(\d{1,5})$/.exec(address);
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 && n <= 65535 ? n : null;
}

/**
 * `netstat.exe -ano -p TCP` and `-p TCPv6` on Windows. A listening row is told by its foreign address
 * (`0.0.0.0:0` or `[::]:0`), not by the state word, because Windows translates "LISTENING".
 */
export function parseNetstat(text: string): ProbePort[] {
  const out: ProbePort[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 5 || cols[0]!.toUpperCase() !== 'TCP') continue;
    const [, local, foreign] = cols;
    if (foreign !== '0.0.0.0:0' && foreign !== '[::]:0') continue;
    const port = portOf(local!);
    const pid = Number(cols[cols.length - 1]);
    if (port === null || !Number.isInteger(pid)) continue;
    const key = `${port}:${pid}:${local}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ port, pid, address: local! });
  }
  return out;
}

/** `ss -ltnpH` on Linux. Without `users:` (a process of another user) the pid is null. */
export function parseSs(text: string): ProbePort[] {
  const out: ProbePort[] = [];
  for (const line of text.split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 4 || cols[0] !== 'LISTEN') continue;
    const local = cols[3]!;
    const port = portOf(local);
    if (port === null) continue;
    const pids = [...line.matchAll(/pid=(\d+)/g)].map((m) => Number(m[1]));
    if (!pids.length) out.push({ port, pid: null, address: local });
    for (const pid of new Set(pids)) out.push({ port, pid, address: local });
  }
  return out;
}

const dateOf = (v: unknown): number | null => {
  if (typeof v === 'number') return v;
  if (typeof v !== 'string') return null;
  const ms = /\/Date\((-?\d+)\)\//.exec(v);
  if (ms) return Number(ms[1]);
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
};
const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * `Get-CimInstance Win32_Process | Select-Object ... | ConvertTo-Json -Compress`. One process comes as an object,
 * several as an array; Windows PowerShell 5.1 writes dates as `/Date(ms)/`.
 */
export function parseWindowsProcesses(json: string): ProbeProcess[] {
  const text = json.trim();
  if (!text) return [];
  const raw = JSON.parse(text) as unknown;
  const list = Array.isArray(raw) ? raw : [raw];
  const out: ProbeProcess[] = [];
  for (const r of list) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    const pid = num(o.ProcessId);
    if (pid === null) continue;
    out.push({
      pid,
      parentPid: num(o.ParentProcessId) ?? 0,
      name: str(o.Name) ?? String(pid),
      exe: str(o.ExecutablePath),
      commandLine: str(o.CommandLine),
      cwd: null,
      memoryBytes: num(o.WorkingSetSize),
      startedAt: dateOf(o.CreationDate),
    });
  }
  return out;
}

/** `/proc/<pid>/stat`: the name may hold spaces and brackets, so fields are read after the last `)`. */
export function parseProcStat(text: string): { pid: number; parentPid: number; name: string; startTicks: number } | null {
  const open = text.indexOf('(');
  const close = text.lastIndexOf(')');
  if (open < 0 || close < open) return null;
  const pid = Number(text.slice(0, open).trim());
  const rest = text.slice(close + 2).split(' ');
  // After the name: state(3) ppid(4) ... starttime(22); rest[0] is field 3.
  const parentPid = Number(rest[1]);
  const startTicks = Number(rest[19]);
  if (!Number.isInteger(pid) || !Number.isInteger(parentPid) || !Number.isFinite(startTicks)) return null;
  return { pid, parentPid, name: text.slice(open + 1, close), startTicks };
}

/** `VmRSS:  21836 kB` from `/proc/<pid>/status`, in bytes. */
export function parseVmRss(status: string): number | null {
  const m = /^VmRSS:\s+(\d+)\s*kB/m.exec(status);
  return m ? Number(m[1]) * 1024 : null;
}

/** `btime` from `/proc/stat` (boot time, seconds since the epoch). */
export function parseBootTime(stat: string): number | null {
  const m = /^btime\s+(\d+)/m.exec(stat);
  return m ? Number(m[1]) : null;
}

/** `/proc/<pid>/cmdline` separates arguments with NUL. */
export const parseCmdline = (raw: string) => raw.split('\0').filter(Boolean).join(' ');

// ------------------------------------------------------------------ attribution

export interface WorktreeRoot {
  /** The row's key (its path). */
  key: string;
  path: string;
  /** ADE's own agent process for the session, if it runs. */
  agentPid: number | null;
  /** Other processes ADE started for the session (agent commands, terminals). */
  startedPids: number[];
}

export interface Attributed {
  process: ProbeProcess;
  reason: ProcessReason;
  isAgent: boolean;
}

const norm = (p: string, caseInsensitive: boolean) => {
  const s = p.replace(/\\/g, '/').replace(/\/+$/, '');
  return caseInsensitive ? s.toLowerCase() : s;
};

/** True when `text` mentions `root` as a whole path (followed by an end, a separator, a quote or a space). */
export function mentionsPath(text: string, root: string, caseInsensitive: boolean): boolean {
  const hay = norm(text, caseInsensitive);
  const needle = norm(root, caseInsensitive);
  if (!needle) return false;
  let from = 0;
  for (;;) {
    const at = hay.indexOf(needle, from);
    if (at < 0) return false;
    const next = hay[at + needle.length];
    if (next === undefined || next === '/' || next === '"' || next === "'" || next === ' ') return true;
    from = at + 1;
  }
}

export const insidePath = (path: string, root: string, caseInsensitive: boolean) => {
  const p = norm(path, caseInsensitive);
  const r = norm(root, caseInsensitive);
  return p === r || p.startsWith(`${r}/`);
};

/**
 * Which processes belong to which worktree, and how ADE knows. In order: (a) it descends from a process ADE started
 * for that session; (b) its executable or command line names the worktree; (c) its working folder is inside it
 * (Linux only, since the probe gives no working folder on Windows). A parent whose start time is later than its
 * child's is a reused pid, not the real parent. When two worktrees claim a process, the longer path wins.
 */
export function attribute(processes: readonly ProbeProcess[], roots: readonly WorktreeRoot[], caseInsensitive: boolean, exclude: ReadonlySet<number> = new Set()): Map<string, Attributed[]> {
  const byPid = new Map(processes.map((p) => [p.pid, p]));
  const startedBy = new Map<number, { key: string; agent: boolean }>();
  for (const r of roots) {
    for (const pid of r.startedPids) startedBy.set(pid, { key: r.key, agent: false });
    if (r.agentPid !== null) startedBy.set(r.agentPid, { key: r.key, agent: true });
  }
  const ancestorOwner = (p: ProbeProcess): string | null => {
    let child = p;
    const seen = new Set<number>([p.pid]);
    for (let depth = 0; depth < 64; depth++) {
      const parentPid = child.parentPid;
      if (!parentPid || seen.has(parentPid)) return null;
      seen.add(parentPid);
      const parent = byPid.get(parentPid);
      if (!parent) return null;
      if (parent.startedAt !== null && child.startedAt !== null && parent.startedAt > child.startedAt) return null;
      const own = startedBy.get(parent.pid);
      if (own) return own.key;
      child = parent;
    }
    return null;
  };
  const longest = [...roots].sort((a, b) => b.path.length - a.path.length);
  const out = new Map<string, Attributed[]>(roots.map((r) => [r.key, []]));
  for (const p of processes) {
    if (exclude.has(p.pid)) continue;
    const own = startedBy.get(p.pid);
    let key: string | null = null;
    let reason: ProcessReason | null = null;
    let isAgent = false;
    if (own) {
      key = own.key;
      reason = 'started-by-ade';
      isAgent = own.agent;
    } else {
      const anc = ancestorOwner(p);
      if (anc) {
        key = anc;
        reason = 'started-by-ade';
      }
    }
    if (!key) {
      const hit = longest.find((r) => (p.exe && mentionsPath(p.exe, r.path, caseInsensitive)) || (p.commandLine && mentionsPath(p.commandLine, r.path, caseInsensitive)));
      if (hit) {
        key = hit.key;
        reason = 'runs-from-folder';
      }
    }
    if (!key && p.cwd) {
      const hit = longest.find((r) => insidePath(p.cwd!, r.path, caseInsensitive));
      if (hit) {
        key = hit.key;
        reason = 'working-folder';
      }
    }
    if (key && reason) out.get(key)?.push({ process: p, reason, isAgent });
  }
  return out;
}

// ------------------------------------------------------------------ verdict

export interface VerdictInputs {
  /** Null when Git could not answer; `error` says why. */
  status: { uncommitted: string[]; untracked: string[] } | null;
  commitsOnlyHere: number | null;
  /** Files the session landed (from `session.landed` events); null when it never landed. */
  landedFiles: string[] | null;
  /** The remote branch that holds the head, if any ("origin/sc-123"). */
  remoteRef: string | null;
  /** The session's pull request number, if one is tracked. */
  pullRequest: number | null;
  /** The session's own branch when removing the worktree keeps it (a landed session with commits on it). */
  keptBranch?: string | null;
  error?: string | null;
}

/**
 * What removing the worktree would lose. "Only here" when uncommitted or untracked files (not landed) or commits on
 * no other branch or remote exist; "Kept elsewhere" when the head is on a remote branch or in a pull request;
 * otherwise "Nothing to lose". A Git error gives "Not available".
 */
export function lossVerdict(i: VerdictInputs): LossVerdict {
  if (!i.status || i.commitsOnlyHere === null) {
    return { kind: 'unavailable', where: i.error ?? 'Git gave no answer', uncommitted: 0, untracked: 0, commitsOnlyHere: 0, files: [] };
  }
  const landed = new Set(i.landedFiles ?? []);
  const uncommitted = i.status.uncommitted.filter((f) => !landed.has(f));
  const untracked = i.status.untracked.filter((f) => !landed.has(f));
  const files = [...uncommitted, ...untracked].slice(0, 50);
  if (uncommitted.length || untracked.length || i.commitsOnlyHere > 0) {
    return { kind: 'only-here', where: null, uncommitted: uncommitted.length, untracked: untracked.length, commitsOnlyHere: i.commitsOnlyHere, files };
  }
  const where = i.remoteRef ? `pushed to ${i.remoteRef}` : i.pullRequest !== null ? `in pull request #${i.pullRequest}` : i.keptBranch ? `on branch ${i.keptBranch}` : null;
  return { kind: where ? 'elsewhere' : 'nothing', where, uncommitted: 0, untracked: 0, commitsOnlyHere: 0, files: [] };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "Nothing to lose", "Kept elsewhere: pushed to origin/sc-123", "Only here: 2 uncommitted files, 3 commits". */
export function lossVerdictText(v: LossVerdict): string {
  if (v.kind === 'nothing') return 'Nothing to lose';
  if (v.kind === 'elsewhere') return `Kept elsewhere: ${v.where ?? 'on another branch'}`;
  if (v.kind === 'unavailable') return 'Not available';
  const parts: string[] = [];
  const files = v.uncommitted + v.untracked;
  if (files) parts.push(`${plural(files, 'uncommitted file')}`);
  if (v.commitsOnlyHere) parts.push(plural(v.commitsOnlyHere, 'commit'));
  return `Only here: ${parts.join(', ')}`;
}

/** The longer sentence for a confirmation. */
export function lossSentence(v: LossVerdict): string {
  if (v.kind === 'nothing') return 'Nothing is lost: every change was landed, or there is none.';
  if (v.kind === 'elsewhere') return `Nothing is lost here: the work is kept elsewhere (${v.where}).`;
  if (v.kind === 'unavailable') return `ADE could not tell what would be lost (${v.where}). Treat it as work that exists only here.`;
  const parts: string[] = [];
  if (v.uncommitted) parts.push(`${plural(v.uncommitted, 'changed file')} not committed`);
  if (v.untracked) parts.push(`${plural(v.untracked, 'new file')} Git does not track`);
  if (v.commitsOnlyHere) parts.push(`${plural(v.commitsOnlyHere, 'commit')} on no remote or other branch`);
  return `This work exists only here and is lost: ${parts.join(', ')}.`;
}

// ------------------------------------------------------------------ wrong server

export interface PortOwner {
  port: number;
  pid: number;
  processName: string;
  startedAt: number | null;
  /** The session that holds the port, or null for a process outside the worktrees (the checkout counts as none). */
  ownerSessionId: string | null;
}

export interface SessionCommands {
  sessionId: string;
  title: string;
  /** Commands the session ran, with their time (epoch ms). */
  commands: { at: number; text: string }[];
}

/** True when `text` refers to port `port` on this machine (localhost, 127.0.0.1, [::1] or 0.0.0.0). */
export function refersToPort(text: string, port: number): boolean {
  const re = new RegExp(`(?:localhost|127\\.0\\.0\\.1|\\[::1\\]|0\\.0\\.0\\.0):${port}(?!\\d)`, 'i');
  return re.test(text);
}

/**
 * For each port, the other sessions whose commands referred to it after its owner started. A port's own session is
 * never counted; a command before the owner's start time talked to an earlier process and does not count.
 */
export function wrongServer(ports: readonly PortOwner[], sessions: readonly SessionCommands[]): Map<string, { sessionId: string; title: string; count: number }[]> {
  const out = new Map<string, { sessionId: string; title: string; count: number }[]>();
  for (const p of ports) {
    const calledBy: { sessionId: string; title: string; count: number }[] = [];
    for (const s of sessions) {
      if (s.sessionId === p.ownerSessionId) continue;
      const count = s.commands.filter((c) => (p.startedAt === null || c.at > p.startedAt) && refersToPort(c.text, p.port)).length;
      if (count) calledBy.push({ sessionId: s.sessionId, title: s.title, count });
    }
    out.set(`${p.port}:${p.pid}`, calledBy);
  }
  return out;
}

/** "Port 3000 answers from Fix login (node, started 1 h 12 min ago). Add export called it 2 times since." */
export function wrongServerLine(p: { port: number; processName: string; pid: number; startedAt: number | null; ownerTitle: string | null }, caller: { title: string; count: number }, now: number): string {
  const since = p.startedAt !== null ? `, started ${worktreeAgo(now - p.startedAt)}` : '';
  const from = p.ownerTitle ? `${p.ownerTitle} (${p.processName}${since})` : `a process outside ADE (${p.processName}, ${p.pid})`;
  return `Port ${p.port} answers from ${from}. ${caller.title} called it ${caller.count === 1 ? 'once' : `${caller.count} times`} since.`;
}

/** The message drafted for the session that called the wrong server. Never sent by itself. */
export function wrongServerPrompt(p: { port: number; processName: string; pid: number; ownerTitle: string | null }): string {
  const who = p.ownerTitle ? `a process (${p.processName}, pid ${p.pid}) from another session's worktree ("${p.ownerTitle}")` : `a process outside this session (${p.processName}, pid ${p.pid})`;
  return `Port ${p.port} on this machine is held by ${who}, not by anything running in your worktree. Anything you read from localhost:${p.port} came from that process, not from your changes. Start your own server on a free port and check your work again against it.`;
}

/** "1 h 12 min ago", "4 min ago", "just now". */
export function worktreeAgo(ms: number): string {
  const m = Math.floor(Math.max(0, ms) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h} h ${m % 60} min ago` : `${h} h ago`;
  const d = Math.floor(h / 24);
  return `${d} ${d === 1 ? 'day' : 'days'} ago`;
}

// ------------------------------------------------------------------ slim

export interface IgnoredEntry {
  /** Relative, with `/`; a folder ends with `/` as `git ls-files --directory` prints it. */
  path: string;
  bytes: number;
}

/** Ignored folders of at least `minBytes`, largest first. Loose ignored files (a copied `.env`) are never offered. */
export function slimCandidates(entries: readonly IgnoredEntry[], minBytes = 1024 * 1024): { folders: WorktreeFolder[]; totalBytes: number } {
  const folders = entries
    .filter((e) => e.path.endsWith('/') && e.bytes >= minBytes)
    .map((e) => ({ path: e.path.replace(/\/+$/, ''), bytes: e.bytes }))
    .sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path));
  return { folders, totalBytes: folders.reduce((n, f) => n + f.bytes, 0) };
}

/** The ignored folders `git ls-files --others --ignored --exclude-standard --directory -z` printed. */
export const ignoredFolders = (out: string) =>
  out
    .split('\0')
    .filter(Boolean)
    .map((p) => p.replace(/\\/g, '/'));

/** "1.9 GB", "340 MB", "12 KB", "0 B". Powers of 1024, one decimal under 10. */
export function bytesText(n: number): string {
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

/** The notice a slimmed session gets. */
export const slimNotice = (bytes: number) => `You slimmed this worktree: ${bytesText(bytes)} freed. Setup runs before the next prompt.`;
