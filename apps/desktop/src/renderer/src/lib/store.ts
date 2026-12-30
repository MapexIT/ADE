import type { AgentId, AgentStatus, NeedsYouItem, PermissionProfile, PromptBlock, RuleAdvice, RuleSuggestion, Session, SessionEvent, SessionUsage, Turn, WorkItem, Workspace } from '@ade/contracts';
import { applyActivityAll, applyEvent, applyStepAll, emptyActivity, emptySteps, fillItems, outlineItems, storedKey, type Activity, type OpenedSession, type SessionView, type StepFold, type TimelineItem } from '@ade/session-core';
import { create, type StateCreator } from 'zustand';
import { host } from './bridge.ts';
import { canSaveAll, leavesPlan, listUnsaved, saveAll, setUnsaved, unsavedSummary } from './unsaved.ts';
import { extractShellCommands } from './terminal-intel.ts';
import type { ActiveRun } from './runs.ts';
import { keepsLoad } from './load-guard.ts';
import { AGENT_LABELS, TRANSIENT_EVENTS } from '@ade/contracts';
import type { Lesson, LessonAdvice, LessonScope, LessonSuggestion } from '@ade/contracts';
import { feedOrb } from './orb-feed.ts';

export type Tab = 'sessions' | 'work-items' | 'workflows' | 'skills' | 'terminals' | 'run' | 'review' | 'observe' | 'git' | 'integrate' | 'scorecard' | 'plan' | 'pull-requests' | 'worktrees' | 'landings' | 'bench' | 'territory' | 'sentinel' | 'clis' | 'loops';

/** SM-09, SM-10: a command proposed by an agent, waiting for the user to run or dismiss it. */
export interface Suggestion {
  id: string;
  /** Shown on this terminal (a drafted command) or on every terminal of this session (an agent's reply). */
  terminalId: string | null;
  sessionId: string | null;
  command: string;
  from: string;
}

export interface ConfirmSpec {
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
  /** PL-11: the session this acts on, shown with its mark at the top of the dialog. */
  sessionId?: string;
  onConfirm: () => void | Promise<void>;
  /** The dismiss button's label; "Keep it" when left out. */
  cancelLabel?: string;
  /** Called when the dialog is dismissed (the dismiss button, Escape or a click outside). */
  onCancel?: () => void;
  /** A third choice, shown as the primary button after the confirm button (Save all, Overwrite). */
  alternative?: { label: string; onSelect: () => void | Promise<void> };
}

export interface Toast {
  id: number;
  tone: 'info' | 'danger';
  text: string;
  /** A button in the toast; pressing it closes the toast. */
  action?: { label: string; run: () => void };
}

export interface NewSessionPrefill {
  prompt?: string;
  title?: string;
  workItem?: WorkItem;
  attachments?: PromptBlock[];
  /** SK-01: skills loaded into the new session only. */
  skills?: string[];
  /** Open with "A workflow" selected (WF-02). */
  mode?: 'agent' | 'workflow';
  /** Seeds the workflow's first hand-off, for example a failed command's output (WF-10). */
  handOff?: { summary?: string; checkOutput?: string };
  /** SR-06: start from this commit (an earlier turn's checkpoint). */
  baseRef?: string;
  /** PL-15: the session's fence (CN-10 patterns), from Territory's "Start session here". */
  fence?: string[];
  /** SR-10: continue this conversation from the agent's own CLI. */
  continueFrom?: { agentId: AgentId; sessionId: string; title: string | null };
  /** Open with "Compare agents" selected (PL-03). */
  compare?: boolean;
  /** AP-14: More options of a review: the agent chosen there, the Ask profile, and the pull request it reviews. */
  agentId?: AgentId;
  profile?: PermissionProfile;
  reviewOf?: string;
}

/** CO-15: what the bulk start dialog opens with: chosen work items, task lines, or a workflow to run for many. */
export interface BulkStartRequest {
  workItems?: WorkItem[];
  tasks?: string[];
  /** Opened from a workflow ("Run for many items…"): Run with Workflow and this one chosen. */
  workflowId?: string;
}

