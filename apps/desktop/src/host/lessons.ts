import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LessonOccasion } from '@ade/contracts';
import {
  LESSON_LIMITS,
  LessonAdviceSettings,
  RpcError,
  redactSecrets,
  TRANSIENT_EVENTS,
  type DistributiveOmit,
  type InstructionStatus,
  type Lesson,
  type LessonAdvice,
  type LessonDraft,
  type LessonFiles,
  type LessonRehearsal,
  type LessonScope,
  type NewSessionEvent,
  type Session,
  type SessionEvent,
} from '@ade/contracts';
import {
  givenTitle,
  applyLessonsBlock,
  commandsOf,
  foldCorrections,
  hasLessonsBlock,
  importsAgents,
  lessonEvidence,
  lessonPatternMatches,
  lessonsThatApply,
  notFollowedText,
  rehearseLesson,
  standingNotesBlock,
  suggestLessons,
  type LessonDismissed,
} from '@ade/session-core';
import type { EventBus } from './bus.ts';

type EventInput = DistributiveOmit<NewSessionEvent, 'sessionId'>;

/** ED-05: how many events the correction history and the rehearsal read (newest first). */
export const LESSON_HISTORY_EVENTS = 6_000;
export const LESSON_ADVICE_SETTING = 'lessonAdvice';
export const lessonsKey = (workspaceId: string) => `lessons.${workspaceId}`;
/** The lessons for all workspaces. Workspace ids are UUIDs, so no workspace has this key. */
export const APP_LESSONS_KEY = 'lessons.app';
export const lessonsDismissedKey = (workspaceId: string) => `lessons.dismissed.${workspaceId}`;

const CORRECTION_EVENTS = ['user.message', 'permission.decided', 'turn.ended', 'notice'] as const;
const COMMAND_EVENTS = ['command.started', 'permission.requested'] as const;

export interface LessonDeps {
  bus: EventBus;
  events(workspaceId: string, types: readonly SessionEvent['type'][], limit: number): SessionEvent[];
  session(sessionId: string): Session | null;
  workspaceRoot(workspaceId: string): string;
  settings: { get<T>(key: string, fallback: T): T; set(key: string, value: unknown): void; raw(key: string): unknown };
  /** `SessionService.record`. */
  record(sessionId: string, event: EventInput, turnId: string | null): unknown;
  instructionStatus(root: string): Promise<InstructionStatus>;
  audit(entry: { workspaceId: string | null; sessionId: string | null; actor: string; action: string; detail: Record<string, unknown> }): void;
  now(): number;
}

const clean = (t: string) => redactSecrets(t.replace(/\s+/g, ' ').trim()).slice(0, LESSON_LIMITS.text);
const cleanPattern = (p: string | null) => {
  const t = p?.trim() ?? '';
  return t && redactSecrets(t) === t ? t.slice(0, LESSON_LIMITS.pattern) : null;
};

/**
 * ED-05: lessons. Suggestions come from the user's own corrections in the stored events (pure folds in
 * `session-core`); a lesson exists only after the user presses Add lesson. Lessons reach agents with the first
 * prompt (see `notesFor`) or through a marked AGENTS.md block (`writeFiles`). The watch never blocks or answers
 * anything: it adds one "Lesson not followed" notice per lesson per turn.
 */
export class LessonService {
  private readonly turns = new Map<string, string>();
  private readonly flagged = new Set<string>();
  private readonly off: () => void;

  constructor(private readonly deps: LessonDeps) {
    this.off = deps.bus.on('session.event', (e) => this.onEvent(e));
  }

  dispose(): void {
    this.off();
  }

  private scoped(workspaceId: string | null, scope: LessonScope): Lesson[] {
    if (scope === 'workspace' && !workspaceId) return [];
    const key = scope === 'app' ? APP_LESSONS_KEY : lessonsKey(workspaceId!);
    // The scope is where a lesson is stored; those from before scopes have none of their own.
    return this.deps.settings.get<Lesson[]>(key, []).map((l) => ({ ...l, scope }));
  }

  private store(workspaceId: string | null, scope: LessonScope, lessons: Lesson[]): void {
    if (scope === 'app') this.deps.settings.set(APP_LESSONS_KEY, lessons);
    else if (workspaceId) this.deps.settings.set(lessonsKey(workspaceId), lessons);
  }

  /** The lessons for all workspaces, then the workspace's own (none without a workspace). */
  list(workspaceId: string | null): Lesson[] {
    return [...this.scoped(workspaceId, 'app'), ...this.scoped(workspaceId, 'workspace')];
  }

  private check(workspaceId: string | null, l: Pick<Lesson, 'scope' | 'route'>): void {
    if (l.scope === 'workspace' && !workspaceId) throw new RpcError('invalid', 'Open a workspace first, or keep the lesson for all workspaces.');
    if (l.scope === 'app' && l.route !== 'first-prompt') throw new RpcError('invalid', 'A lesson for all workspaces goes with the first prompt: AGENTS.md belongs to one repository.');
  }

