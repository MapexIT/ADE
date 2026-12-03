import { realpathSync } from 'node:fs';
import { posix } from 'node:path';
import { RpcError, TRANSIENT_EVENTS, type AcceptanceRunResult, type AcceptanceView, type CheckResult, type DistributiveOmit, type NewSessionEvent, type RunConfig, type SessionEvent, type SessionEventType } from '@ade/contracts';
import { changedFiles, fileAt, looksBinary } from '@ade/git';
import {
  acceptanceFrom,
  acceptanceOpenLines,
  applyEvidence,
  asksForEvidence,
  buildView,
  classifyCommand,
  closingText,
  criteriaFrom,
  emptyEvidence,
  filteredCommand,
  isTerminal,
  isTestPath,
  judgeCitation,
  parseEvidenceBlock,
  repoPath,
  sessionSeen,
  typedCriteria,
  type EvidenceState,
  type Judged,
  type RunSeen,
} from '@ade/session-core';
import type { EventBus } from './bus.ts';
import type { ChecksService } from './checks.ts';
import type { Repositories } from './repositories.ts';
import type { WorkItemService } from './work-items.ts';

type EventInput = DistributiveOmit<NewSessionEvent, 'sessionId'>;

/** The events the view is folded from: the `acceptance.*` events and what RV-16's evidence fold reads. */
export const ACCEPTANCE_EVENTS: readonly SessionEventType[] = [
  'acceptance.set',
  'acceptance.evidence',
  'acceptance.checked',
  'turn.started',
  'turn.ended',
  'agent.message',
  'tool.call',
  'tool.update',
  'command.started',
  'command.exited',
  'run.finished',
];

/** How long the work item lookup at session start may take before the first prompt is used instead. */
const LOOKUP_MS = 8_000;
const MAX_RANGES = 400;

export interface AcceptanceDeps {
  repos: Repositories;
  bus: EventBus;
  /** `SessionService.record`: stores and publishes an event. */
  record(sessionId: string, event: EventInput, turnId?: string | null): unknown;
  workItems: Pick<WorkItemService, 'get'>;
  checks: Pick<ChecksService, 'runConfig' | 'configFolder' | 'settings'>;
  /** RV-23's range: the session's base and a fresh snapshot of its worktree. Throws when the session has ended. */
  allTurnsRange(sessionId: string): Promise<{ from: string; to: string; worktree: string }>;
}

/**
 * RV-24: acceptance evidence. Sets a session's criteria from its work item or first prompt when it starts, reads the
 * `ade-evidence` block from each turn's closing statement (RV-16's fold), and checks every citation against the newest
 * checkpoint and the stored events when asked, with no model call. Criteria, evidence and the user's ticks are session
 * events; nothing here sends a message, blocks a landing or changes a file.
 */
export class AcceptanceService {
  private readonly states = new Map<string, EvidenceState>();
  /** An "Ask for proof" message waits for its turn; the turn it started answers it. */
  private readonly pendingAsk = new Set<string>();
  private readonly askedTurns = new Map<string, string>();
  private readonly deriving = new Set<string>();
  private readonly running = new Set<string>();
  /** `changedFiles` between two checkpoints never changes; kept per pair. */
  private readonly ranges = new Map<string, string[]>();
  private readonly off: () => void;
  private disposed = false;

  constructor(private readonly deps: AcceptanceDeps) {
    this.off = deps.bus.on('session.event', (e) => this.onEvent(e));
  }

  dispose(): void {
    this.disposed = true;
    this.off();
  }