interface State {
  workspaces: Workspace[];
  workspaceId: string | null;
  agents: AgentStatus[];
  tab: Tab;
  /** PL-19: the user's own page in front. It is drawn like Sessions, so `tab` is 'sessions' meanwhile. */
  page: string | null;
  /** The workflow run the Workflows screen should show (set from Needs you). */
  focusRunId: string | null;
  /** PL-22: the loop the Loops page opens with, from Needs you or a session. */
  focusLoopId: string | null;
  selectedSessionId: string | null;
  sessions: Record<string, Session>;
  views: Record<string, SessionView>;
  /** WA-07: live activity per session, derived from the same events as `views`. */
  activity: Record<string, Activity>;
  /** WA-14: every step of every turn per session, derived from the same events as `views`. */
  steps: Record<string, StepFold>;
  /** WA-14: the agent's latest usage report per session, live during a turn (`session.usage`). */
  liveUsage: Record<string, SessionUsage>;
  turns: Record<string, Turn[]>;
  queued: Record<string, { id: string; content: PromptBlock[] }[]>;
  /** SR-02, PL-02: why a session's queue is not sent by itself. */
  queueHeld: Record<string, 'cancelled' | 'failed' | 'slot' | null>;
  /** WA-14: since when ADE is connecting to a session's agent (ISO time); null or missing when it is not. */
  connecting: Record<string, string | null>;
  inbox: NeedsYouItem[];
  /** `hostProblem`: why the host process cannot start, as main reported it; null once it is up. */
  connection: { host: boolean; pty: boolean; hostProblem?: string | null; hostDamaged?: boolean };
  /** Context waiting to be sent with the next prompt, per session (ST-03, TM-05, CR-04, SM-08). */
  attachments: Record<string, PromptBlock[]>;
  /** `rev` changes when the open file should be reloaded (follow mode after the agent edited it). */
  /** `line` (SM-18): reveal and place the cursor on this line once the file is open; `lineSeq` changes per request. */
  editor: { path: string; sessionId: string | null; rev?: number; line?: number; lineSeq?: number } | null;
  suggestions: Suggestion[];
  /** HI-06: the session search dialog. */
  sessionSearchOpen: boolean;
  /** SR-10: the dialog that lists conversations from the agents' CLIs. */
  cliSessionsOpen: boolean;
  /** The run shown in the Run tab (CR-02); see lib/runs.ts. */
  activeRun: ActiveRun | null;
  /** CR-02: a run that was asked for and has not printed anything yet; the Run tab shows a waiting animation. */
  startingRun: { token: string; label: string } | null;
  /** Bumped when a run is recorded, so history views refresh. */
  runsVersion: number;
  /** PL-03: the compare run shown side by side, by its group id. */
  compareGroup: string | null;
  /** SR-07: the session being handed to another agent. */
  handOffSessionId: string | null;
  /** WA-13: the session whose Fresh start dialog is open. */
  freshStartSessionId: string | null;
  /** SR-11: the Continue with another agent dialog and the Mark as usage limit dialog. */
  quotaSwitchSessionId: string | null;
  quotaMarkSessionId: string | null;
  /** WA-06: the editor follows the file the selected session's agent is working on. */
  follow: boolean;
  /** Set by the editor; follow mode never replaces a file with unsaved changes. */
  editorDirty: boolean;
  newSession: NewSessionPrefill | null;
  /** CO-15: the bulk start dialog. */
  bulkStart: BulkStartRequest | null;
  /** CO-15: the bulk run whose sessions alone a Sessions list shows, by the list's panel id. */
  bulkFilter: Record<string, string>;
  paletteOpen: boolean;
  helpOpen: boolean;
  inboxOpen: boolean;
  /** AP-14: the review request "Review with a skill" is open for, by its address. */
  reviewPullUrl: string | null;
  settingsOpen: boolean;
  /** CO-13: the MCP servers dialog. */
  mcpOpen: boolean;
  firstRunOpen: boolean;
  protocolSessionId: string | null;
  confirm: ConfirmSpec | null;
  toasts: Toast[];
  /** WA-10: text to put in a session's chat box (Redirect the agent); the composer takes it and clears it. */
  composerDraft: { sessionId: string; text: string } | null;
  /** RV-17: a timeline item to scroll to and mark (Open in timeline); `seq` changes per request. */
  timelineFocus: { sessionId: string; key: string; seq: number } | null;
  /** AP-09: rule suggestions and rule usage per workspace, from `rules.advice`. */
  ruleAdvice: Record<string, RuleAdvice>;
  /** AP-09: the suggestion open in the "Rule from your decisions" dialog. */
  ruleSuggestion: { workspaceId: string; suggestion: RuleSuggestion } | null;
  /** ED-05: lesson suggestions per workspace, from `lessons.advice`. */
  lessonAdvice: Record<string, LessonAdvice>;
  /** ED-05: the lesson dialog: a suggestion to review, a lesson to edit, or a new lesson (neither). */
  lessonDialog: { workspaceId: string | null; suggestion: LessonSuggestion | null; lesson: Lesson | null; /** Where a new lesson starts. */ scope?: LessonScope } | null;
  /** ED-05: bumped when lessons change, so open lists reload. */
  lessonsVersion: number;
  /** A section of the Settings dialog to scroll to when it opens. */
  settingsSection: 'suggested-rules' | null;
  /**
   * WA-12: the open sub-agent view. In the session view for `sessionId`; in a dialog when a terminal outside any
   * session opened it. `cli` reads Claude Code's own transcripts for `cwd`.
   */
  subagents: { sessionId: string | null; source: 'session' | 'cli'; cwd: string | null; selected: string | null } | null;
}

