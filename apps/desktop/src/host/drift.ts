import {
  DRIFT_LIMITS,
  DRIFT_TIMING,
  RpcError,
  type DriftFinding,
  type DriftPiece,
  type DriftPieces,
  type DriftPrompt,
  type DriftSide,
  type DriftSkipReason,
  type DriftView,
  type Session,
  type SessionEvent,
  type SessionEventOf,
} from '@ade/contracts';
import { blobSizes, changedEntries, fileAt, git, looksBinary } from '@ade/git';
import {
  driftAnalyse,
  baseDeclarations,
  driftFindings,
  driftFoundIds,
  driftInvolves,
  driftRange,
  driftSeenFold,
  driftSummary,
  driftWithStates,
  isTerminal,
  orderFindings,
  parseGrep,
  parsePatch,
  repositoryCandidates,
  repositoryFindings,
  repositoryPatterns,
  resolveIdentities,
  type DriftAnalysis,
  type DriftSessionInput,
  type RawDriftFinding,
} from '@ade/session-core';
import type { EventBus } from './bus.ts';
import type { Repositories } from './repositories.ts';

type DriftEvent = Omit<SessionEventOf<'drift.found'>, 'sessionId' | 'seq' | 'ts'> | Omit<SessionEventOf<'drift.seen'>, 'sessionId' | 'seq' | 'ts'>;
type WorktreeSession = Session & { worktreePath: string; baseCommit: string };

export interface DriftDeps {
  repos: Repositories;
  bus: EventBus;
  /** `SessionService.record`: stores and publishes an event. */
  record(sessionId: string, event: DriftEvent): unknown;
}

/** What one session's diff gives, cached per base and checkpoint (and the paths left out). */
interface Analysed {
  analysis: DriftAnalysis;
  baseDeclared: DriftSessionInput['baseDeclared'];
  repository: RawDriftFinding[];
  skipped: DriftSkipReason | null;
}

interface Pass {
  raw: RawDriftFinding[];
  sessions: { id: string; stillWorking: boolean }[];
  skipped: { sessionId: string; reason: DriftSkipReason }[];
  at: string;
  ranAt: number;
}

const CANDIDATE_STATES: ReadonlySet<Session['state']> = new Set(['working', 'waiting-on-user', 'ready']);
/** The lines Compare shows around a declaration or a use. */
const AROUND = 30;
const CONTEXT = 2;

/** The settings key with paths a workspace leaves out of drift (`{ leaveOut: string[] }`, folders end with `/`). */
export const driftSettingsKey = (workspaceId: string) => `drift.${workspaceId}`;

/**
 * PL-12 Drift. Off the turn path: a turn end in a workspace schedules one pass after 5 s of quiet, never sooner than
 * 30 s after the last pass and never while one runs; Integrate and window focus ask through `get(refresh)`, which
 * keeps the same 30 s limit. A pass reads one `git diff -U0 -M` per session (cached per base and checkpoint, so an
 * unchanged session costs nothing), one `git grep` at its base for Already in the repository (cached the same way),
 * and compares the parsed lines in memory (`session-core/drift.ts`). No model, no network, no agent-specific code.
 */
export class DriftService {
  private readonly cache = new Map<string, Analysed>();
  private readonly passes = new Map<string, Pass>();
  private readonly running = new Map<string, Promise<void>>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly offs: (() => void)[] = [];
  private disposed = false;
  /** Quiet time after a turn ends (tests shorten it). */
  debounceMs: number = DRIFT_TIMING.debounce;
  /** Minimum time between passes of one workspace (tests set 0). */
  minIntervalMs: number = DRIFT_TIMING.minInterval;
  grepTimeoutMs: number = DRIFT_TIMING.grepTimeout;
  /** Passes run so far (tests check that requests during a pass share it). */
  passCount = 0;

  constructor(private readonly deps: DriftDeps) {
    this.offs.push(deps.bus.on('session.event', (e) => this.onEvent(e)));
    this.offs.push(
      deps.bus.on('session.changed', ({ workspaceId, session }) => {
        // A session that ends leaves the comparison; its findings go with the next pass.
        if (isTerminal(session.state) && this.passes.get(workspaceId)?.sessions.some((s) => s.id === session.id)) this.schedule(workspaceId);
      }),
    );
  }