  /** The criteria and what each one reads now. */
  async get(sessionId: string): Promise<AcceptanceView> {
    const session = this.deps.repos.sessions.require(sessionId);
    const events = this.deps.repos.events.listOfTypes(sessionId, ACCEPTANCE_EVENTS);
    const fold = acceptanceFrom(events);
    const cited = [...(fold.evidence?.entries ?? [])].filter((e) => e.number <= fold.criteria.length);
    if (!cited.length) return buildView(fold, new Map());
    const judged = new Map<number, Judged>();
    const range = await this.range(sessionId).catch(() => null);
    if (!range) {
      for (const e of cited) {
        judged.set(
          e.number,
          e.citation.kind === 'test' || e.citation.kind === 'code'
            ? { status: 'broken', detail: 'Citation not checked: the session has no checkpoint to check it against.', target: null }
            : judgeCitation(e.citation, { text: null, baseText: null, runs: [], lastChange: null }),
        );
      }
      return buildView(fold, judged);
    }
    const { cwd, from, to, roots } = range;
    const seen = sessionSeen(events, roots);
    const history = new Map(this.deps.repos.runs.history(session.workspaceId).map((r) => [r.id, r]));
    const ade: RunSeen[] = seen.runs.flatMap((r) => {
      const run = history.get(r.runId);
      return run ? [{ command: run.command.join(' '), ok: r.exitCode === 0, result: r.exitCode === null ? 'stopped' : `exit ${r.exitCode}`, seq: r.seq }] : [];
    });
    const runs = [...seen.commands, ...ade].sort((a, b) => a.seq - b.seq);
    const lastChange = await this.lastChanges(sessionId, cwd, seen.turns);
    const sessionFiles = (await changedFiles(cwd, from, to).catch(() => [])).map((c) => c.path).filter((p) => !isTestPath(p));
    const text = async (commit: string, path: string) => {
      const buf = await fileAt(cwd, commit, path).catch(() => null);
      return buf && !looksBinary(buf) ? buf.toString('utf8') : null;
    };
    for (const e of cited) {
      const c = e.citation;
      if (c.kind !== 'test' && c.kind !== 'code') {
        judged.set(e.number, judgeCitation(c, { text: null, baseText: null, runs: [], lastChange: null }));
        continue;
      }
      const file = repoPath(c.file, roots) ?? c.file.replace(/\\/g, '/');
      const cite = { ...c, file };
      if (c.kind === 'code') {
        judged.set(e.number, judgeCitation(cite, { text: await text(to, file), baseText: await text(from, file), runs: [], lastChange: null }));
        continue;
      }
      // A test covers its own file and, since ADE cannot tell which code a test exercises, every file the session changed.
      const covered = [file, ...sessionFiles];
      const last = covered.reduce<number | null>((max, p) => {
        const at = lastChange.get(p);
        return at !== undefined && (max === null || at > max) ? at : max;
      }, null);
      judged.set(e.number, judgeCitation(cite, { text: await text(to, file), baseText: null, runs, lastChange: last }));
    }
    return buildView(fold, judged);
  }

  /** Typed or edited criteria (an empty list removes them). */
  async set(sessionId: string, criteria: readonly string[]): Promise<AcceptanceView> {
    this.deps.repos.sessions.require(sessionId);
    const clean = criteria.flatMap((c) => typedCriteria(c).slice(0, 1)).slice(0, 30);
    this.deps.record(sessionId, { type: 'acceptance.set', criteria: clean, source: 'typed' });
    return this.get(sessionId);
  }

  /** The user's own tick, with an optional note. */
  async check(sessionId: string, number: number, on: boolean, note: string | null): Promise<AcceptanceView> {
    const fold = acceptanceFrom(this.deps.repos.events.listOfTypes(sessionId, ['acceptance.set']));
    if (number > fold.criteria.length) throw new RpcError('not_found', 'That criterion no longer exists.');
    this.deps.record(sessionId, { type: 'acceptance.checked', number, on, note: on && note ? note.slice(0, 500) : null });
    return this.get(sessionId);
  }

  /** Criteria not shown, one line each, for the land and merge confirmations and the audit entry. Never throws. */
  async openLines(sessionId: string): Promise<string[]> {
    try {
      return acceptanceOpenLines(await this.get(sessionId));
    } catch {
      return [];
    }
  }