interface Actions {
  init(): Promise<void>;
  /** HI-19: reads the list again, and leaves a workspace that is no longer on it. */
  reloadWorkspaces(): Promise<void>;
  openWorkspace(path: string): Promise<void>;
  selectWorkspace(id: string): Promise<void>;
  refreshAgents(refresh?: boolean): Promise<void>;
  selectSession(id: string | null): void;
  loadSession(id: string): Promise<void>;
  /** WA-01: brings these older timeline items whole (they were left out when the session opened). */
  fillItems(sessionId: string, keys: readonly string[]): Promise<void>;
  /** WA-01: leaves the heavy parts of older items out again, when no timeline shows the session. */
  outlineSession(sessionId: string): void;
  onEvent(e: SessionEvent): void;
  /** WA-14: a live usage report. */
  onUsage(u: SessionUsage): void;
  upsertSession(s: Session): void;
  /** HI-13: drops deleted sessions from the list and their views. */
  removeSessions(ids: string[]): void;
  setTab(tab: Tab): void;
  openPage(id: string): void;
  attach(sessionId: string, block: PromptBlock): void;
  detach(sessionId: string, index: number): void;
  /** Removes the attachments that were sent (`sent`, by identity), or all of them; one added meanwhile stays. */
  takeAttachments(sessionId: string, sent?: readonly PromptBlock[]): PromptBlock[];
  openEditor(path: string, sessionId: string | null, line?: number): void;
  set(patch: Partial<State>): void;
  toast(text: string, tone?: Toast['tone'], action?: Toast['action']): void;
  dismissToast(id: number): void;
  ask(spec: ConfirmSpec): void;
  /** AP-09: reloads rule advice for a workspace, after `delayMs` (debounced per workspace). */
  refreshRuleAdvice(workspaceId: string, delayMs?: number): void;
  /** ED-05: reloads lesson suggestions for a workspace, after `delayMs` (debounced per workspace). */
  refreshLessonAdvice(workspaceId: string, delayMs?: number): void;
}

let toastId = 1;
/** WA-01: older timeline items being fetched whole, as `sessionId key`. */
const filling = new Set<string>();
/** Session loads in flight, with the live events that arrived meanwhile. */
const loads = new Map<string, { promise: Promise<void>; buffer: SessionEvent[] }>();
const adviceTimers = new Map<string, ReturnType<typeof setTimeout>>();
const adviceSeq = new Map<string, number>();
const lessonTimers = new Map<string, ReturnType<typeof setTimeout>>();
const lessonSeq = new Map<string, number>();

/** SM-09: shell blocks in an agent's reply become pending suggestions on that session's terminals. */
function suggestFrom(sessionId: string, text: string) {
  const commands = extractShellCommands(text);
  if (!commands.length) return;
  const s = useStore.getState();
  const agentId = s.sessions[sessionId]?.agentId;
  const from = agentId ? AGENT_LABELS[agentId] : 'The agent';
  const fresh = commands
    .filter((c) => !s.suggestions.some((x) => x.sessionId === sessionId && x.command === c))
    .map((command) => ({ id: crypto.randomUUID(), terminalId: null, sessionId, command, from }));
  if (fresh.length) useStore.setState({ suggestions: [...s.suggestions, ...fresh].slice(-20) });
}

/** WA-06: tool calls being followed, by id, so their completion reloads the file. */
const followed = new Map<string, string>();