  dispose(): void {
    this.disposed = true;
    for (const off of this.offs) off();
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  /** Waits for scheduled and running passes of the workspace (tests). */
  async idle(workspaceId: string): Promise<void> {
    while (this.timers.has(workspaceId) || this.running.has(workspaceId)) {
      if (this.timers.has(workspaceId)) await new Promise((r) => setTimeout(r, 20));
      await this.running.get(workspaceId)?.catch(() => undefined);
    }
  }

  // ------------------------------------------------------------------------------------------- requests

  async get(workspaceId: string, refresh = false): Promise<DriftView> {
    if (!this.deps.repos.workspaces.get(workspaceId)) throw new RpcError('not_found', 'Unknown workspace');
    const last = this.passes.get(workspaceId);
    const running = this.running.get(workspaceId);
    if (running) await running.catch(() => undefined);
    else if (!last || (refresh && Date.now() - last.ranAt >= this.minIntervalMs)) await this.run(workspaceId);
    return this.view(workspaceId);
  }

  async forSession(sessionId: string): Promise<DriftView> {
    const s = this.requireSession(sessionId);
    const view = await this.get(s.workspaceId);
    return { ...view, findings: view.findings.filter((f) => driftInvolves(f, sessionId)) };
  }

  intended(findingId: string, sessionId: string): DriftView {
    const { finding, workspaceId } = this.requireFinding(findingId);
    if (!driftInvolves(finding, sessionId)) throw new RpcError('invalid', 'That finding does not name this session.');
    this.deps.record(sessionId, { type: 'drift.seen', findingId, hash: finding.hash });
    this.deps.bus.emit('drift.changed', { workspaceId });
    return this.view(workspaceId);
  }

  async pieces(findingId: string): Promise<DriftPieces> {
    const { finding } = this.requireFinding(findingId);
    const names = this.names(finding);
    const [a, b] = await Promise.all([this.piece(finding, finding.a, 'a', names), this.piece(finding, finding.b, 'b', names)]);
    return { a: a.piece, b: b.piece, cut: a.cut || b.cut };
  }

  /** The drafted message for one session of a finding. It is only returned: the renderer puts it in the message box. */
  async prompt(findingId: string, sessionId: string): Promise<DriftPrompt> {
    const { finding } = this.requireFinding(findingId);
    if (!driftInvolves(finding, sessionId)) throw new RpcError('invalid', 'That finding does not name this session.');
    const mineIsA = finding.a.sessionId === sessionId;
    const otherSide = mineIsA ? finding.b : finding.a;
    const mySide = mineIsA ? finding.a : finding.b;
    const names = this.names(finding);
    const other = otherSide.sessionId ? this.deps.repos.sessions.get(otherSide.sessionId) : null;
    const otherName = otherSide.sessionId ? (names.get(otherSide.sessionId) ?? 'another session') : 'the repository';
    const who = other ? `${otherName}${other.branch ? ` (branch ${other.branch})` : ''}` : otherName;
    const piece = await this.piece(finding, otherSide, mineIsA ? 'b' : 'a', names);
    const code = (p: DriftPiece) => `${p.path}${p.line ? ` from line ${p.line}` : ''}:\n\`\`\`\n${p.text}\n\`\`\``;
    const lines: string[] = ['ADE compared what the sessions in this repository have added and noticed possible drift. ADE compares text, not meaning, so this may be fine.', ''];
    switch (finding.kind) {
      case 'same-lines':
      case 'near-lines':
        lines.push(
          `Another session, ${who}, added ${finding.kind === 'same-lines' ? 'the same' : 'near-identical'} ${finding.lineCount} lines as your ${mySide.path} ${driftRange(mySide)}.`,
          code(piece.piece),
          'Check whether both are needed. If they do the same job, keep one shape and say which; do not edit the other session\'s files.',
        );
        break;
      case 'same-name':
        lines.push(`Another session, ${who}, also adds ${finding.name ?? ''}, as you do in ${mySide.path} line ${mySide.line}. Its version:`, code(piece.piece), 'Check whether the two should be one, and rename or reuse so they do not clash when both land.');
        break;
      case 'same-file':
        lines.push(`Another session, ${who}, also creates ${finding.a.path}. Its version:`, code(piece.piece), 'Both versions cannot land as they are. Check what each one is for.');
        break;
      case 'in-repository':
        lines.push(`The repository already has this at ${finding.b.path} ${driftRange(finding.b)} (at your base commit):`, code(piece.piece), `Your ${mySide.path} ${driftRange(mySide)} looks like the same thing. Consider reusing the existing code instead of a second copy.`);
        break;
      case 'removed-used':
        if (mineIsA) {
          lines.push(`Another session, ${who}, uses ${finding.name ?? ''} in its new code, which you remove or rename in ${mySide.path}. Its uses:`, code(piece.piece), 'Once both land, those uses break. Consider keeping the name or say what replaces it.');
        } else {
          lines.push(`Another session, ${who}, removes or renames ${finding.name ?? ''}, which your new code uses (${finding.places.map((p) => `${p.path} line ${p.line}`).join(', ')}). Its change:`, code(piece.piece), 'Once both land, your uses break. Check what replaces it.');
        }
        break;
      case 'same-request':
        lines.push(`Another session, ${who}, was started from the same request${finding.name ? ` (${finding.name})` : ''}. Its first prompt:`, '', piece.piece.text, '', 'Check that the two of you are not doing the same work twice.');
        break;
    }
    if (piece.cut) lines.push('', `(The code above was cut at ${Math.round(DRIFT_LIMITS.promptBytes / 1024)} KB.)`);
    return { text: lines.join('\n'), cut: piece.cut };
  }

  // ------------------------------------------------------------------------------------------- triggers

  private onEvent(e: SessionEvent) {
    if (this.disposed || e.type !== 'turn.ended') return;
    const s = this.deps.repos.sessions.get(e.sessionId);
    if (s && !s.inPlace && s.worktreePath) this.schedule(s.workspaceId);
  }

  private schedule(workspaceId: string) {
    if (this.disposed) return;
    const prev = this.timers.get(workspaceId);
    if (prev) clearTimeout(prev);
    const last = this.passes.get(workspaceId)?.ranAt ?? 0;
    const wait = Math.max(this.debounceMs, last + this.minIntervalMs - Date.now());
    const t = setTimeout(() => {
      this.timers.delete(workspaceId);
      const running = this.running.get(workspaceId);
      // Never while a pass runs: try again once it is done.
      if (running) {
        void running.catch(() => undefined).then(() => this.schedule(workspaceId));
        return;
      }
      void this.run(workspaceId).catch((err: unknown) => console.error('[host] drift failed', err));
    }, wait);
    t.unref?.();
    this.timers.set(workspaceId, t);
  }

  private run(workspaceId: string): Promise<void> {
    const existing = this.running.get(workspaceId);
    if (existing) return existing;
    const p = this.pass(workspaceId).finally(() => this.running.delete(workspaceId));
    this.running.set(workspaceId, p);
    return p;
  }

  // ------------------------------------------------------------------------------------------- the pass

  private candidates(workspaceId: string): { session: WorktreeSession; checkpoint: string }[] {
    const activity = (s: Session) => this.deps.repos.turns.list(s.id).at(-1)?.startedAt ?? s.createdAt;
    const out: { session: WorktreeSession; checkpoint: string; at: string }[] = [];
    for (const s of this.deps.repos.sessions.list(workspaceId)) {
      if (!CANDIDATE_STATES.has(s.state) || s.inPlace || s.loopRunId || !s.worktreePath || !s.baseCommit) continue;
      const checkpoint = this.lastCheckpoint(s.id);
      if (checkpoint) out.push({ session: s as WorktreeSession, checkpoint, at: activity(s) });
    }
    return out.sort((x, y) => y.at.localeCompare(x.at)).slice(0, DRIFT_LIMITS.sessions);
  }

  private async pass(workspaceId: string): Promise<void> {
    this.passCount++;
    const ranAt = Date.now();
    const leaveOut = this.leaveOut(workspaceId);
    const candidates = this.candidates(workspaceId);
    const groups = this.groups(workspaceId);
    const inputs: DriftSessionInput[] = [];
    const repository: RawDriftFinding[] = [];
    const skipped: Pass['skipped'] = [];
    for (const { session: s, checkpoint } of candidates) {
      const got = await this.analysed(s, checkpoint, leaveOut).catch((): Analysed => ({ analysis: driftAnalyse([]), baseDeclared: null, repository: [], skipped: 'failed' }));
      // The host may have been disposed while Git ran; its database is closed by then.
      if (this.disposed) return;
      if (got.skipped) skipped.push({ sessionId: s.id, reason: got.skipped });
      repository.push(...got.repository);
      inputs.push({
        id: s.id,
        analysis: got.analysis,
        baseDeclared: got.baseDeclared,
        prompt: this.firstPrompt(s.id),
        workItemRef: s.workItemRef,
        groups: [...(s.compareGroup ? [`compare:${s.compareGroup}`] : []), ...(groups.get(s.id) ?? [])],
      });
    }
    if (this.disposed) return;
    const raw = orderFindings([...driftFindings(inputs), ...repository]);
    const before = this.passes.get(workspaceId);
    this.passes.set(workspaceId, {
      raw,
      sessions: candidates.map(({ session: s }) => ({ id: s.id, stillWorking: s.state !== 'ready' })),
      skipped,
      at: new Date().toISOString(),
      ranAt,
    });
    this.recordFinds(workspaceId, raw);
    const sig = (p: Pass | undefined) => JSON.stringify(p ? [p.raw.map((f) => [f.id, f.hash, f.a, f.b]), p.sessions, p.skipped] : null);
    if (sig(before) !== sig(this.passes.get(workspaceId))) this.deps.bus.emit('drift.changed', { workspaceId });
  }

  /** Criterion 12: the first time a finding is found for a session, one `drift.found` on its newest turn's card. */
  private recordFinds(workspaceId: string, raw: RawDriftFinding[]) {
    const names = this.workspaceNames(workspaceId);
    const nameOf = (id: string | null) => (id ? (names.get(id) ?? 'Another session') : 'The repository');
    const ids = new Set(raw.flatMap((f) => [f.a.sessionId, f.b.sessionId]).filter((x): x is string => !!x));
    for (const sessionId of ids) {
      const known = driftFoundIds(this.deps.repos.events.listOfTypes(sessionId, ['drift.found']) as { type: string; findingIds?: string[] }[]);
      const fresh = raw.filter((f) => driftInvolves(f, sessionId) && !known.has(f.id));
      if (!fresh.length) continue;
      const summary = driftSummary(fresh[0]!, sessionId, nameOf).slice(0, 500);
      const turnId = this.deps.repos.turns.list(sessionId).at(-1)?.id ?? null;
      for (let i = 0; i < fresh.length; i += DRIFT_LIMITS.found) {
        this.deps.record(sessionId, { type: 'drift.found', turnId, findingIds: fresh.slice(i, i + DRIFT_LIMITS.found).map((f) => f.id), summary });
      }
    }
  }

  private async analysed(s: WorktreeSession, checkpoint: string, leaveOut: (p: string) => boolean): Promise<Analysed> {
    const key = `${s.id}|${s.baseCommit}|${checkpoint}|${this.leaveOutSig(s.workspaceId)}`;
    const hit = this.cache.get(key);
    if (hit) {
      // Least recently used goes first.
      this.cache.delete(key);
      this.cache.set(key, hit);
      return hit;
    }
    const cwd = s.worktreePath;
    const [patch, entries] = await Promise.all([
      git(['diff', '-U0', '-M', '--no-color', '--no-ext-diff', '--no-textconv', s.baseCommit, checkpoint, '--'], { cwd }),
      changedEntries(cwd, s.baseCommit, checkpoint),
    ]);
    const sizes = await blobSizes(cwd, entries.map((e) => e.newSha));
    const large = new Set(entries.filter((e) => (sizes.get(e.newSha) ?? 0) > DRIFT_LIMITS.fileBytes).map((e) => e.path));
    let analysis = driftAnalyse(parsePatch(patch), (p) => large.has(p) || leaveOut(p));
    let result: Analysed;
    if (analysis.addedLines > DRIFT_LIMITS.addedLines) {
      analysis = driftAnalyse([]);
      result = { analysis, baseDeclared: null, repository: [], skipped: 'too-large' };
    } else {
      result = await this.repository(s, analysis);
    }
    this.cache.set(key, result);
    while (this.cache.size > DRIFT_LIMITS.cache) this.cache.delete(this.cache.keys().next().value!);
    return result;
  }

  /** Already in the repository: one `git grep -F` at the base with the patterns on stdin, then the candidate files. */
  private async repository(s: WorktreeSession, analysis: DriftAnalysis): Promise<Analysed> {
    const patterns = repositoryPatterns(analysis);
    if (!patterns.length) return { analysis, baseDeclared: new Map(), repository: [], skipped: null };
    let out: string;
    try {
      out = await git(['grep', '-n', '-z', '-F', '-I', '--no-color', '-f', '-', s.baseCommit, '--'], {
        cwd: s.worktreePath,
        input: `${patterns.join('\n')}\n`,
        okCodes: [1],
        timeoutMs: this.grepTimeoutMs,
      });
    } catch {
      return { analysis, baseDeclared: null, repository: [], skipped: 'repository-not-checked' };
    }
    const hits = parseGrep(out, s.baseCommit);
    const baseDeclared = baseDeclarations(hits, [...analysis.declared.keys(), ...analysis.removed.keys()]);
    const files = new Map<string, string>();
    for (const path of repositoryCandidates(analysis, hits)) {
      const buf = await fileAt(s.worktreePath, s.baseCommit, path);
      if (buf && !looksBinary(buf) && buf.length <= DRIFT_LIMITS.fileBytes) files.set(path, buf.toString('utf8'));
    }
    const input: DriftSessionInput = { id: s.id, analysis, baseDeclared, prompt: '', workItemRef: null, groups: [] };
    return { analysis, baseDeclared, repository: repositoryFindings(input, files), skipped: null };
  }

  // ------------------------------------------------------------------------------------------- inputs

  private lastCheckpoint(sessionId: string): string | null {
    const turns = this.deps.repos.turns.list(sessionId);
    for (let i = turns.length - 1; i >= 0; i--) {
      const t = turns[i]!;
      if (t.endCheckpoint) return t.endCheckpoint;
      if (t.startCheckpoint) return t.startCheckpoint;
    }
    return null;
  }

  private firstPrompt(sessionId: string): string {
    const first = this.deps.repos.events.listOfTypes(sessionId, ['user.message'])[0];
    if (first?.type !== 'user.message') return '';
    return first.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');
  }

  /**
   * Bulk starts (CO-15, settings `bulk.runs`) and workflow runs (`workflow_runs.state_json`) are not on the session row;
   * PL-03 compare runs are (`compareGroup`). Sessions in one group were started together on purpose.
   */
  private groups(workspaceId: string): Map<string, string[]> {
    const out = new Map<string, string[]>();
    const add = (sessionId: string | null | undefined, group: string) => {
      if (!sessionId) return;
      const list = out.get(sessionId) ?? [];
      list.push(group);
      out.set(sessionId, list);
    };
    const runs = this.deps.repos.settings.get<{ id: string; workspaceId: string; items?: { sessionId?: string | null }[] }[]>('bulk.runs', []);
    for (const run of Array.isArray(runs) ? runs : []) {
      if (run.workspaceId !== workspaceId) continue;
      for (const item of run.items ?? []) add(item.sessionId, `bulk:${run.id}`);
    }
    for (const run of this.deps.repos.workflowRuns.list(workspaceId)) {
      const nodes = (run.state as { nodes?: Record<string, { sessionId?: string | null }> } | null)?.nodes ?? {};
      for (const n of Object.values(nodes)) add(n.sessionId, `workflow:${run.id}`);
    }
    return out;
  }

  private leaveOutList(workspaceId: string): string[] {
    const v = this.deps.repos.settings.get<{ leaveOut?: unknown } | null>(driftSettingsKey(workspaceId), null);
    return Array.isArray(v?.leaveOut) ? v.leaveOut.filter((x): x is string => typeof x === 'string' && x.length > 0) : [];
  }

  private leaveOutSig(workspaceId: string): string {
    return this.leaveOutList(workspaceId).join('\u0000');
  }

  private leaveOut(workspaceId: string): (path: string) => boolean {
    const list = this.leaveOutList(workspaceId);
    return (path) => list.some((p) => (p.endsWith('/') ? path.startsWith(p) : path === p || path.startsWith(`${p}/`)));
  }

  // ------------------------------------------------------------------------------------------- views

  private view(workspaceId: string): DriftView {
    const pass = this.passes.get(workspaceId);
    if (!pass) return { workspaceId, sessions: [], findings: [], skipped: [], at: '' };
    const seenEvents = pass.sessions.flatMap((s) => this.deps.repos.events.listOfTypes(s.id, ['drift.seen'])) as { type: string; findingId?: string; hash?: string }[];
    return { workspaceId, sessions: pass.sessions, findings: driftWithStates(pass.raw, driftSeenFold(seenEvents)), skipped: pass.skipped, at: pass.at };
  }

  private requireSession(sessionId: string): Session {
    const s = this.deps.repos.sessions.get(sessionId);
    if (!s) throw new RpcError('not_found', 'No such session.');
    return s;
  }

  private requireFinding(findingId: string): { finding: DriftFinding; workspaceId: string } {
    for (const [workspaceId] of this.passes) {
      const finding = this.view(workspaceId).findings.find((f) => f.id === findingId);
      if (finding) return { finding, workspaceId };
    }
    throw new RpcError('not_found', 'That drift finding is no longer listed. Compare again.');
  }

  private workspaceNames(workspaceId: string): Map<string, string> {
    const all = this.deps.repos.sessions.list(workspaceId);
    return new Map([...resolveIdentities(all)].map(([id, r]) => [id, r.name]));
  }

  private names(f: DriftFinding): Map<string, string> {
    const id = f.a.sessionId ?? f.b.sessionId;
    const s = id ? this.deps.repos.sessions.get(id) : null;
    return s ? this.workspaceNames(s.workspaceId) : new Map();
  }

  /** One side's text for Compare and the drafted message, capped at 40 KB. */
  private async piece(f: DriftFinding, side: DriftSide, which: 'a' | 'b', names: Map<string, string>): Promise<{ piece: DriftPiece; cut: boolean }> {
    const owner = side.sessionId ? this.deps.repos.sessions.get(side.sessionId) : f.a.sessionId ? this.deps.repos.sessions.get(f.a.sessionId) : null;
    const title = side.sessionId ? (names.get(side.sessionId) ?? 'Session') : 'The repository at the base';
    const empty = (text: string) => ({ piece: { title, path: side.path, line: side.line, text }, cut: false });
    if (!owner?.worktreePath || !owner.baseCommit) return empty('This session is no longer available.');
    if (f.kind === 'same-request') return empty(this.firstPrompt(owner.id) || '(No prompt was stored.)');
    // The repository side, and the removed declaration, are read at the base; everything else at the newest checkpoint.
    const atBase = side.sessionId === null || (f.kind === 'removed-used' && which === 'a');
    const commit = atBase ? owner.baseCommit : this.lastCheckpoint(owner.id);
    if (!commit) return empty('');
    const worktree = owner.worktreePath;
    const read = async (path: string) => {
      const buf = await fileAt(worktree, commit, path);
      return buf && !looksBinary(buf) ? buf.toString('utf8').split('\n').map((l) => l.replace(/\r$/, '')) : null;
    };
    let text: string;
    if (f.kind === 'removed-used' && which === 'b') {
      const parts: string[] = [];
      for (const p of f.places) {
        const lines = await read(p.path);
        parts.push(lines ? `${p.path} line ${p.line}:\n${lines.slice(Math.max(0, p.line - 1 - CONTEXT), p.line + CONTEXT).join('\n')}` : `${p.path} line ${p.line}`);
      }
      text = parts.join('\n\n');
      const cut = Buffer.byteLength(text, 'utf8') > DRIFT_LIMITS.promptBytes;
      return { piece: { title, path: side.path, line: side.line, text: cut ? capBytes(text) : text }, cut };
    }
    const all = await read(side.path);
    if (!all) return empty('This file is not available as text.');
    if (f.kind === 'same-file') text = all.join('\n');
    else if (side.lines <= 1) text = all.slice(Math.max(0, side.line - 1), side.line - 1 + AROUND).join('\n');
    else text = all.slice(Math.max(0, side.line - 1), side.line - 1 + side.lines).join('\n');
    const cut = Buffer.byteLength(text, 'utf8') > DRIFT_LIMITS.promptBytes;
    if (cut) text = capBytes(text);
    return { piece: { title, path: side.path, line: side.line, text }, cut };
  }
}

/** The text cut to 40 KB of UTF-8 (a character split at the end is dropped). */
function capBytes(text: string): string {
  return Buffer.from(text, 'utf8').subarray(0, DRIFT_LIMITS.promptBytes).toString('utf8').replace(/�$/, '');
}