  /**
   * Run cited tests: each cited test file goes to the run configuration that runs tests in its folder (a check
   * first), narrowed to the cited tests where the runner takes a filter, else the whole configuration, and says so.
   */
  async runCited(sessionId: string): Promise<AcceptanceRunResult> {
    const session = this.deps.repos.sessions.require(sessionId);
    if (!session.worktreePath || isTerminal(session.state)) throw new RpcError('session_ended', 'This session has no worktree to run tests in.');
    if (this.running.has(sessionId)) throw new RpcError('busy', 'The cited tests are already running.');
    const view = await this.get(sessionId);
    const tests = view.criteria.flatMap((c) => (c.citation?.kind === 'test' && c.status !== 'broken' ? [{ file: c.target?.path ?? c.citation.file, name: c.citation.name }] : []));
    if (!tests.length) throw new RpcError('no_tests', 'No criterion cites a test that exists.');
    const checkIds = new Set(this.deps.checks.settings(session.workspaceId).configIds);
    const configs = this.deps.repos.runs
      .configs(session.workspaceId)
      .filter((c) => classifyCommand(c.command.join(' ')).includes('tests'))
      .sort((a, b) => Number(checkIds.has(b.id)) - Number(checkIds.has(a.id)));
    if (!configs.length) throw new RpcError('no_test_config', 'No run configuration runs tests. Add one on the Run page first.');
    const groups = new Map<RunConfig, { file: string; name: string }[]>();
    for (const t of tests) {
      const folderOf = (c: RunConfig) => this.deps.checks.configFolder(sessionId, c).replace(/\\/g, '/').replace(/\/+$/, '');
      const inside = configs.filter((c) => !folderOf(c) || t.file.startsWith(`${folderOf(c)}/`)).sort((a, b) => folderOf(b).length - folderOf(a).length);
      const config = inside[0] ?? configs[0]!;
      const folder = folderOf(config);
      const list = groups.get(config) ?? [];
      list.push({ file: folder ? posix.relative(folder, t.file) : t.file, name: t.name });
      groups.set(config, list);
    }
    this.running.add(sessionId);
    const notes: string[] = [];
    try {
      for (const [config, list] of groups) {
        const { argv, filtered } = filteredCommand(config.command, list);
        const result: CheckResult = await this.deps.checks.runConfig(sessionId, config, argv);
        const n = list.length;
        const outcome = result.exitCode === 0 ? 'passed' : `failed (${result.exitCode === null ? 'stopped' : `exit ${result.exitCode}`})`;
        notes.push(
          filtered
            ? `${config.name}: ran ${n} cited test${n === 1 ? '' : 's'} with a name filter; ${outcome}.`
            : `${config.name}: this runner takes no filter ADE knows, so the whole configuration ran; ${outcome}.`,
        );
      }
    } finally {
      this.running.delete(sessionId);
    }
    return { view: await this.get(sessionId), notes };
  }

  // ---------------------------------------------------------------------------------------------- internals

  private async range(sessionId: string): Promise<{ cwd: string; from: string; to: string; roots: string[] }> {
    const session = this.deps.repos.sessions.require(sessionId);
    if (!session.baseCommit) throw new Error('no base');
    if (!isTerminal(session.state) && session.worktreePath) {
      const r = await this.deps.allTurnsRange(sessionId);
      const roots = [r.worktree];
      try {
        const real = realpathSync.native(r.worktree);
        if (real !== r.worktree) roots.push(real);
      } catch {
        // the worktree is gone; Git below fails and the citations are not checked
      }
      return { cwd: r.worktree, from: r.from, to: r.to, roots };
    }
    // An ended session: its newest checkpoint, read through the repository (checkpoint refs live there).
    const last = this.deps.repos.turns
      .list(sessionId)
      .filter((t) => t.endCheckpoint)
      .sort((a, b) => b.index - a.index)[0];
    const workspace = this.deps.repos.workspaces.get(session.workspaceId);
    if (!last?.endCheckpoint || !workspace) throw new Error('no checkpoint');
    return { cwd: workspace.rootPath, from: session.baseCommit, to: last.endCheckpoint, roots: session.worktreePath ? [session.worktreePath] : [] };
  }