function followAgent(e: SessionEvent) {
  const s = useStore.getState();
  if (!s.follow || e.sessionId !== s.selectedSessionId) return;
  const session = s.sessions[e.sessionId];
  if (e.type === 'tool.call' && e.locations[0] && session?.worktreePath) {
    const loc = e.locations[0];
    const path = /^([A-Za-z]:[\\/]|\/)/.test(loc) ? loc : `${session.worktreePath.replace(/[\\/]+$/, '')}/${loc}`;
    followed.set(e.toolCallId, path);
    // Not the same file either: reading it again would drop what the user typed in it.
    if (s.editorDirty) return;
    useStore.setState({ editor: { path, sessionId: session.id, rev: (s.editor?.rev ?? 0) + 1 } });
  } else if (e.type === 'tool.update' && e.status === 'completed') {
    const path = followed.get(e.toolCallId);
    followed.delete(e.toolCallId);
    if (path && s.editor?.path === path && !s.editorDirty) useStore.setState({ editor: { ...s.editor, rev: (s.editor.rev ?? 0) + 1 } });
  }
}

/** Per-event work after the fold: the editor follows the agent, suggestions, advice and the turn list. */
function afterEvent(e: SessionEvent) {
  const { getState: get, setState: set } = useStore;
  followAgent(e);
  feedOrb(e); // WA-08: the session orb's signal, outside React state.
  if (e.type === 'agent.message') suggestFrom(e.sessionId, e.text);
  // AP-09: a decision of the user's own may make a rule suggestion appear.
  if (e.type === 'permission.decided' && e.decidedBy === 'user') {
    const ws = get().sessions[e.sessionId]?.workspaceId;
    if (ws) get().refreshRuleAdvice(ws, 300);
  }
  // ED-05: a correction (a reject note or a message that is not an ordinary prompt) may make a lesson suggestion appear.
  if ((e.type === 'permission.decided' && e.decidedBy === 'user' && e.note) || (e.type === 'user.message' && e.origin !== 'composer')) {
    const ws = get().sessions[e.sessionId]?.workspaceId;
    if (ws) get().refreshLessonAdvice(ws, 300);
  }
  // Turn boundaries change the turn list and the queue; refresh them from the host.
  if (e.type === 'turn.started' || e.type === 'turn.ended' || e.type === 'user.message') {
    void host.call('sessions.brief', { sessionId: e.sessionId }).then((d) =>
      set((s) => ({ turns: { ...s.turns, [e.sessionId]: d.turns }, queued: { ...s.queued, [e.sessionId]: d.queued }, queueHeld: { ...s.queueHeld, [e.sessionId]: d.queueHeld } })),
    );
  }
}

/**
 * OB-T00: live events wait here for the next frame, then fold in one store update for every session. `fold` is
 * false for an event that went to a load buffer instead.
 */
let queue: { e: SessionEvent; fold: boolean }[] = [];
let frame: number | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
/** A hidden window gets no animation frames (docs/DECISIONS.md, OB-T00); this timer flushes it instead. */
export const HIDDEN_FLUSH_MS = 250;

function scheduleFlush() {
  if (frame !== null || timer !== null) return;
  const visible = typeof document !== 'undefined' && document.visibilityState === 'visible' && typeof requestAnimationFrame === 'function';
  if (visible) frame = requestAnimationFrame(() => flushEvents());
  // Armed while visible too, in case the window is hidden before the frame comes.
  timer = setTimeout(() => flushEvents(), HIDDEN_FLUSH_MS);
}

/** Folds every queued live event in one `set`, then runs the per-event side effects in order. Tests call it directly. */
export function flushEvents(): void {
  if (frame !== null) cancelAnimationFrame(frame);
  if (timer !== null) clearTimeout(timer);
  frame = null;
  timer = null;
  if (!queue.length) return;
  const batch = queue;
  queue = [];
  const bySession = new Map<string, SessionEvent[]>();
  for (const { e, fold } of batch) {
    if (!fold) continue;
    const list = bySession.get(e.sessionId);
    if (list) list.push(e);
    else bySession.set(e.sessionId, [e]);
  }
  if (bySession.size) {
    useStore.setState((s) => {
      const views = { ...s.views };
      const activity = { ...s.activity };
      const steps = { ...s.steps };
      for (const [id, events] of bySession) {
        // A session dropped since (workspace switch, deleted history) is not brought back by a late event.
        const view = s.views[id];
        if (!view) continue;
        views[id] = events.reduce(applyEvent, view);
        activity[id] = applyActivityAll(s.activity[id] ?? emptyActivity(), events);
        steps[id] = applyStepAll(s.steps[id] ?? emptySteps(), events);
      }
      return { views, activity, steps };
    });
  }
  for (const { e } of batch) afterEvent(e);
}

/** The settings key that remembers which session the user last had open in a workspace (restored after a restart). */
export const lastSessionKey = (workspaceId: string) => `lastSessionId:${workspaceId}`;

