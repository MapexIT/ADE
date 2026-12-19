import { LANDED_BLAME_LIMITS, redactSecrets, RpcError, type LandedBlame, type LandedBlameLanding, type LandedOrigin, type LandingRecord, type Session, type SessionEvent, type TraceFile } from '@ade/contracts';
import { readFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { git, gitOutput } from '@ade/git';
import { approvalText, isUncommitted, landedHunks, matchBlame, parseBlamePorcelain, parseHunks, shortPrompt, traceDetail, type BlameEntry, type OriginKey } from '@ade/session-core';
import type { Repositories } from './repositories.ts';

/** The same diff text for a landing's patch and for a blamed commit, whatever the user's diff settings are. */
const DIFF_FLAGS = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/'];

export interface LandingInfo {
  landingId: string;
  mode: 'apply' | 'commit';
  /** What the landing was compared with, and what landed (the snapshot, or the landing commit). */
  from: string;
  to: string;
  commit: string | null;
  files: string[];
}

/** `git patch-id --stable` of patch text: one `<patch-id> <commit>` line per patch. */
async function patchIds(cwd: string, patch: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!patch.trim()) return out;
  const res = await git(['patch-id', '--stable'], { cwd, input: patch });
  for (const line of res.split('\n')) {
    const [pid, commit] = line.trim().split(/\s+/);
    if (pid && commit) out.set(commit, pid);
  }
  return out;
}

/** The lines of a file in the checkout that Git does not track, as uncommitted blame lines; null when it is not one. */
async function untracked(root: string, path: string): Promise<BlameEntry[] | null> {
  const full = resolve(root, path);
  const rel = relative(root, full);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
  if ((await git(['ls-files', '--', path], { cwd: root }).catch(() => 'unknown')).trim()) return null;
  const text = await readFile(full, 'utf8').catch(() => null);
  if (text === null) return null;
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const zero = '0'.repeat(40);
  return lines.slice(0, LANDED_BLAME_LIMITS.blameLines + 1).map((l, i) => ({ line: i + 1, origLine: i + 1, hash: zero, filename: path, author: '', time: 0, committed: 0, summary: '', text: l.replace(/\r$/, '') }));
}

/** The timeline key of each turn's prompt (`user:<seq>`), so Blame can open a session at that turn. */
function promptKeys(events: readonly SessionEvent[]): Map<number, string> {
  const keys = new Map<number, string>();
  let lastUser: number | null = null;
  for (const e of events) {
    if (e.type === 'user.message') lastUser = e.seq;
    else if (e.type === 'turn.started') {
      if (lastUser !== null) keys.set(e.index, `user:${lastUser}`);
      lastUser = null;
    }
  }
  return keys;
}

/**
 * RV-28: Blame after landing. At landing, keeps in ADE's database what landed and where each added line came from in
 * the session (RV-17's trace, the turn's prompt and the approval). Blame runs `git blame` on the checkout and ties its
 * commits to those landings. Nothing is written into the repository.
 */
export class LandedBlameService {
  constructor(
    private readonly repos: Repositories,
    private readonly trace: (sessionId: string, paths: readonly string[], at: string) => Promise<Map<string, TraceFile>>,
  ) {}