  /** The seq of the last change per repository path: reported edits, and files Git shows a turn changed without one. */
  private async lastChanges(sessionId: string, cwd: string, turns: ReturnType<typeof sessionSeen>['turns']): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    const bump = (p: string, seq: number) => out.set(p, Math.max(out.get(p) ?? -1, seq));
    const byId = new Map(turns.map((t) => [t.turnId, t]));
    for (const t of turns) for (const [p, seq] of t.edits) bump(p, seq);
    for (const turn of this.deps.repos.turns.list(sessionId)) {
      const seen = byId.get(turn.id);
      if (!seen || seen.endSeq === null || !turn.startCheckpoint || !turn.endCheckpoint) continue;
      const key = `${turn.startCheckpoint}..${turn.endCheckpoint}`;
      let paths = this.ranges.get(key);
      if (!paths) {
        paths = (await changedFiles(cwd, turn.startCheckpoint, turn.endCheckpoint).catch(() => [])).flatMap((c) => (c.oldPath ? [c.path, c.oldPath] : [c.path]));
        if (this.ranges.size >= MAX_RANGES) this.ranges.delete(this.ranges.keys().next().value!);
        this.ranges.set(key, paths);
      }
      for (const p of paths) if (!seen.edits.has(p)) bump(p, seen.endSeq);
    }
    return out;
  }

  private onEvent(e: SessionEvent) {
    if (this.disposed || TRANSIENT_EVENTS.has(e.type)) return;
    const sessionId = e.sessionId;
    switch (e.type) {
      case 'user.message': {
        const text = e.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');
        if (asksForEvidence(text)) this.pendingAsk.add(sessionId);
        this.deriveOnce(sessionId, text);
        break;
      }
      case 'turn.started':
        if (this.pendingAsk.delete(sessionId)) this.askedTurns.set(sessionId, e.turnId);
        break;
      case 'session.state_changed':
        if (isTerminal(e.to)) {
          this.states.delete(sessionId);
          this.askedTurns.delete(sessionId);
          this.pendingAsk.delete(sessionId);
        }
        break;
      default:
        break;
    }
    const prev = this.states.get(sessionId) ?? emptyEvidence();
    const state = applyEvidence(prev, e);
    if (state !== prev) this.states.set(sessionId, state);
    if (e.type === 'turn.ended' && state.turnId === e.turnId) this.readEvidence(sessionId, e.turnId, state);
  }

  /** At the turn's end: the last `ade-evidence` block of its closing statement, or "none found" for an asked turn. */
  private readEvidence(sessionId: string, turnId: string, state: EvidenceState) {
    const asked = this.askedTurns.get(sessionId) === turnId;
    if (asked) this.askedTurns.delete(sessionId);
    const { found, entries } = parseEvidenceBlock(closingText(state));
    if (!found && !asked) return;
    if (!found && !acceptanceFrom(this.deps.repos.events.listOfTypes(sessionId, ['acceptance.set'])).criteria.length) return;
    try {
      this.deps.record(sessionId, { type: 'acceptance.evidence', turnId, turnIndex: state.turnIndex, found, entries }, turnId);
    } catch (err) {
      console.error('[host] acceptance evidence failed', err);
    }
  }

  /** On the session's first message: criteria from its work item's description, else from the message itself. */
  private deriveOnce(sessionId: string, prompt: string) {
    if (this.deriving.has(sessionId)) return;
    const messages = this.deps.repos.events.listOfTypes(sessionId, ['user.message', 'acceptance.set']);
    if (messages.some((m) => m.type === 'acceptance.set') || messages.filter((m) => m.type === 'user.message').length !== 1) return;
    const session = this.deps.repos.sessions.get(sessionId);
    if (!session) return;
    this.deriving.add(sessionId);
    void (async () => {
      try {
        let criteria: string[] = [];
        let source: 'work-item' | 'prompt' = 'prompt';
        if (session.workItemRef) {
          const timeout = new Promise<null>((done) => setTimeout(() => done(null), LOOKUP_MS).unref?.());
          const item = await Promise.race([this.deps.workItems.get(session.workItemRef), timeout]);
          criteria = item ? criteriaFrom(item.description) : [];
          if (criteria.length) source = 'work-item';
        }
        if (!criteria.length) criteria = criteriaFrom(prompt);
        if (!criteria.length || this.disposed) return;
        if (this.deps.repos.events.listOfTypes(sessionId, ['acceptance.set']).length) return; // the user typed some meanwhile
        this.deps.record(sessionId, { type: 'acceptance.set', criteria, source });
      } catch (err) {
        console.error('[host] acceptance criteria failed', err);
      } finally {
        this.deriving.delete(sessionId);
      }
    })();
  }
}