/**
 * PL-08: leaving the Plan page or switching workspace drops the page's unsaved plan. Every state change goes through
 * this guard: a change that leaves waits for the answer to "Discard unsaved changes?" and is applied only after Save all
 * or Discard; Cancel drops it.
 */
function withLeaveGuard<T extends { tab: string; workspaceId: string | null }>(creator: StateCreator<T>): StateCreator<T> {
  return (set, get, api) => {
    type Next = T | Partial<T>;
    // PL-19: opening one of ADE's pages, by whatever way, leaves the user's own page.
    const apply = (next: Next, replace?: boolean) => (set as (next: Next, replace?: boolean) => void)('tab' in next && !('page' in next) ? { ...next, page: null } : next, replace);
    const guarded = ((partial: Next | ((state: T) => Next), replace?: boolean) => {
      const next = typeof partial === 'function' ? partial(get()) : partial;
      const reason = leavesPlan(get(), next);
      if (!reason || !pageItems().length) return apply(next, replace);
      void confirmLeavePlan(reason).then((ok) => ok && apply(next, replace));
    }) as typeof set;
    api.setState = guarded;
    return creator(guarded, get, api);
  };
}

/**
 * PL-08: asks before an unsaved plan is dropped by leaving the Plan page or switching workspace. Resolves true when the
 * plan was saved or discarded (leaving may go on), false on Cancel or when saving failed.
 */
const pageItems = () => listUnsaved().filter((i) => i.kind !== 'file');
export function confirmLeavePlan(reason: 'page' | 'workspace'): Promise<boolean> {
  // The editor keeps its text while the user looks at another page, but not in another repository.
  const items = reason === 'workspace' ? listUnsaved() : pageItems();
  if (!items.length) return Promise.resolve(true);
  const forget = () => {
    for (const item of items) {
      item.discard?.();
      setUnsaved(item.id, null);
    }
  };
  return new Promise((resolve) => {
    useStore.getState().ask({
      title: 'Discard unsaved changes?',
      body: `${unsavedSummary(items)} ${reason === 'page' ? items.some((i) => i.kind === 'workflow') ? 'Leaving the Workflows page' : 'Leaving the Plan page' : 'Switching workspace'} loses them.`,
      confirmLabel: 'Discard',
      danger: true,
      cancelLabel: 'Cancel',
      onCancel: () => resolve(false),
      onConfirm: () => {
        forget();
        resolve(true);
      },
      ...(canSaveAll(items)
        ? {
            alternative: {
              label: 'Save all',
              onSelect: async () => {
                const saved = await saveAll(items);
                if (saved) for (const item of items) setUnsaved(item.id, null);
                resolve(saved);
              },
            },
          }
        : {}),
    });
  });
}