  /** Called by the land code before the session ends, while its worktree and checkpoints are still there. */
  async record(session: Session & { worktreePath: string }, land: LandingInfo): Promise<LandingRecord> {
    const cwd = session.worktreePath;
    const files = [...new Set(land.files)];
    const range = [land.from, land.to, '--', ...files];
    const [patch, zero, commits] = await Promise.all([
      git(['diff', ...DIFF_FLAGS, '-U3', ...range], { cwd }),
      git(['diff', ...DIFF_FLAGS, '-U0', ...range], { cwd }),
      land.mode === 'commit' && land.commit ? git(['rev-list', `--max-count=${LANDED_BLAME_LIMITS.commits}`, `${land.from}..${land.commit}`], { cwd }).catch(() => '') : Promise.resolve(''),
    ]);
    const patchId = [...(await patchIds(cwd, patch).catch(() => new Map<string, string>())).values()][0] ?? null;
    const traces = await this.trace(session.id, files, land.to).catch(() => new Map<string, TraceFile>());
    const lineMap = new Map<string, Map<number, OriginKey>>();
    for (const [path, t] of traces) {
      const m = new Map<number, OriginKey>();
      for (const l of t.lines) if (l.side === 'new') m.set(l.line, { turnIndex: l.turnIndex, toolCallId: l.toolCallId, kind: l.kind });
      lineMap.set(path, m);
    }
    const { hunks, keys, truncated } = landedHunks(parseHunks(zero, 1_000_000).hunks, (path, line) => lineMap.get(path)?.get(line) ?? null);
    const events = this.repos.events.list(session.id);
    const prompts = promptKeys(events);
    const origins: LandedOrigin[] = keys.map((k) => {
      if (k.turnIndex === null || k.kind === 'user') return { ...k, prompt: null, approval: null, at: null, focusKey: null };
      const d = traceDetail(events, k.turnIndex, k.toolCallId);
      const prompt = shortPrompt(d.prompt);
      return {
        ...k,
        prompt: prompt ? redactSecrets(prompt) : null,
        approval: k.kind === 'agent' ? (approvalText(d.permissions)?.slice(0, 400) ?? null) : null,
        at: d.startedAt,
        focusKey: d.toolCall ? `tool:${d.toolCall.toolCallId}` : (prompts.get(k.turnIndex) ?? null),
      };
    });
    const record: LandingRecord = {
      landingId: land.landingId,
      workspaceId: session.workspaceId,
      sessionId: session.id,
      sessionTitle: redactSecrets(session.title),
      agentId: session.agentId,
      mode: land.mode,
      commit: land.mode === 'commit' ? land.commit : null,
      commits: commits.split('\n').map((c) => c.trim()).filter(Boolean),
      patchId,
      landedAt: new Date().toISOString(),
      hunks,
      origins,
      truncated,
    };
    this.repos.landingBlame.insert(record);
    return record;
  }

  /** Blame for a file of the checkout, each line tied to the landing it came from, or to none. */
  async blame(workspaceId: string, path: string): Promise<LandedBlame> {
    const workspace = this.repos.workspaces.get(workspaceId);
    if (!workspace) throw new RpcError('not_found', 'That repository is not open in ADE.');
    const cwd = workspace.rootPath;
    const r = await gitOutput(['blame', '--porcelain', '--', path], { cwd, timeoutMs: 60_000 });
    let entries: BlameEntry[];
    if (r.code === 0) entries = parseBlamePorcelain(r.stdout, LANDED_BLAME_LIMITS.blameLines + 1);
    else {
      // A file Git does not know yet (an applied landing that added it) has no history: every line is uncommitted.
      const fresh = await untracked(cwd, path);
      if (!fresh) throw new RpcError('failed', `Git cannot show who wrote ${path}: ${r.stderr.replace(/^fatal: /, '').trim()}`);
      entries = fresh;
    }
    const truncated = entries.length > LANDED_BLAME_LIMITS.blameLines;
    if (truncated) entries.length = LANDED_BLAME_LIMITS.blameLines;
    const records = this.repos.landingBlame.forWorkspace(workspaceId);
    let ids = new Map<string, string>();
    if (records.some((l) => l.patchId)) {
      const hashes = [...new Set(entries.map((e) => e.hash).filter((h) => !isUncommitted(h)))].slice(0, LANDED_BLAME_LIMITS.blameCommits);
      if (hashes.length) {
        const diffs = await git(['diff-tree', '--stdin', '--root', '-p', ...DIFF_FLAGS, '-U3'], { cwd, input: `${hashes.join('\n')}\n` }).catch(() => '');
        ids = await patchIds(cwd, diffs).catch(() => new Map<string, string>());
      }
    }
    const matched = matchBlame(path, entries, ids, records);
    const used = new Map<number, number>();
    const landings: LandedBlameLanding[] = [];
    const lines = matched.map((m) => {
      let landing: number | null = null;
      if (m.landing !== null) {
        landing = used.get(m.landing) ?? null;
        if (landing === null) {
          const l = records[m.landing]!;
          const session = this.repos.sessions.get(l.sessionId);
          landing = landings.length;
          used.set(m.landing, landing);
          landings.push({
            landingId: l.landingId,
            sessionId: l.sessionId,
            sessionTitle: session ? redactSecrets(session.title) : l.sessionTitle,
            agentId: l.agentId,
            mode: l.mode,
            landedAt: l.landedAt,
            sessionKept: !!session,
            origins: l.origins,
          });
        }
      }
      const e = m.entry;
      return { line: e.line, text: e.text, hash: e.hash, summary: e.summary, author: e.author, time: e.time, match: m.match, landing, origin: m.origin };
    });
    return { path, lines, landings, truncated };
  }
}