  private room(scope: LessonScope, count: number): void {
    if (count > LESSON_LIMITS.lessons)
      throw new RpcError('invalid', `${scope === 'app' ? 'There are already' : 'This workspace already has'} ${LESSON_LIMITS.lessons} lessons${scope === 'app' ? ' for all workspaces' : ''}. Remove one first.`);
  }

  /** Changes the counters of the lessons in `ids`, wherever they are stored. */
  private count(workspaceId: string, ids: ReadonlySet<string>, change: (l: Lesson) => Lesson): void {
    for (const scope of ['app', 'workspace'] as const) {
      const list = this.scoped(workspaceId, scope);
      if (list.some((l) => ids.has(l.id))) this.store(workspaceId, scope, list.map((l) => (ids.has(l.id) ? change(l) : l)));
    }
  }

  /**
   * Saves edits, switches, moves to the other scope and removals; `lessons` is the whole `list`. Texts and patterns
   * are redacted; bookkeeping comes from what is stored. A moved lesson counts from now, as the watch must not blame
   * sessions that started before it applied to them.
   */
  save(workspaceId: string | null, lessons: Lesson[]): void {
    const stored = new Map(this.list(workspaceId).map((l) => [l.id, l]));
    const next = lessons
      .map((l) => {
        const was = stored.get(l.id);
        this.check(workspaceId, l);
        return {
          ...(was ?? l),
          scope: l.scope,
          text: clean(l.text) || (was?.text ?? ''),
          route: l.route,
          pattern: cleanPattern(l.pattern),
          enabled: l.enabled,
          ...(was && was.scope !== l.scope ? { createdAt: new Date(this.deps.now()).toISOString() } : {}),
        };
      })
      .filter((l) => l.text);
    const of = (scope: LessonScope) => next.filter((l) => l.scope === scope);
    for (const scope of ['app', 'workspace'] as const) this.room(scope, of(scope).length);
    for (const scope of ['app', 'workspace'] as const) this.store(workspaceId, scope, of(scope));
    this.deps.audit({ workspaceId, sessionId: null, actor: 'user', action: 'lessons.saved', detail: { lessons: next.map((l) => ({ id: l.id, scope: l.scope, route: l.route, enabled: l.enabled, pattern: l.pattern })) } });
  }

  private enabled(): boolean {
    const parsed = LessonAdviceSettings.safeParse(this.deps.settings.raw(LESSON_ADVICE_SETTING) ?? {});
    return parsed.success ? parsed.data.enabled : true;
  }

  private corrections(workspaceId: string) {
    return foldCorrections(this.deps.events(workspaceId, CORRECTION_EVENTS, LESSON_HISTORY_EVENTS), (id) => {
      const s = this.deps.session(id);
      return s ? { title: givenTitle(s), agentId: s.agentId } : null;
    });
  }

  private dismissed(workspaceId: string): LessonDismissed {
    return this.deps.settings.get<LessonDismissed>(lessonsDismissedKey(workspaceId), {});
  }

  advice(workspaceId: string): LessonAdvice {
    if (!this.enabled()) return { suggestions: [] };
    return { suggestions: suggestLessons(this.corrections(workspaceId), this.list(workspaceId), this.dismissed(workspaceId)) };
  }

  /**
   * Add lesson: from a suggestion (its occasions are recomputed here) or, with key "manual", without evidence.
   * `occasions`: where a lesson that does not come from corrections was learned (PL-23: a loop's rounds).
   */
  adopt(workspaceId: string | null, key: string, draft: LessonDraft, occasions: LessonOccasion[] = []): Lesson {
    const scope = draft.scope ?? 'workspace';
    this.check(workspaceId, { scope, route: draft.route });
    const lessons = this.scoped(workspaceId, scope);
    this.room(scope, lessons.length + 1);
    const text = clean(draft.text);
    if (!text) throw new RpcError('invalid', 'Write the lesson first.');
    const evidence = key === 'manual' || !workspaceId ? { count: occasions.length, occasions } : lessonEvidence(this.corrections(workspaceId), key);
    const lesson: Lesson = {
      id: randomUUID(),
      scope,
      text,
      route: draft.route,
      pattern: cleanPattern(draft.pattern),
      enabled: true,
      occasions: evidence.occasions,
      createdAt: new Date(this.deps.now()).toISOString(),
      lastSentAt: null,
      sent: 0,
      notFollowed: 0,
      lastNotFollowedAt: null,
    };
    this.store(workspaceId, scope, [...lessons, lesson]);
    this.deps.audit({ workspaceId, sessionId: null, actor: 'user', action: 'lessons.adopted', detail: { id: lesson.id, key, scope, route: lesson.route, pattern: lesson.pattern, occasions: evidence.count } });
    return lesson;
  }