export const useStore = create<State & Actions>()(withLeaveGuard((set, get) => ({
  workspaces: [],
  workspaceId: null,
  agents: [],
  tab: 'sessions',
  page: null,
  focusRunId: null,
  focusLoopId: null,
  selectedSessionId: null,
  sessions: {},
  views: {},
  activity: {},
  steps: {},
  liveUsage: {},
  turns: {},
  queued: {},
  queueHeld: {},
  connecting: {},
  inbox: [],
  connection: { host: false, pty: false },
  attachments: {},
  editor: null,
  follow: false,
  editorDirty: false,
  compareGroup: null,
  handOffSessionId: null,
  freshStartSessionId: null,
  quotaSwitchSessionId: null,
  quotaMarkSessionId: null,
  suggestions: [],
  sessionSearchOpen: false,
  cliSessionsOpen: false,
  activeRun: null,
  startingRun: null,
  runsVersion: 0,
  newSession: null,
  bulkStart: null,
  bulkFilter: {},
  paletteOpen: false,
  helpOpen: false,
  inboxOpen: false,
  reviewPullUrl: null,
  settingsOpen: false,
  mcpOpen: false,
  firstRunOpen: false,
  protocolSessionId: null,
  confirm: null,
  toasts: [],
  composerDraft: null,
  timelineFocus: null,
  ruleAdvice: {},
  ruleSuggestion: null,
  lessonAdvice: {},
  lessonDialog: null,
  lessonsVersion: 0,
  settingsSection: null,
  subagents: null,

  async init() {
    const [workspaces, firstRunDone, lastWorkspace, inbox] = await Promise.all([
      host.call('workspace.list', {}),
      host.call('settings.get', { key: 'firstRunDone' }),
      host.call('settings.get', { key: 'lastWorkspaceId' }),
      host.call('inbox.list', {}),
    ]);
    set({ workspaces, inbox, firstRunOpen: !firstRunDone.value });
    void get().refreshAgents();
    const id = typeof lastWorkspace.value === 'string' && workspaces.some((w) => w.id === lastWorkspace.value) ? lastWorkspace.value : workspaces[0]?.id;
    if (id) await get().selectWorkspace(id);
  },

  async reloadWorkspaces() {
    const workspaces = await host.call('workspace.list', {});
    set({ workspaces });
    const current = get().workspaceId;
    if (!current || workspaces.some((w) => w.id === current)) return;
    if (workspaces[0]) await get().selectWorkspace(workspaces[0].id);
    else set({ ...(get().editorDirty ? {} : { editor: null }), workspaceId: null, sessions: {}, selectedSessionId: null, views: {}, activity: {}, steps: {}, liveUsage: {}, turns: {}, queued: {}, queueHeld: {}, connecting: {} });
  },

  async openWorkspace(path) {
    try {
      const ws = await host.call('workspace.open', { path });
      set({ workspaces: await host.call('workspace.list', {}) });
      await get().selectWorkspace(ws.id);
    } catch (err) {
      get().toast((err as Error).message, 'danger');
    }
  },

  async selectWorkspace(id) {
    // PL-08: an unsaved plan is saved or discarded first; Cancel stays in this workspace.
    if (id !== get().workspaceId && !(await confirmLeavePlan('workspace'))) return;
    // Only the latest request wins: a slow answer for the workspace before must not replace the current one.
    const request = ++workspaceRequest;
    const [list, last] = await Promise.all([
      host.call('sessions.list', { workspaceId: id }),
      Promise.resolve(host.call('settings.get', { key: lastSessionKey(id) })).catch(() => ({ value: null as unknown })),
    ]);
    if (request !== workspaceRequest) return;
    void host.call('settings.set', { key: 'lastWorkspaceId', value: id });
    // Reopen the session the user last had open in this workspace; the newest only when that one is gone.
    // The workspace that is open already (chosen again, or the host restarted) keeps the session that is selected.
    const now = get().workspaceId === id ? get().selectedSessionId : null;
    const first = list.find((s) => s.id === now) ?? list.find((s) => s.id === last?.value) ?? list[0];
    // The editor's file belongs to its repository: this one's own comes back.
    const from = get().workspaceId;
    if (from && from !== id) editors.set(from, get().editor);
    const editor = from && from !== id ? { editor: editors.get(id) ?? null, editorDirty: false } : {};
    set({ ...editor, workspaceId: id, sessions: Object.fromEntries(list.map((s) => [s.id, s])), selectedSessionId: first?.id ?? null, views: {}, activity: {}, steps: {}, liveUsage: {}, turns: {}, queued: {}, queueHeld: {}, connecting: {} });
    get().refreshRuleAdvice(id);
    get().refreshLessonAdvice(id);
    if (first) await get().loadSession(first.id);
  },

  async refreshAgents(refresh = false) {
    set({ agents: await host.call('agents.status', { refresh }) });
  },

  selectSession(id) {
    set({ selectedSessionId: id });
    const workspaceId = get().workspaceId;
    // What Sessions opens with after a restart; a page of the user's keeps its own sessions (PL-19).
    if (id && workspaceId && !get().page) void Promise.resolve(host.call('settings.set', { key: lastSessionKey(workspaceId), value: id })).catch(() => undefined);
    if (id && !get().views[id]) void get().loadSession(id);
  },

  loadSession(id) {
    // One load per session at a time. Live events that arrive meanwhile are kept and folded onto the loaded
    // events, so an event between the host's read and this `set` is never lost.
    const running = loads.get(id);
    if (running) return running.promise;
    const entry: { promise: Promise<void>; buffer: SessionEvent[] } = { promise: Promise.resolve(), buffer: [] };
    // A load that answers after the user switched repository or removed the session is dropped (see keepsLoad).
    const listedAtStart = id in get().sessions;
    entry.promise = (async () => {
      try {
        // WA-01: folded in the host, with the newest part whole; the timeline brings older items whole as it nears them.
        const detail = await host.call('sessions.open', { sessionId: id });
        const opened = detail.opened as OpenedSession;
        const lastSeq = opened.view.lastSeq;
        // A chunk of a message the host stored whole before it answered is already in the load; folding it again
        // would repeat the text.
        const whole = new Set(opened.stored);
        const later = entry.buffer.filter((ev) =>
          ev.type === 'agent.message.chunk' || ev.type === 'agent.thought.chunk' ? !whole.has(storedKey(ev.type === 'agent.message.chunk' ? 'agent.message' : 'agent.thought', ev.messageId)) : TRANSIENT_EVENTS.has(ev.type) || ev.seq > lastSeq,
        );
        set((s) =>
          keepsLoad(s, detail.session, listedAtStart)
            ? {
                sessions: { ...s.sessions, [id]: detail.session },
                views: { ...s.views, [id]: later.reduce(applyEvent, opened.view) },
                activity: { ...s.activity, [id]: applyActivityAll(opened.activity, later) },
                steps: { ...s.steps, [id]: applyStepAll(opened.steps, later) },
                turns: { ...s.turns, [id]: detail.turns },
                queued: { ...s.queued, [id]: detail.queued },
                queueHeld: { ...s.queueHeld, [id]: detail.queueHeld },
                connecting: { ...s.connecting, [id]: detail.connecting },
              }
            : {},
        );
      } finally {
        loads.delete(id);
      }
    })();
    loads.set(id, entry);
    // OB-T00: live events still waiting for the frame are in the host's answer (or, for chunks, were dropped by a
    // reload before batching too): the load replaces the view, so they are not folded onto it again.
    for (const q of queue) if (q.e.sessionId === id) q.fold = false;
    return entry.promise;
  },

  async fillItems(sessionId, keys) {
    const wanted = keys.filter((k) => !filling.has(`${sessionId}\u0000${k}`));
    if (!wanted.length) return;
    for (const k of wanted) filling.add(`${sessionId}\u0000${k}`);
    try {
      const items = (await host.call('sessions.items', { sessionId, keys: wanted.slice(0, 400) })) as TimelineItem[];
      set((s) => {
        const view = s.views[sessionId];
        if (!view) return {};
        const filled = fillItems(view.items, items);
        return filled === view.items ? {} : { views: { ...s.views, [sessionId]: { ...view, items: filled } } };
      });
    } catch {
      // Asked for again when the timeline moves.
    } finally {
      for (const k of wanted) filling.delete(`${sessionId}\u0000${k}`);
    }
  },

  outlineSession(sessionId) {
    set((s) => {
      const view = s.views[sessionId];
      if (!view) return {};
      const items = outlineItems(view.items);
      return items === view.items ? {} : { views: { ...s.views, [sessionId]: { ...view, items } } };
    });
  },

  onEvent(e) {
    // The load buffering runs at push time, as before batching.
    const view = get().views[e.sessionId];
    if (!view && !get().sessions[e.sessionId]) return;
    const loading = loads.get(e.sessionId);
    if (loading) loading.buffer.push(e);
    else if (!view) {
      // A known session that was never loaded: load all of its events rather than start a view from this one,
      // which would leave a partial timeline that selecting the session never replaces.
      void get().loadSession(e.sessionId).catch(() => undefined);
      loads.get(e.sessionId)?.buffer.push(e);
    }
    // OB-T00: the fold and the side effects wait for the next frame (`flushEvents`). An event that went to a load
    // buffer above is not folded again there; its side effects still run, in order.
    queue.push({ e, fold: !loading && !!view });
    scheduleFlush();
  },

  onUsage(u) {
    if (!get().sessions[u.sessionId]) return;
    set((s) => ({ liveUsage: { ...s.liveUsage, [u.sessionId]: u } }));
  },

  upsertSession(session) {
    if (session.workspaceId !== get().workspaceId) return;
    set((s) => ({ sessions: { ...s.sessions, [session.id]: session } }));
    void host.call('sessions.brief', { sessionId: session.id }).then((d) => set((s) => ({ queued: { ...s.queued, [session.id]: d.queued }, queueHeld: { ...s.queueHeld, [session.id]: d.queueHeld } })));
  },

  removeSessions(ids) {
    if (!ids.length) return;
    const gone = new Set(ids);
    set((s) => ({
      sessions: Object.fromEntries(Object.entries(s.sessions).filter(([id]) => !gone.has(id))),
      views: Object.fromEntries(Object.entries(s.views).filter(([id]) => !gone.has(id))),
      steps: Object.fromEntries(Object.entries(s.steps).filter(([id]) => !gone.has(id))),
      selectedSessionId: s.selectedSessionId && gone.has(s.selectedSessionId) ? null : s.selectedSessionId,
    }));
  },

  setTab(tab) {
    set({ tab });
  },

  openPage(id) {
    set({ tab: 'sessions', page: id });
  },

  attach(sessionId, block) {
    set((s) => ({ attachments: { ...s.attachments, [sessionId]: [...(s.attachments[sessionId] ?? []), block] } }));
  },

  detach(sessionId, index) {
    set((s) => ({ attachments: { ...s.attachments, [sessionId]: (s.attachments[sessionId] ?? []).filter((_, i) => i !== index) } }));
  },

  takeAttachments(sessionId, sent) {
    const all = get().attachments[sessionId] ?? [];
    const taken = sent ? all.filter((b) => sent.includes(b)) : all;
    set((s) => ({ attachments: { ...s.attachments, [sessionId]: (s.attachments[sessionId] ?? []).filter((b) => !taken.includes(b)) } }));
    return taken;
  },

  openEditor(path, sessionId, line) {
    // A new revision means "read it again": the agent may have changed the file since. Unsaved text keeps the old one.
    const open = get().editor;
    const rev = open?.path !== path ? undefined : get().editorDirty ? open.rev : (open.rev ?? 0) + 1;
    const go = () => set({ editor: { path, sessionId, ...(rev === undefined ? {} : { rev }), ...(line && line > 0 ? { line, lineSeq: ++lineSeq } : {}) }, tab: 'sessions', page: get().page });
    const { editor, editorDirty } = get();
    // Opening another file replaces the editor's text: unsaved changes are never dropped without asking.
    if (editorDirty && editor && editor.path !== path) {
      const name = editor.path.split(/[\\/]/).pop() || editor.path;
      get().ask({ title: 'Discard unsaved changes?', body: `Your changes to ${name} have not been saved and will be lost.`, confirmLabel: 'Discard changes', danger: true, onConfirm: go });
      return;
    }
    go();
  },

  set(patch) {
    set(patch);
  },

  dismissToast(id) {
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  },

  toast(text, tone = 'info', action) {
    const id = toastId++;
    set((s) => ({ toasts: [...s.toasts, { id, tone, text, ...(action ? { action } : {}) }] }));
    // One with a button stays long enough to reach it; what it offers is in Needs you too.
    setTimeout(() => get().dismissToast(id), action ? 12_000 : tone === 'danger' ? 8000 : 4000);
  },

  ask(spec) {
    set({ confirm: spec });
  },

  refreshLessonAdvice(workspaceId, delayMs = 0) {
    clearTimeout(lessonTimers.get(workspaceId));
    lessonTimers.set(
      workspaceId,
      setTimeout(() => {
        lessonTimers.delete(workspaceId);
        const seq = (lessonSeq.get(workspaceId) ?? 0) + 1;
        lessonSeq.set(workspaceId, seq);
        void host.call('lessons.advice', { workspaceId }).then(
          (advice) => {
            if (lessonSeq.get(workspaceId) === seq) set((s) => ({ lessonAdvice: { ...s.lessonAdvice, [workspaceId]: advice } }));
          },
          () => undefined,
        );
      }, delayMs),
    );
  },

  refreshRuleAdvice(workspaceId, delayMs = 0) {
    clearTimeout(adviceTimers.get(workspaceId));
    adviceTimers.set(
      workspaceId,
      setTimeout(() => {
        adviceTimers.delete(workspaceId);
        const seq = (adviceSeq.get(workspaceId) ?? 0) + 1;
        adviceSeq.set(workspaceId, seq);
        void host.call('rules.advice', { workspaceId }).then(
          (advice) => {
            // A slower, older answer never replaces a newer one.
            if (adviceSeq.get(workspaceId) === seq) set((s) => ({ ruleAdvice: { ...s.ruleAdvice, [workspaceId]: advice } }));
          },
          () => undefined,
        );
      }, delayMs),
    );
  },
})));

/** Stable empty array for selectors (a fresh `[]` each call would re-render forever). */
export const EMPTY: never[] = [];
let lineSeq = 0;

export const selectedSession = (s: State) => (s.selectedSessionId ? s.sessions[s.selectedSessionId] ?? null : null);
export const currentWorkspace = (s: State) => s.workspaces.find((w) => w.id === s.workspaceId) ?? null;

/** Runs an async action and turns failures into a toast instead of an unhandled rejection. */
/** Counts selectWorkspace calls, so a stale answer is dropped. */
let workspaceRequest = 0;
/** ED-01: the file each repository's editor had open, for when the user comes back to it. */
const editors = new Map<string, State['editor']>();

export async function attempt<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (err) {
    useStore.getState().toast((err as Error).message, 'danger');
    return undefined;
  }
}