  dismiss(workspaceId: string, key: string, forever: boolean): void {
    const at = lessonEvidence(this.corrections(workspaceId), key).count;
    this.deps.settings.set(lessonsDismissedKey(workspaceId), { ...this.dismissed(workspaceId), [key]: { forever, at } });
    this.deps.audit({ workspaceId, sessionId: null, actor: 'user', action: 'lessons.suggestion.dismissed', detail: { key, forever } });
  }

  rehearse(workspaceId: string, pattern: string): LessonRehearsal {
    return rehearseLesson(pattern, commandsOf(this.deps.events(workspaceId, COMMAND_EVENTS, LESSON_HISTORY_EVENTS)));
  }

  /** The enabled lessons that go with first prompts in this workspace, in the order agents get them. */
  forPrompts(workspaceId: string): Lesson[] {
    return lessonsThatApply(this.list(workspaceId).filter((l) => l.route === 'first-prompt'));
  }

  /**
   * The standing notes for a new session: the enabled first-prompt lessons, or only `ids` among them. Counts each
   * as sent. Null when there is nothing to send.
   */
  notesFor(workspaceId: string, ids: string[] | undefined): { text: string; ids: string[] } | null {
    const chosen = this.forPrompts(workspaceId).filter((l) => !ids || ids.includes(l.id));
    const text = standingNotesBlock(chosen.map((l) => l.text));
    if (!text) return null;
    const at = new Date(this.deps.now()).toISOString();
    const sent = new Set(chosen.map((l) => l.id));
    this.count(workspaceId, sent, (l) => ({ ...l, sent: l.sent + 1, lastSentAt: at }));
    return { text, ids: [...sent] };
  }

  /**
   * Writes the enabled instruction-file lessons into the marked block of AGENTS.md in the checkout (and CLAUDE.md
   * when asked or when it already has a block). Only the block changes; nothing is committed.
   */
  async writeFiles(workspaceId: string, alsoClaude: boolean): Promise<LessonFiles> {
    const root = this.deps.workspaceRoot(workspaceId);
    const texts = this.scoped(workspaceId, 'workspace')
      .filter((l) => l.enabled && l.route === 'instruction-files')
      .map((l) => l.text);
    const read = (name: string) => {
      const p = join(root, name);
      return existsSync(p) ? readFileSync(p, 'utf8') : null;
    };
    const changed: string[] = [];
    const write = (name: string) => {
      const before = read(name);
      const after = applyLessonsBlock(before, texts);
      if (after === null || after === before) return;
      writeFileSync(join(root, name), after, 'utf8');
      changed.push(name);
    };
    write('AGENTS.md');
    const claude = read('CLAUDE.md');
    if (claude !== null && !importsAgents(claude) && (alsoClaude || hasLessonsBlock(claude))) write('CLAUDE.md');
    const claudeNow = read('CLAUDE.md');
    const status = await this.deps.instructionStatus(root);
    const readers = status.agents.filter((a) => a.files.some((f) => f.scope === 'project' && f.path === 'AGENTS.md')).map((a) => a.agentId);
    if (changed.length) this.deps.audit({ workspaceId, sessionId: null, actor: 'user', action: 'lessons.files.written', detail: { files: changed, lessons: texts.length } });
    return {
      changed,
      readers,
      claudeSeparate: claudeNow !== null && !importsAgents(claudeNow) && !hasLessonsBlock(claudeNow) && texts.length > 0,
      lessons: texts.length,
    };
  }

  // ------------------------------------------------------------------ watch

  private onEvent(e: SessionEvent) {
    if (TRANSIENT_EVENTS.has(e.type)) return;
    if (e.type === 'turn.started') {
      this.turns.set(e.sessionId, e.turnId);
      return;
    }
    if (e.type === 'turn.ended') {
      this.turns.delete(e.sessionId);
      for (const k of this.flagged) if (k.startsWith(`${e.turnId}:`)) this.flagged.delete(k);
      return;
    }
    const req =
      e.type === 'command.started'
        ? { kind: 'execute' as const, title: e.command, detail: e.command }
        : e.type === 'permission.requested' && e.kind === 'execute'
          ? { kind: e.kind, title: e.title, detail: e.detail }
          : null;
    if (!req) return;
    const session = this.deps.session(e.sessionId);
    if (!session) return;
    const turnId = this.turns.get(e.sessionId) ?? null;
    const hits = lessonsThatApply(this.list(session.workspaceId)).filter((l) => l.pattern && session.createdAt >= l.createdAt && lessonPatternMatches(l.pattern, req) && !this.flagged.has(`${turnId}:${l.id}`));
    if (!hits.length) return;
    const at = new Date(this.deps.now()).toISOString();
    for (const l of hits) {
      this.flagged.add(`${turnId}:${l.id}`);
      this.deps.record(e.sessionId, { type: 'notice', level: 'warning', text: notFollowedText(l.text) }, turnId);
    }
    // Reads the lists again: recording the notice may have run other listeners that changed them.
    this.count(session.workspaceId, new Set(hits.map((l) => l.id)), (l) => ({ ...l, notFollowed: l.notFollowed + 1, lastNotFollowedAt: at }));
  }
}
