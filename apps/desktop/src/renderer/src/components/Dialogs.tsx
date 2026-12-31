import type { OpenedSession } from '@ade/session-core';
import { terminalLabel } from '../lib/terminal-name.ts';
import { useSendGuardSetting } from '../lib/session-identity.ts';
import { unreadSettings, type SettingLoad } from '../lib/settings-loads.ts';
import { setNotificationsMuted, useNotificationsMuted } from '../lib/notifications-mute.ts';
import { useSuggestionSetting } from '../lib/suggestion-setting.ts';
import { useCommandHelpSetting } from '../lib/command-help.ts'; // SM-24
import { KEEP_COMMAND_OUTPUT_SETTING } from '@ade/contracts'; // SM-11
import { ATTACH_GIT_ONLY_SETTING } from '@ade/contracts';
import { useAttachSetting } from '../lib/attach-setting.ts';
import { COMMAND_HELP_SETTING, maybeTitle, PROMPT_SUGGESTIONS_SETTING, SEND_GUARD_SETTING } from '@ade/session-core';
import { SessionLabel, SessionMarkOf } from './SessionMark.tsx';
import { NoteActions } from './CrosstalkNote.tsx';
import { isPlanItem, planWaitingText, usePlanDrafts } from '../lib/plan-review.ts'; // AP-13
import { permissionItemKey } from '@ade/session-core';
import { Radar, Repeat2, Activity, ArrowLeftRight, Bell, BellOff, Bot, Check, CheckCheck, CircleAlert, CircleHelp, CirclePause, CircleStop, Coffee, Copy, DatabaseBackup, Download, ExternalLink, Eye, FileClock, FilePen, FileCode2, FileText, FlaskConical, FolderGit2, FolderOpen, FolderPlus, Gauge, GraduationCap, GitFork, GitMerge, GitPullRequest, GitPullRequestArrow, Hand, HardDrive, History, Hourglass, Info, LandPlot, LayoutDashboard, ListChecks, ListTodo, MessageSquareShare, MessageSquareText, MessagesSquare, Navigation, Play, Plug, Plus, ReceiptText, Repeat, RefreshCw, RotateCcw, Save, ScanSearch, ScrollText, Search, Send, Server, Settings, Shield, ShieldAlert, ShieldQuestion, Sparkles, SquareTerminal, Trash2, Unplug, Wand2, Workflow, X, type LucideIcon } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { Badge, Button, cx, EmptyState, Kbd, Logo, SectionLabel, Spinner } from '@ade/ui';
import { AnimatePresence, motion } from 'motion/react';
import { layoutTransition, listItem } from '../lib/motion.ts';
import { ANSWER_KINDS, ContextSettings, DEFAULT_CONCURRENCY_CAP, DEFAULT_START_TIMEOUT_SECONDS, MAX_START_TIMEOUT_SECONDS, MIN_START_TIMEOUT_SECONDS, readStartTimeout, START_TIMEOUT_SETTING, StartTimeoutSeconds, DEFAULT_LIMITS, DEFAULT_REASONING_AGENTS, MAX_CONCURRENCY_CAP, MAX_REASONING_AGENTS, readAgentLimit, REASONING_AGENTS_SETTING, MAX_TURN_MINUTES, MAX_TURNS, readLimits, type Limits, QuotaSettings, LessonAdviceSettings, LoopSettings, ReceiptSettings, RuleAdviceSettings, type ContainmentStatus, type NeedsYouItem, type PendingNote, type ProtocolMessage } from '@ade/contracts';
import { Tooltip } from './Tooltip.tsx';
import { UpdateSettings } from './Updates.tsx'; // PK-03
import { copyText } from '../lib/clipboard.ts';
import { useContextSettings } from '../lib/context.ts';
import { inAgentOrder } from '../lib/format.ts';
import { useQuota } from '../lib/quota.ts';
import { Command } from 'cmdk';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { WaitingTime } from './session/WaitingTime.tsx';
import { buildCommands } from '../lib/commands.ts';
import { pickAndOpenWorkspace, useFolders } from '../lib/folders.ts';
import { host, main, platform, pty } from '../lib/bridge.ts';
import { shortcut } from '../lib/shortcuts.ts';
import { attempt, attempt as attemptOnce, useStore } from '../lib/store.ts';
import { enterWorkspace, openSession } from '../lib/open-session.ts';
import { useTerminals } from '../lib/terminals.ts';
import { AUTO_WATCH_SETTING, setAutoWatch } from '../lib/watch.ts';
import { AnimationSettings } from './ambient/AnimationSettings.tsx';
import { Field, inputClass, Modal } from './Modal.tsx';
import { MODEL_LISTS_SETTING, ModelLists, tidyModelLists } from '@ade/contracts'; // ST-09
import { useModelLists } from '../lib/model-lists.ts';
import { ModelListSettings, type ReportedModels } from './ModelListSettings.tsx';
import { SettingsLayout, SettingsPart, type SettingsSection } from './SettingsNav.tsx';
import { TelegramSettings } from './TelegramSettings.tsx';
import { SANDBOX_SCOPE } from './NewSessionDialog.tsx';
import { WorkspaceRules } from './WorkspaceRules.tsx';
import { LessonsSettings } from './Lessons.tsx';
import { SharingSettings } from './Sharing.tsx';
import { SensitiveSettingsSection } from './ReviewSensitive.tsx';
import { PersonalMcpSettings, WorkItemSyncSettings } from './ConnectorSettings.tsx';
import { ExportAuditButton, InstructionFiles } from './HistoryTools.tsx';
import { ALWAYS_ON_SETTING, SENTINEL_SETTING } from '@ade/contracts'; // PL-18, CO-17
import { DEFAULT_GITHUB_CHECK_MINUTES, GITHUB_CHECK_SETTING, readGitHubCheckMinutes } from '@ade/contracts'; // AP-16
import { GitHubCheckSetting } from './GitHubCheckSetting.tsx'; // AP-16
import { CLI_STATUS_REFRESH_SETTING, DEFAULT_CLI_STATUS_REFRESH_SECONDS, readCliStatusRefresh } from '@ade/contracts'; // ST-09
import { CliRefreshSetting } from './CliRefreshSetting.tsx'; // ST-09
import { HomePageSetting } from './HomePageSetting.tsx'; // PL-20
import { setHomePage, useHomeKey } from '../lib/home-page.ts';
import { AlwaysOnSetting } from './AlwaysOnSetting.tsx'; // PL-18
import { AttentionWindowSetting } from './attention/AttentionWindowSetting.tsx'; // AP-17
import { ATTENTION_WINDOW_SETTING, readAttentionWindow } from '@ade/contracts'; // AP-17
import { readSentinelSettings, SentinelSettingsSection } from './sentinel/SentinelSettings.tsx'; // CO-17
import { WatchPullButton } from './sentinel/WatchPullButton.tsx'; // CO-17
import { MergeOnGitHub } from './sentinel/MergeOnGitHub.tsx'; // CO-17
import { useOnSentinel } from '../lib/sentinel.ts'; // CO-17
import { defaultStayAwake, parseStayAwake, StayAwakeSettingsSection } from './awake/StayAwakeSettings.tsx'; // PL-16
import { STAY_AWAKE_SETTING } from '@ade/contracts'; // PL-16
import { readRemoteReconnect } from '@ade/contracts'; // HI-17
import { readReviewBudget, REVIEW_BUDGET_SETTING, ReviewBudgetSettings } from '@ade/contracts'; // PL-21
import { ReviewBudgetSetting, type ReviewBudgetDraft } from './ReviewBudgetSetting.tsx'; // PL-21
import { remoteSettingsError, RemoteSettingsSection, type RemoteReconnectDraft } from './remote/RemoteSettings.tsx'; // HI-17

/** CN-07: one line describing the host sandbox on this machine. */
export function sandboxSummary(s: ContainmentStatus | null): string {
  if (!s) return 'Checking…';
  if (!s.available) return s.reason ?? 'Not available on this machine.';
  return `${s.kind === 'wsl' ? `WSL2 (${s.distro}) with bubblewrap` : 'bubblewrap'}. ${SANDBOX_SCOPE}`;
}

const GROUP_ICONS: Record<string, LucideIcon> = {
  Workspace: FolderGit2,
  Session: MessagesSquare,
  Navigate: Navigation,
  Terminal: SquareTerminal,
  App: Bot,
};

/** Pages by their tab id, for the Go to commands (the same icons as the top bar). */
const PAGE_ICONS: Record<string, LucideIcon> = {
  sessions: MessagesSquare,
  'work-items': ListTodo,
  workflows: Workflow,
  skills: Sparkles,
  terminals: SquareTerminal,
  run: Play,
  review: GitPullRequestArrow,
  observe: Activity,
  git: GitFork,
  integrate: GitMerge,
  scorecard: Gauge,
  plan: ListChecks,
  'pull-requests': GitPullRequest,
  worktrees: HardDrive,
  landings: History,
  bench: FlaskConical,
  territory: LandPlot,
  sentinel: Radar,
  loops: Repeat2, // PL-22
};

/** One icon per kind of command, by id or id prefix; anything else falls back to its group's icon. */
const COMMAND_ICONS: [prefix: string, icon: LucideIcon][] = [
  ['session.new', Plus],
  ['session.cancel', CircleStop],
  ['session.loop', Repeat],
  ['session.freshStart', RotateCcw],
  ['session.protocol', ScrollText],
  ['session.receipt', ReceiptText],
  ['session.review', GitPullRequestArrow],
  ['session.editor', FileCode2],
  ['sessions.search', Search],
  ['review.', GitPullRequestArrow],
  ['catch-up', History],
  ['inbox.open', Bell],
  ['peek.', Eye],
  ['panel.', LayoutDashboard],
  ['workspace.open', FolderOpen],
  ['workspace.switch', FolderGit2],
  ['workspace.rules', ShieldQuestion],
  ['terminal.problems', CircleAlert],
  ['app.help', CircleHelp],
  ['app.settings', Settings],
  ['app.mcp', Plug],
  ['app.setup', Wand2],
  ['app.agents', RefreshCw],
  ['app.usage', Activity],
  ['app.restart', RotateCcw],
];

function PaletteIcon({ id, group }: { id: string; group: string }) {
  const Icon = (id.startsWith('nav.') ? PAGE_ICONS[id.slice(4)] : COMMAND_ICONS.find(([p]) => id.startsWith(p))?.[1]) ?? GROUP_ICONS[group] ?? Bot;
  return <Icon className="size-4 shrink-0 text-ink-muted" aria-hidden="true" />;
}

export function CommandPalette() {
  const open = useStore((s) => s.paletteOpen);
  const set = useStore((s) => s.set);
  const commands = useMemo(() => (open ? buildCommands() : []), [open]);
  const groups = [...new Set(commands.map((c) => c.group))];
  // cmdk tells items apart by value. Two commands with the same text (two repositories with the same folder name)
  // were one item to it: both lit up, and the arrow keys and Enter could never reach the second.
  const values = useMemo(() => {
    const seen = new Map<string, number>();
    return new Map(
      commands.map((c) => {
        const text = `${c.group} ${c.title}`;
        const n = (seen.get(text) ?? 0) + 1;
        seen.set(text, n);
        return [c.id, n === 1 ? text : `${text} (${n})`];
      }),
    );
  }, [commands]);
  return (
    <Modal open={open} onOpenChange={(o) => set({ paletteOpen: o })} title="Search and commands">
      <Command label="Command palette" className="flex flex-col gap-2">
        <Command.Input autoFocus placeholder="Type a command" className={inputClass} />
        <Command.List className="max-h-96 overflow-auto">
          <Command.Empty className="p-3 text-ink-muted">No matching command.</Command.Empty>
          {groups.map((g) => (
            <Command.Group key={g} heading={g} className="[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pt-3 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-ink-muted [&_[cmdk-group-heading]]:uppercase">
              {commands
                .filter((c) => c.group === g)
                .map((c) => (
                  <Command.Item
                    key={c.id}
                    value={values.get(c.id)}
                    onSelect={() => {
                      set({ paletteOpen: false });
                      void c.run();
                    }}
                    className="flex min-h-9 cursor-pointer items-center gap-3 rounded-[var(--radius-small)] px-3 data-[selected=true]:bg-accent-tint"
                  >
                    {c.sessionId ? <SessionMarkOf sessionId={c.sessionId} /> : <PaletteIcon id={c.id} group={c.group} />}
                    <span className="flex-1">{c.title}</span>
                    {c.shortcut ? <Kbd>{c.shortcut}</Kbd> : null}
                  </Command.Item>
                ))}
            </Command.Group>
          ))}
        </Command.List>
      </Command>
    </Modal>
  );
}

/** AP-04: one keyboard-driven list of everything waiting on the user. */
const KINDS: Record<string, { label: string; icon: LucideIcon }> = {
  question: { label: 'Question', icon: CircleHelp },
  permission: { label: 'Approval', icon: ShieldQuestion },
  terminal: { label: 'Terminal', icon: SquareTerminal },
  watch: { label: 'Watched command', icon: SquareTerminal },
  'setup-failed': { label: 'Setup failed', icon: CircleAlert },
  interrupted: { label: 'Interrupted', icon: Unplug },
  limit: { label: 'Limit reached', icon: Gauge },
  gate: { label: 'Workflow gate', icon: Hand },
  paused: { label: 'Workflow paused', icon: CirclePause },
  loop: { label: 'May be looping', icon: Repeat },
  quota: { label: 'Usage limit', icon: Hourglass },
  note: { label: 'Note', icon: MessageSquareShare },
  review: { label: 'Review requested', icon: GitPullRequest },
  reviewed: { label: 'Reviewed', icon: GitMerge },
};

const PR_KINDS = new Set(['review', 'reviewed']);

/** AP-08: what people said about the user's pull request; a comment alone is not a review that decides anything. */
export const REVIEW_OUTCOMES: Record<NonNullable<NeedsYouItem['outcome']>, { label: string; icon: LucideIcon }> = {
  approved: { label: 'Approved', icon: GitMerge },
  'changes-requested': { label: 'Changes requested', icon: FilePen },
  commented: { label: 'Commented', icon: MessageSquareText },
};

/**
 * AP-08: Squash and merge for one of your reviewed pull requests. Two presses, like GitHub: the first arms the
 * button for a few seconds, the second merges. Dismiss hides the item until someone reviews it again.
 */
export function ReviewedActions({ url, title }: { url: string; title: string }) {
  const onSentinel = useOnSentinel(url); // CO-17: merged on GitHub only
  const toast = useStore((s) => s.toast);
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);
  const merge = async () => {
    if (!armed) return setArmed(true);
    setBusy(true);
    const ok = await attempt(() => host.call('github.squashMerge', { url }));
    setBusy(false);
    setArmed(false);
    if (ok) toast('Squashed and merged on GitHub.');
  };
  return (
    <div className="flex flex-wrap gap-2 pt-2 pl-7" onKeyDown={(e) => e.stopPropagation()}>
      {onSentinel ? (
        <MergeOnGitHub url={url} label={title} />
      ) : (
        <Button size="dense" variant="primary" busy={busy} icon={<GitMerge className="size-4" aria-hidden="true" />} onClick={() => void merge()}>
          {armed ? 'Confirm squash and merge' : 'Squash and merge'}
        </Button>
      )}
      <WatchPullButton url={url} title={title} />
      {onSentinel ? null : (
        <Button size="dense" variant="ghost" icon={<ExternalLink className="size-4" aria-hidden="true" />} onClick={() => void attempt(() => main('main.openExternal', { url }))}>
          Open on GitHub
        </Button>
      )}
      <Button size="dense" variant="ghost" onClick={() => void attempt(() => host.call('github.dismissReview', { url }))}>
        Dismiss
      </Button>
    </div>
  );
}

/**
 * AP-07: a review request can be opened on GitHub or dismissed; a dismissed one stays hidden while the request stands.
 * AP-14: Review with a skill starts a session on it. The buttons' own keys stay theirs, not the list's.
 */
export function RequestActions({ url, title }: { url: string; title: string }) {
  const set = useStore((s) => s.set);
  return (
    <div className="flex flex-wrap gap-2 pt-2 pl-7" onKeyDown={(e) => e.stopPropagation()}>
      <Button size="dense" variant="primary" icon={<ScanSearch className="size-4" aria-hidden="true" />} aria-label={`Review with a skill: ${title}`} onClick={() => set({ inboxOpen: false, reviewPullUrl: url })}>
        Review with a skill
      </Button>
      <WatchPullButton url={url} title={title} />
      <Button size="dense" variant="ghost" icon={<ExternalLink className="size-4" aria-hidden="true" />} onClick={() => void attempt(() => main('main.openExternal', { url }))}>
        Open on GitHub
      </Button>
      <Button size="dense" variant="ghost" aria-label={`Dismiss: ${title}`} onClick={() => void attempt(() => host.call('github.dismissReview', { url }))}>
        Dismiss
      </Button>
    </div>
  );
}

export function InboxDialog() {
  const open = useStore((s) => s.inboxOpen);
  const inbox = useStore((s) => s.inbox);
  const set = useStore((s) => s.set);
  const views = useStore((s) => s.views);
  const waitingTerminals = useTerminals(useShallow((t) => Object.values(t.terminals).filter((x) => x.agentState === 'waiting')));
  const terminals = useTerminals((t) => t.terminals);
  const attention = useTerminals((t) => t.attention);
  const sessions = useStore((s) => s.sessions);
  // The selection follows its item, so a request that arrives above it (blocking items come first) never moves the
  // selection onto something else, which A or R would then answer unseen. The index is the fallback once it is answered.
  const [selection, setSelection] = useState<{ key: string | null; index: number }>({ key: null, index: 0 });
  // AP-12: mute and dismiss all.
  const muted = useNotificationsMuted();
  // AP-13: a plan to review opens in its session, named with its draft comment count; A and R never answer it.
  const drafts = usePlanDrafts((s) => s.bySession);
  const planOf = (sessionId: string | null, requestId: string | null) => {
    const item = sessionId && requestId ? views[sessionId]?.items.find((i) => i.kind === 'permission' && i.requestId === requestId) : undefined;
    return item?.kind === 'permission' && isPlanItem(item);
  };
  const all: { key: string; sessionId: string | null; title: string; sub: string; kind: string; runId: string | null; workspaceId?: string; url: string | null; outcome?: NeedsYouItem['outcome']; requestId: string | null; terminalId?: string; named?: boolean; bench?: boolean; loop?: { runId: string; workspaceId: string }; note?: PendingNote; since?: string; retry?: boolean }[] = [
    ...inbox.map((i) => ({ key: i.id, since: i.createdAt, sessionId: i.sessionId, title: i.kind === 'permission' && planOf(i.sessionId, i.id) ? planWaitingText('Plan to review', drafts[i.sessionId]?.comments.length ?? 0) : i.title, sub: i.sessionTitle, kind: i.kind, runId: i.runId ?? null, workspaceId: i.workspaceId, loop: i.loopRunId && i.workspaceId ? { runId: i.loopRunId, workspaceId: i.workspaceId } : undefined, url: i.url ?? null, outcome: i.outcome, requestId: i.kind === 'permission' || i.kind === 'question' ? i.id : null, named: true, bench: i.bench ?? false, ...(i.note ? { note: i.note } : {}), ...(i.retry ? { retry: true } : {}) })),
    ...waitingTerminals.map((t) => ({ key: t.id, sessionId: t.sessionId, title: `${terminalLabel(t)} is waiting for you`, sub: 'Agent terminal', kind: 'terminal' as const, runId: null, url: null, requestId: null, terminalId: t.id })),
    // SM-19: a fired watch; Enter selects its terminal.
    ...Object.entries(attention).flatMap(([id, a]) => {
      const t = terminals[id];
      if (!t) return [];
      const where = t.sessionId ? (maybeTitle(sessions[t.sessionId]) ?? 'a session') : 'your checkout';
      const what = a.reason === 'failed' ? 'failed' : a.reason === 'finished' ? 'finished' : a.reason === 'quiet' ? 'went quiet' : 'printed what you watched for';
      return [{ key: `watch-${id}`, sessionId: t.sessionId, title: `${a.command} ${what} in ${where}`, sub: a.text, kind: 'watch', runId: null, url: null, requestId: null, terminalId: id }];
    }),
  ];
  // AP-12: everything but what waits for an answer can be dismissed at once.
  const answerKinds = new Set<string>([...ANSWER_KINDS, 'terminal']);
  // UI-R6: what blocks an agent comes first, then what can wait; arrow keys move through both in this order.
  const blocking = all.filter((i) => answerKinds.has(i.kind));
  const later = all.filter((i) => !answerKinds.has(i.kind));
  const items = [...blocking, ...later];
  const groupsId = useId();
  // The list shrinks as items are answered: the selection stays on the last item instead of falling off the end.
  const kept = selection.key === null ? -1 : items.findIndex((i) => i.key === selection.key);
  const selected = kept >= 0 ? kept : Math.min(selection.index, Math.max(0, items.length - 1));
  const select = (i: number) => setSelection({ key: items[i]?.key ?? null, index: i });
  // The highlighted item is the selection even before an arrow key is pressed (the first one, or the one after an answer).
  const shownKey = items[selected]?.key ?? null;
  useEffect(() => {
    if (shownKey !== null && shownKey !== selection.key) setSelection({ key: shownKey, index: selected });
  }, [shownKey, selected, selection.key]);
  const go = (sessionId: string | null, runId: string | null = null, url: string | null = null, terminalId?: string, workspaceId?: string) => {
    if (terminalId) {
      useTerminals.getState().setActive(terminalId);
      return set({ inboxOpen: false, tab: 'terminals' });
    }
    // AP-07, AP-08: pull requests open on GitHub.
    if (url) return void attempt(() => main('main.openExternal', { url }));
    set({ inboxOpen: false });
    // The list holds every repository's items: the item's own opens first.
    if (runId) return void enterWorkspace(workspaceId).then((there) => there && set({ tab: 'workflows', focusRunId: runId }));
    if (sessionId) void openSession(sessionId, workspaceId);
    else set({ tab: 'sessions' });
  };
  // PL-22: a paused loop opens on the Loops page of its own repository.
  const openLoop = ({ runId, workspaceId }: { runId: string; workspaceId: string }) => {
    set({ inboxOpen: false });
    void enterWorkspace(workspaceId).then((there) => there && set({ tab: 'loops', focusLoopId: runId }));
  };
  const openPlan = (sessionId: string, requestId: string) => {
    set({ timelineFocus: { sessionId, key: permissionItemKey(requestId), seq: Date.now() } });
    go(sessionId);
  };
  const answer = async (sessionId: string, requestId: string, kind: 'allow' | 'reject') => {
    // A session that is not loaded (another repository's) is read here: the answer is given, whatever is open.
    const view = views[sessionId] ?? ((await attempt(() => host.call('sessions.open', { sessionId })))?.opened as OpenedSession | undefined)?.view;
    const item = view?.items.find((i) => i.kind === 'permission' && i.requestId === requestId);
    if (item?.kind === 'permission' && isPlanItem(item)) return openPlan(sessionId, requestId);
    const option = item?.kind === 'permission' ? item.options.find((o) => o.kind === `${kind}_once`) : undefined;
    // A key never gives a standing answer: with only those on offer, the session opens and the user reads them.
    if (!option) return go(sessionId);
    void attempt(() => host.call('sessions.answerPermission', { sessionId, requestId, optionId: option.optionId }));
  };
  const dismissable = items.filter((i) => !answerKinds.has(i.kind)).length;
  const waiting = items.length - dismissable;
  const dismissAll = async () => {
    for (const id of Object.keys(attention)) useTerminals.getState().clearAttention(id);
    const res = await attempt(() => host.call('inbox.dismissAll', {}));
    select(0);
    if (res) useStore.getState().toast(waiting ? `Dismissed. ${waiting} still ${waiting === 1 ? 'waits' : 'wait'} for your answer.` : 'Dismissed everything.');
  };
  return (
    <Modal
      open={open}
      onOpenChange={(o) => set({ inboxOpen: o })}
      title="Needs you"
      description="Arrow keys move, Enter opens (pull requests open on GitHub, questions in their session). On an approval, A allows once and R rejects."
      // AP-12: after the list, so opening still focuses the list, not a control.
      footer={
        <div className="flex w-full items-center gap-2">
          <Button size="dense" variant="secondary" disabled={!dismissable} onClick={() => void dismissAll()} icon={<CheckCheck className="size-4" aria-hidden="true" />}>
            Dismiss all
          </Button>
          <span className="min-w-0 flex-1 text-[12px] text-ink-muted">{waiting ? 'Approvals, questions and gates stay until you answer them.' : ''}</span>
          <Tooltip label={muted ? 'Unmute notifications' : 'Mute notifications'} description={muted ? 'Desktop notifications are muted. Needs you still lists everything.' : 'Desktop notifications are on. Select to mute them; Needs you still lists everything.'}>
            {/* Lit while desktop notifications are on; plain, with the bell crossed out, while they are muted. */}
            <Button
              size="icon"
              variant="ghost"
              className={cx(muted ? '!text-ink-muted' : '!border-accent !bg-accent-tint !text-accent-soft shadow-[0_0_14px_-4px_var(--accent-glow)]')}
              aria-label={muted ? 'Unmute notifications' : 'Mute notifications'}
              data-state={muted ? 'muted' : 'on'}
              data-testid="mute-notifications"
              onClick={() => void setNotificationsMuted(!muted)}
            >
              {muted ? <BellOff className="size-4" aria-hidden="true" /> : <Bell className="size-4" aria-hidden="true" />}
            </Button>
          </Tooltip>
        </div>
      }
    >
      {items.length ? (
      <div
        role="listbox"
        aria-label="Needs you"
        tabIndex={0}
        autoFocus
        className="flex flex-col gap-4 rounded-[var(--radius)] outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent/50"
        onKeyDown={(e) => {
          // Ctrl A selects text and Ctrl R reloads: neither answers a request.
          if (e.ctrlKey || e.metaKey || e.altKey) return;
          const cur = items[selected];
          // A key held down would answer the next request as soon as it moves up, before anyone has read it.
          if (e.repeat && !e.key.startsWith('Arrow')) return e.preventDefault();
          if (e.key === 'ArrowDown') select(Math.min(items.length - 1, selected + 1));
          else if (e.key === 'ArrowUp') select(Math.max(0, selected - 1));
          else if (e.key === 'Enter' && cur?.loop) openLoop(cur.loop);
          else if (e.key === 'Enter' && cur) go(cur.sessionId, cur.runId, cur.url, cur.terminalId, cur.workspaceId);
          // A and R answer approvals only: a question is never answered with an option the user has not seen.
          else if ((e.key === 'a' || e.key === 'r') && cur?.kind === 'permission' && cur.requestId && cur.sessionId) void answer(cur.sessionId, cur.requestId, e.key === 'a' ? 'allow' : 'reject');
          else return;
          e.preventDefault();
        }}
      >
        {([['blocking', 'Blocking an agent', blocking], ['later', 'For later', later]] as const).map(([group, heading, list], g) =>
          list.length ? (
        <div key={group} role="group" aria-labelledby={`${groupsId}-${group}`} className="flex flex-col gap-2">
        <SectionLabel id={`${groupsId}-${group}`} role="presentation">
          {heading} <span className="tabular-nums">({list.length})</span>
        </SectionLabel>
        <AnimatePresence initial={false}>
        {list.map((it, j) => {
          const i = g === 0 ? j : blocking.length + j;
          const kind = (it.outcome && REVIEW_OUTCOMES[it.outcome]) ?? KINDS[it.kind] ?? { label: it.kind, icon: Info };
          const Icon = kind.icon;
          return (
            <motion.div key={it.key} role="option" onFocus={() => select(i)} aria-selected={i === selected} data-kind={it.kind} layout="position" variants={listItem} initial="initial" animate="animate" exit="exit" transition={{ layout: layoutTransition }}>
              <button
                type="button"
                aria-keyshortcuts={shortcut('inbox.go').aria}
                onClick={() => it.loop ? openLoop(it.loop) : go(it.sessionId, it.runId, it.url, it.terminalId, it.workspaceId)}
                className={cx('flex w-full items-start gap-3 rounded-[var(--radius)] border px-3 py-2 text-left', i === selected ? 'border-attention-line bg-attention-tint' : 'border-line')}
              >
                <Icon className={cx('mt-0.5 size-4 shrink-0', PR_KINDS.has(it.kind) ? 'text-accent-soft' : 'text-ink-muted')} aria-hidden="true" />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="font-semibold">{it.title}</span>
                  {/* PL-11: whose request it is, by mark and name. */}
                  {it.sessionId && it.named ? (
                    <SessionLabel sessionId={it.sessionId} fallback={it.sub} className="text-ink-muted" />
                  ) : (
                    <span className="truncate text-ink-muted">{it.sub}</span>
                  )}
                  <WaitingTime since={it.since} />
                </span>
                {/* HI-16: a request from a bench attempt says so. */}
                {it.bench ? <Badge className="shrink-0">Bench</Badge> : null}
                <Badge tone={PR_KINDS.has(it.kind) ? 'accent' : 'neutral'} className="shrink-0">
                  {it.kind === 'permission' && planOf(it.sessionId, it.requestId) ? 'Plan' : kind.label}
                </Badge>
              </button>
              {it.kind === 'reviewed' && it.url ? <ReviewedActions url={it.url} title={it.title} /> : null}
              {it.kind === 'review' && it.url ? <RequestActions url={it.url} title={it.title} /> : null}
              {/* CO-16: a note waits for Deliver, Edit or Drop. */}
              {it.kind === 'note' && it.note ? <NoteActions note={it.note} /> : null}
              {/* A start that never finished (setup, worktree, agent start or its timeout) can run again; queued messages wait for it. */}
              {it.retry && it.sessionId ? (
                <div className="mt-1 flex gap-2 pl-10" onKeyDown={(e) => e.stopPropagation()}>
                  <Button size="dense" icon={<RotateCcw className="size-4" aria-hidden="true" />} aria-label={`Try again: ${it.sub}`} onClick={() => void attempt(() => host.call('sessions.retryStart', { sessionId: it.sessionId! }))}>
                    Try again
                  </Button>
                </div>
              ) : null}
              {it.kind === 'permission' && it.requestId && it.sessionId && planOf(it.sessionId, it.requestId) ? (
                <div className="mt-1 flex gap-2 pl-10" onKeyDown={(e) => e.stopPropagation()}>
                  <Button size="dense" icon={<FileText className="size-4" aria-hidden="true" />} aria-label={`Open the plan: ${it.title}`} onClick={() => openPlan(it.sessionId!, it.requestId!)}>
                    Open the plan
                  </Button>
                </div>
              ) : it.kind === 'permission' && it.requestId && it.sessionId ? (
                // A and R answer the selected approval; these buttons answer this one. Their own keys stay theirs.
                <div className="mt-1 flex gap-2 pl-10" onKeyDown={(e) => e.stopPropagation()}>
                  <Tooltip label="Allow once" shortcut={shortcut('inbox.allow').label}><Button
                    size="dense"
                    icon={<Check className="size-4" aria-hidden="true" />}
                    aria-label={`Allow once: ${it.title}`}
                    aria-keyshortcuts={shortcut('inbox.allow').aria}
                    onClick={() => answer(it.sessionId!, it.requestId!, 'allow')}
                  >
                    Allow once
                  </Button></Tooltip>
                  <Tooltip label="Reject" shortcut={shortcut('inbox.reject').label}><Button
                    size="dense"
                    variant="ghost"
                    icon={<X className="size-4" aria-hidden="true" />}
                    aria-label={`Reject: ${it.title}`}
                    aria-keyshortcuts={shortcut('inbox.reject').aria}
                    onClick={() => answer(it.sessionId!, it.requestId!, 'reject')}
                  >
                    Reject
                  </Button></Tooltip>
                </div>
              ) : null}
            </motion.div>
          );
        })}
        </AnimatePresence>
        </div>
          ) : null,
        )}
      </div>
      ) : (
        // An empty listbox drew a bare focus ring above this. Focus lands here instead of on a footer button.
        <div tabIndex={-1} autoFocus className="outline-none focus-visible:outline-none">
          <EmptyState icon={<CheckCheck className="size-5" />} title="Nothing is waiting on you" body="Approvals and questions from every session appear here." />
        </div>
      )}
    </Modal>
  );
}

/** The loads behind values the footer Save writes. Status checks (the sandbox probe can be slow) do not hold Save. */
const SAVED_LOADS = new Set<string>(['settings.get', 'quota.settings.get']);

/** A host client that records the loads of saved values, so Settings knows when they have all arrived. */
function recordingHost(loads: SettingLoad[]): Pick<typeof host, 'call'> {
  return {
    call: ((method, input) => {
      const p = host.call(method, input);
      if (SAVED_LOADS.has(method)) loads.push({ key: method === 'settings.get' ? (input as { key: string }).key : method, done: p });
      return p;
    }) as typeof host.call,
  };
}

/** HI-04: a limit field's value: empty is no limit, anything else a whole number from 1 to `max`. */
const limitInput = (value: string, max: number): number | null => (value.trim() === '' ? null : Math.min(max, Math.max(1, Math.round(Number(value)) || 1)));

/** A typed agent limit as a whole number from 1 to `max`; empty or not a number becomes `fallback`. */
function clampAgentLimit(typed: number, max: number, fallback: number): number {
  const n = Math.round(typed);
  return Number.isFinite(n) && n >= 1 ? Math.min(max, n) : fallback;
}

/** HI-05: agents, workspace setup, notifications, retention, external editor, connectors. No telemetry setting. */
export function SettingsDialog() {
  const open = useStore((s) => s.settingsOpen);
  const set = useStore((s) => s.set);
  const workspaceId = useStore((s) => s.workspaceId);
  const toast = useStore((s) => s.toast);
  // PL-02 and GN-01: how many agents may work at once, for the normal method and for reasoning helpers.
  const [cap, setCap] = useState(DEFAULT_CONCURRENCY_CAP);
  const [reasoningAgents, setReasoningAgents] = useState(DEFAULT_REASONING_AGENTS);
  // The stored limits load after the dialog opens; a value the user already typed is never replaced by that load.
  const limitTyped = useRef({ cap: false, reasoning: false, startTimeout: false });
  // How long an agent may take to start, in seconds (0 = no limit). Kept as typed text until Save checks it.
  const [startTimeout, setStartTimeout] = useState(String(DEFAULT_START_TIMEOUT_SECONDS));
  const [limits, setLimits] = useState<Limits>(DEFAULT_LIMITS);
  const [setupFile, setSetupFile] = useState<{ exists: boolean; content: string } | null>(null);
  const [creds, setCreds] = useState<{ available: boolean; backend: string; stored: string[] } | null>(null);
  const [token, setToken] = useState({ shortcut: '', github: '' });
  const [share, setShare] = useState(false);
  const [autoTriggers, setAutoTriggers] = useState(false);
  const [containment, setContainment] = useState<ContainmentStatus | null>(null);
  const [sandboxByDefault, setSandboxByDefault] = useState(true);
  const [runInPlace, setRunInPlace] = useState(false);
  const [attachGitOnly, setAttachGitOnly] = useState(false); // ST-03
  const [claudeNoConsoles, setClaudeNoConsoles] = useState(false);
  const [keepRunning, setKeepRunning] = useState(true);
  const [stayAwake, setStayAwake] = useState(defaultStayAwake); // PL-16
  const [sentinel, setSentinel] = useState(() => readSentinelSettings(null)); // CO-17
  const [alwaysOn, setAlwaysOn] = useState(false); // PL-18
  const [attentionWindow, setAttentionWindow] = useState(0); // AP-17
  const [reviewBudget, setReviewBudget] = useState<ReviewBudgetDraft>(() => { const d = readReviewBudget(null); return { mode: d.mode, minutes: String(d.minutes) }; }); // PL-21
  const [githubCheck, setGithubCheck] = useState(DEFAULT_GITHUB_CHECK_MINUTES); // AP-16
  // AP-16: chosen before the stored value arrived: the choice stays.
  const githubCheckChosen = useRef(false);
  const [modelLists, setModelLists] = useState<ModelLists>({}); // ST-09
  const [reportedModels, setReportedModels] = useState<ReportedModels>({}); // ST-09
  const [cliRefresh, setCliRefresh] = useState(DEFAULT_CLI_STATUS_REFRESH_SECONDS); // ST-09
  const cliRefreshChosen = useRef(false);
  // PL-20: the home page, shown as it applies now (a deleted page of your own reads as Sessions).
  const homeNow = useHomeKey();
  const [home, setHome] = useState(homeNow);
  const homeChosen = useRef(false);
  useEffect(() => {
    if (!homeChosen.current) setHome(homeNow);
  }, [homeNow]);
  const [remoteReconnect, setRemoteReconnect] = useState<RemoteReconnectDraft>({ maxBackoffSeconds: 300, autoReconnect: true }); // HI-17
  /** HI-15: remounts the sections an import can change. */
  const [imported, setImported] = useState(0);
  const [loops, setLoops] = useState<LoopSettings>({ enabled: true, stopTurn: false });
  const [contextSettings, setContextSettings] = useState<ContextSettings>(() => ContextSettings.parse({}));
  const [receipts, setReceipts] = useState<ReceiptSettings>({ enabled: true, notify: true });
  // SR-11: the margin after a reset, extra wording patterns (one per line) and the notification.
  const [quota, setQuota] = useState({ marginMinutes: 2, patterns: '', notify: true });
  const quotaParsed = QuotaSettings.safeParse({ marginMinutes: quota.marginMinutes, notify: quota.notify, patterns: quota.patterns.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) });
  const quotaError = quotaParsed.success ? null : (quotaParsed.error.issues[0]?.message ?? 'Check the usage limit settings.');
  const [ruleAdvice, setRuleAdvice] = useState<RuleAdviceSettings>({ enabled: true, threshold: 3 });
  const [lessonAdvice, setLessonAdvice] = useState(true);
  const [autoWatch, setAutoWatchState] = useState(true);
  // PL-11: ask "Sending to" right after a session switch.
  const [sendGuardOn, setSendGuardOn] = useState(true);
  // ST-11: ask agents for a suggested next prompt.
  const [suggestionsOn, setSuggestionsOn] = useState(true);
  const [commandHelpOn, setCommandHelpOn] = useState(true);
  const [keepOutputOn, setKeepOutputOn] = useState(true);
  // Save waits for the values to load, so it never writes the defaults over what is stored.
  const [loaded, setLoaded] = useState(false);
  // Settings whose stored value could not be read: Save leaves them as they are.
  const [unread, setUnread] = useState<ReadonlySet<string>>(new Set());
  // Settings the user changed before their stored value arrived: the load leaves the choice alone.
  const chosen = useRef(new Set<string>());
  const mine = <T,>(key: string, setter: (v: T) => void) => (v: T) => {
    chosen.current.add(key);
    setter(v);
  };
  const keep = <T,>(key: string, setter: (v: T) => void) => (v: T) => {
    if (!chosen.current.has(key)) setter(v);
  };
  // Workspace rules have their own Save; unsaved rule changes are saved by the footer Save too, or closing warns.
  const saveRules = useRef<(() => Promise<boolean>) | null>(null);
  const [rulesDirty, setRulesDirty] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const onRulesPending = (pending: (() => Promise<boolean>) | null) => {
    saveRules.current = pending;
    setRulesDirty(!!pending);
    if (!pending) setConfirmClose(false);
  };
  const close = (force = false) => {
    if (rulesDirty && !force) return setConfirmClose(true);
    setConfirmClose(false);
    set({ settingsOpen: false });
  };

  useEffect(() => {
    // Closed without saving: what was typed is dropped, so the next open shows the stored limits again.
    if (!open) {
      limitTyped.current = { cap: false, reasoning: false, startTimeout: false };
      githubCheckChosen.current = false;
      cliRefreshChosen.current = false;
      homeChosen.current = false;
      chosen.current = new Set();
      return;
    }
    setLoaded(false);
    setUnread(new Set());
    let cancelled = false;
    const loads: SettingLoad[] = [];
    // Shadows the bridge for this effect only: every load below is recorded.
    const host = recordingHost(loads);
    void attempt(() => host.call('containment.status', { refresh: true })).then((s) => setContainment(s ?? null));
    void host.call('settings.get', { key: 'sandbox.byDefault' }).then((v) => keep('sandbox.byDefault', setSandboxByDefault)(v.value !== false));
    void host.call('settings.get', { key: 'sessions.runInPlace' }).then((v) => keep('sessions.runInPlace', setRunInPlace)(v.value === true));
    void host.call('settings.get', { key: ATTACH_GIT_ONLY_SETTING }).then((v) => keep(ATTACH_GIT_ONLY_SETTING, setAttachGitOnly)(v.value === true)); // ST-03
    void host.call('settings.get', { key: 'agents.claudeNoConsoleWindows' }).then((v) => keep('agents.claudeNoConsoleWindows', setClaudeNoConsoles)(v.value === true));
    void host.call('settings.get', { key: 'app.keepRunningInBackground' }).then((v) => keep('app.keepRunningInBackground', setKeepRunning)(v.value !== false));
    void host.call('settings.get', { key: STAY_AWAKE_SETTING }).then((v) => keep(STAY_AWAKE_SETTING, setStayAwake)(parseStayAwake(v.value))); // PL-16
    void host.call('settings.get', { key: SENTINEL_SETTING }).then((v) => keep(SENTINEL_SETTING, setSentinel)(readSentinelSettings(v.value))); // CO-17
    void host.call('settings.get', { key: ALWAYS_ON_SETTING }).then((v) => keep(ALWAYS_ON_SETTING, setAlwaysOn)(v.value === true)); // PL-18
    void host.call('settings.get', { key: ATTENTION_WINDOW_SETTING }).then((v) => keep(ATTENTION_WINDOW_SETTING, setAttentionWindow)(readAttentionWindow(v.value))); // AP-17
    void host.call('settings.get', { key: REVIEW_BUDGET_SETTING }).then((v) => {
      const b = readReviewBudget(v.value);
      keep(REVIEW_BUDGET_SETTING, setReviewBudget)({ mode: b.mode, minutes: String(b.minutes) });
    }); // PL-21
    void host.call('settings.get', { key: GITHUB_CHECK_SETTING }).then((v) => !githubCheckChosen.current && setGithubCheck(readGitHubCheckMinutes(v.value))); // AP-16
    void host.call('settings.get', { key: MODEL_LISTS_SETTING }).then((v) => {
      const lists = ModelLists.safeParse(v.value ?? {});
      keep(MODEL_LISTS_SETTING, setModelLists)(lists.success ? lists.data : {});
    }); // ST-09
    void host.call('settings.get', { key: 'bench.advertised' }).then((v) => setReportedModels((v.value ?? {}) as ReportedModels)); // ST-09
    void host.call('settings.get', { key: CLI_STATUS_REFRESH_SETTING }).then((v) => !cliRefreshChosen.current && setCliRefresh(readCliStatusRefresh(v.value))); // ST-09
    // HI-17: how ADE reconnects to remote workspaces.
    void Promise.all([host.call('settings.get', { key: 'remote.maxBackoffSeconds' }), host.call('settings.get', { key: 'remote.autoReconnect' })]).then(([max, auto]) =>
      keep('remote', setRemoteReconnect)(readRemoteReconnect(max.value, auto.value)),
    );
    void host.call('settings.get', { key: 'concurrencyCap' }).then((v) => {
      if (!limitTyped.current.cap) setCap(readAgentLimit(v.value, MAX_CONCURRENCY_CAP, DEFAULT_CONCURRENCY_CAP));
    });
    void host.call('settings.get', { key: REASONING_AGENTS_SETTING }).then((v) => {
      if (!limitTyped.current.reasoning) setReasoningAgents(readAgentLimit(v.value, MAX_REASONING_AGENTS, DEFAULT_REASONING_AGENTS));
    });
    void host.call('settings.get', { key: START_TIMEOUT_SETTING }).then((v) => {
      if (!limitTyped.current.startTimeout) setStartTimeout(String(readStartTimeout(v.value)));
    });
    void host.call('settings.get', { key: 'limits' }).then((v) => keep('limits', setLimits)(readLimits(v.value)));
    void host.call('settings.get', { key: 'loops' }).then((v) => {
      const parsed = LoopSettings.safeParse(v.value ?? {});
      keep('loops', setLoops)(parsed.success ? parsed.data : { enabled: true, stopTurn: false });
    });
    void host.call('settings.get', { key: 'context' }).then((v) => {
      const parsed = ContextSettings.safeParse(v.value ?? {});
      keep('context', setContextSettings)(parsed.success ? parsed.data : ContextSettings.parse({}));
    });
    void host.call('quota.settings.get', {}).then((v) => keep('quota', setQuota)({ marginMinutes: v.marginMinutes, notify: v.notify, patterns: v.patterns.join('\n') }));
    void host.call('settings.get', { key: 'receipts' }).then((v) => {
      const parsed = ReceiptSettings.safeParse(v.value ?? {});
      keep('receipts', setReceipts)(parsed.success ? parsed.data : { enabled: true, notify: true });
    });
    void host.call('settings.get', { key: 'ruleAdvice' }).then((v) => {
      const parsed = RuleAdviceSettings.safeParse(v.value ?? {});
      keep('ruleAdvice', setRuleAdvice)(parsed.success ? parsed.data : { enabled: true, threshold: 3 });
    });
    void host.call('settings.get', { key: 'lessonAdvice' }).then((v) => {
      const parsed = LessonAdviceSettings.safeParse(v.value ?? {});
      keep('lessonAdvice', setLessonAdvice)(parsed.success ? parsed.data.enabled : true);
    });
    void host.call('settings.get', { key: AUTO_WATCH_SETTING }).then((v) => keep(AUTO_WATCH_SETTING, setAutoWatchState)(v.value !== false));
    void host.call('settings.get', { key: SEND_GUARD_SETTING }).then((v) => keep(SEND_GUARD_SETTING, setSendGuardOn)(v.value !== false));
    void host.call('settings.get', { key: PROMPT_SUGGESTIONS_SETTING }).then((v) => keep(PROMPT_SUGGESTIONS_SETTING, setSuggestionsOn)(v.value !== false));
    void host.call('settings.get', { key: COMMAND_HELP_SETTING }).then((v) => keep(COMMAND_HELP_SETTING, setCommandHelpOn)(v.value !== false));
    void host.call('settings.get', { key: KEEP_COMMAND_OUTPUT_SETTING }).then((v) => keep(KEEP_COMMAND_OUTPUT_SETTING, setKeepOutputOn)(v.value !== false));
    void main('main.credentials.status', {}).then(setCreds);
    void host.call('settings.get', { key: 'connectors.shareWithAgents' }).then((v) => keep('connectors.shareWithAgents', setShare)(v.value === true));
    void host.call('settings.get', { key: 'workflows.autoTriggers' }).then((v) => keep('workflows.autoTriggers', setAutoTriggers)(v.value === true));
    if (workspaceId) void host.call('workspace.setupFile', { workspaceId }).then(setSetupFile);
    // A load that fails does not hold Save for ever: the setting it reads is left out of the save instead.
    void unreadSettings(loads).then((failed) => {
      if (cancelled) return;
      setUnread(failed);
      setLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [open, workspaceId]);

  const save = async () => {
    if (!loaded) return;
    let failed = 0;
    // Shadows the store's attempt for this function only: every failed save is counted, so the toast is truthful.
    const attempt = async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
      const result = await attemptOnce(fn);
      if (result === undefined) failed++;
      return result;
    };
    // A setting whose stored value could not be read is not written: the value shown is a default, not the user's.
    const store = async (key: string, value: unknown): Promise<boolean> => !unread.has(key) && (await attempt(() => host.call('settings.set', { key, value }))) !== undefined;
    const rulesSaved = saveRules.current ? await saveRules.current() : null;
    if (rulesSaved === false) failed++;
    const savedCap = clampAgentLimit(cap, MAX_CONCURRENCY_CAP, DEFAULT_CONCURRENCY_CAP);
    const savedReasoning = clampAgentLimit(reasoningAgents, MAX_REASONING_AGENTS, DEFAULT_REASONING_AGENTS);
    await store('concurrencyCap', savedCap);
    await store(REASONING_AGENTS_SETTING, savedReasoning);
    // Show what was stored (25 becomes 20), and let later loads apply again.
    setCap(savedCap);
    setReasoningAgents(savedReasoning);
    // A start timeout out of range is not saved, and says why.
    const timeout = StartTimeoutSeconds.safeParse(startTimeout.trim() === '' ? Number.NaN : Number(startTimeout));
    if (timeout.success) {
      if (await store(START_TIMEOUT_SETTING, timeout.data)) setStartTimeout(String(timeout.data));
    } else {
      failed++;
      toast(`The agent start timeout was not saved: ${timeout.error.issues[0]?.message ?? 'check the value.'}`, 'danger');
    }
    limitTyped.current = { cap: false, reasoning: false, startTimeout: false };
    await store('limits', limits);
    await store('loops', loops);
    const context = ContextSettings.parse({ ...contextSettings, warnAt: Math.max(60, Math.min(95, Math.round(contextSettings.warnAt) || 80)) });
    if (await store('context', context)) useContextSettings.getState().put(context);
    if (unread.has('quota.settings.get')) {
      // Not read, so not written.
    } else if (quotaParsed.success) {
      const saved = await attempt(() => host.call('quota.settings.set', quotaParsed.data));
      if (saved) useQuota.getState().putSettings(saved);
    } else {
      failed++;
      toast(`Usage limit settings were not saved: ${quotaError}`, 'danger');
    }
    await store('receipts', receipts);
    await store('ruleAdvice', ruleAdvice);
    await store('lessonAdvice', { enabled: lessonAdvice });
    await store('connectors.shareWithAgents', share);
    await store('workflows.autoTriggers', autoTriggers);
    await store('sandbox.byDefault', sandboxByDefault);
    await store('sessions.runInPlace', runInPlace);
    if (await store(ATTACH_GIT_ONLY_SETTING, attachGitOnly)) useAttachSetting.getState().put(attachGitOnly); // ST-03
    if (platform() === 'win32') await store('agents.claudeNoConsoleWindows', claudeNoConsoles);
    await store('app.keepRunningInBackground', keepRunning);
    await store(STAY_AWAKE_SETTING, stayAwake); // PL-16
    await store(SENTINEL_SETTING, sentinel); // CO-17
    await store(ALWAYS_ON_SETTING, alwaysOn); // PL-18
    await store(ATTENTION_WINDOW_SETTING, attentionWindow); // AP-17
    // PL-21: a budget out of range is not saved, and says why.
    const budget = ReviewBudgetSettings.safeParse({ mode: reviewBudget.mode, minutes: reviewBudget.minutes.trim() === '' ? Number.NaN : Number(reviewBudget.minutes) });
    if (budget.success) await store(REVIEW_BUDGET_SETTING, budget.data);
    else if (!unread.has(REVIEW_BUDGET_SETTING)) {
      failed++;
      toast(`The review budget was not saved: ${budget.error.issues[0]?.message ?? 'check the value.'}`, 'danger');
    }
    await store(GITHUB_CHECK_SETTING, githubCheck); // AP-16
    await store(CLI_STATUS_REFRESH_SETTING, cliRefresh); // ST-09
    // ST-09: a model id that does not fit is not saved, and says why.
    const lists = ModelLists.safeParse(tidyModelLists(modelLists));
    if (!lists.success) {
      failed++;
      toast(`The model lists were not saved: ${lists.error.issues[0]?.message ?? 'check the ids.'}`, 'danger');
    } else if (await store(MODEL_LISTS_SETTING, lists.data)) {
      setModelLists(lists.data);
      useModelLists.getState().put(lists.data);
    }
    if (home !== homeNow && !(await setHomePage(home))) failed++; // PL-20
    // HI-17: a typed maximum wait out of range is not saved, and says why.
    const remoteError = remoteSettingsError(remoteReconnect);
    if (unread.has('remote.maxBackoffSeconds') || unread.has('remote.autoReconnect')) {
      // Not read, so not written.
    } else if (remoteError) {
      failed++;
      toast(`Remote workspace settings were not saved: ${remoteError}`, 'danger');
    } else {
      await store('remote.maxBackoffSeconds', remoteReconnect.maxBackoffSeconds);
      await store('remote.autoReconnect', remoteReconnect.autoReconnect);
    }
    if (await store(AUTO_WATCH_SETTING, autoWatch)) setAutoWatch(autoWatch);
    if (await store(SEND_GUARD_SETTING, sendGuardOn)) useSendGuardSetting.getState().put(sendGuardOn);
    if (await store(PROMPT_SUGGESTIONS_SETTING, suggestionsOn)) useSuggestionSetting.getState().put(suggestionsOn);
    await store(KEEP_COMMAND_OUTPUT_SETTING, keepOutputOn);
    if (await store(COMMAND_HELP_SETTING, commandHelpOn)) useCommandHelpSetting.getState().put(commandHelpOn);
    if (workspaceId) useStore.getState().refreshRuleAdvice(workspaceId);
    if (workspaceId) useStore.getState().refreshLessonAdvice(workspaceId);
    if (failed) return toast(failed === 1 ? 'One setting was not saved. The others were.' : `${failed} settings were not saved. The others were.`, 'danger');
    toast(rulesSaved ? 'Settings and workspace rules saved.' : 'Settings saved.');
    close(true);
  };

  const settingsSections: SettingsSection[] = [
    { id: 'settings-general', label: 'General', icon: Coffee }, // PL-16
    { id: 'settings-clis', label: 'CLIs', icon: SquareTerminal }, // ST-09
    { id: 'settings-sentinel', label: 'Sentinel', icon: Radar }, // CO-17
    { id: 'settings-updates', label: 'Updates', icon: Download }, // PK-03
    { id: 'settings-agent-limits', label: 'Agent limits', icon: Gauge }, // PL-02, GN-01, PL-21
    { id: 'settings-sessions', label: 'Sessions and terminals', icon: MessagesSquare },
    { id: 'settings-setup', label: 'Setup and connectors', icon: Plug },
    { id: 'settings-remote', label: 'Remote workspaces', icon: Server }, // HI-17
    { id: 'settings-telegram', label: 'Telegram', icon: Send },
    { id: 'settings-workflows', label: 'Workflows', icon: Workflow },
    { id: 'settings-containment', label: 'Containment', icon: Shield },
    { id: 'settings-lessons', label: 'Lessons', icon: GraduationCap }, // ED-05: also without a workspace, for all of them
    ...(workspaceId
      ? [
          { id: 'settings-rules', label: 'Workspace rules', icon: ScrollText },
          { id: 'settings-sensitive', label: 'Sensitive changes', icon: ShieldAlert },
          { id: 'settings-sync', label: 'Work item sync', icon: RefreshCw },
          { id: 'settings-instructions', label: 'Instruction files', icon: FileText },
          { id: 'settings-audit', label: 'Audit log', icon: FileClock },
          { id: 'settings-sharing', label: 'Export and import', icon: ArrowLeftRight },
        ]
      : []),
    { id: 'settings-mcp', label: 'MCP servers', icon: Server },
  ];
  return (
    <Modal
      open={open}
      onOpenChange={(o) => (o ? set({ settingsOpen: true }) : close(confirmClose))}
      title="Settings"
      wide
      footer={
        <>
          {confirmClose ? (
            <span role="alert" className="mr-auto self-center text-[12px] text-ink">
              Your rule changes are not saved.
            </span>
          ) : unread.size ? (
            <span role="status" className="mr-auto self-center text-[12px] text-ink-muted">
              Some settings could not be read. Close and open Settings to try again.
            </span>
          ) : null}
          <Button onClick={() => close(confirmClose)}>{confirmClose ? 'Close without saving' : 'Close'}</Button>
          <Button icon={<Save className="size-4" aria-hidden="true" />} variant="primary" disabled={!loaded} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <SettingsLayout sections={settingsSections}>
        <SettingsPart id="settings-general">
          <StayAwakeSettingsSection value={stayAwake} onChange={mine(STAY_AWAKE_SETTING, setStayAwake)} />
          <AlwaysOnSetting value={alwaysOn} onChange={mine(ALWAYS_ON_SETTING, setAlwaysOn)} />
          <AttentionWindowSetting value={attentionWindow} onChange={mine(ATTENTION_WINDOW_SETTING, setAttentionWindow)} />
          <HomePageSetting
            value={home}
            onChange={(k) => {
              homeChosen.current = true;
              setHome(k);
            }}
          />
          <GitHubCheckSetting
            value={githubCheck}
            onChange={(m) => {
              githubCheckChosen.current = true;
              setGithubCheck(m);
            }}
          />
          <CliRefreshSetting
            value={cliRefresh}
            onChange={(n) => {
              cliRefreshChosen.current = true;
              setCliRefresh(n);
            }}
          />
          <AnimationSettings />
        </SettingsPart>
        <SettingsPart id="settings-clis">
          <ModelListSettings value={modelLists} reported={reportedModels} onChange={mine(MODEL_LISTS_SETTING, setModelLists)} />
        </SettingsPart>
        <SettingsPart id="settings-sentinel">
          <SentinelSettingsSection value={sentinel} onChange={mine(SENTINEL_SETTING, setSentinel)} />
        </SettingsPart>
        <SettingsPart id="settings-updates">
          <UpdateSettings />
        </SettingsPart>
        <SettingsPart id="settings-agent-limits">
          <section aria-label="Agent limits" className="flex flex-col gap-3">
            <SectionLabel>Agent limits</SectionLabel>
            <p className="m-0 text-[12px] text-ink-muted">Changes apply to the next agent that starts. Lowering a limit never stops an agent that is already working.</p>
            <Field
              label="Agents working at once (normal method)"
              htmlFor="set-cap"
              hint={`From 1 to ${MAX_CONCURRENCY_CAP}. Each session is one agent. More sessions than this wait as Queued and start when one finishes.`}
            >
              <input id="set-cap" type="number" min={1} max={MAX_CONCURRENCY_CAP} value={cap} onChange={(e) => {
                limitTyped.current.cap = true;
                setCap(Number(e.target.value));
              }} className={inputClass} />
            </Field>
            <Field
              label="Background agents for reasoning methods"
              htmlFor="set-reasoning-agents"
              hint={`From 1 to ${MAX_REASONING_AGENTS}, shared by every reasoning run at once. Reasoning steps over this wait their turn. These read-only helpers do not count towards the sessions limit above.`}
            >
              <input
                id="set-reasoning-agents"
                type="number"
                min={1}
                max={MAX_REASONING_AGENTS}
                value={reasoningAgents}
                onChange={(e) => {
                  limitTyped.current.reasoning = true;
                  setReasoningAgents(Number(e.target.value));
                }}
                className={inputClass}
              />
            </Field>
            <Field
              label="Agent start timeout (seconds)"
              htmlFor="set-start-timeout"
              hint={`0 for no limit, or from ${MIN_START_TIMEOUT_SECONDS} to ${MAX_START_TIMEOUT_SECONDS}. An agent that has not started by then is stopped and the session waits in Needs you with Try again; its messages stay queued. The first run of an agent can be slow because its adapter installs, and time while ADE installs the agent does not count.`}
            >
              <input
                id="set-start-timeout"
                type="number"
                min={0}
                max={MAX_START_TIMEOUT_SECONDS}
                step={1}
                value={startTimeout}
                onChange={(e) => {
                  limitTyped.current.startTimeout = true;
                  setStartTimeout(e.target.value);
                }}
                className={inputClass}
              />
            </Field>
          </section>
          <ReviewBudgetSetting value={reviewBudget} onChange={mine(REVIEW_BUDGET_SETTING, setReviewBudget)} />
        </SettingsPart>
        <SettingsPart id="settings-sessions">
        <section className="flex flex-col gap-3">
          <SectionLabel>Sessions</SectionLabel>
          <Field label="Maximum turns per session" htmlFor="set-turns" hint={`From 1 to ${MAX_TURNS}. Leave empty for no limit.`}>
            <input id="set-turns" type="number" min={1} max={MAX_TURNS} value={limits.maxTurns ?? ''} onChange={(e) => mine('limits', setLimits)({ ...limits, maxTurns: limitInput(e.target.value, MAX_TURNS) })} className={inputClass} />
          </Field>
          <Field label="Maximum minutes per turn" htmlFor="set-mins" hint={`From 1 to ${MAX_TURN_MINUTES}. Leave empty for no limit.`}>
            <input id="set-mins" type="number" min={1} max={MAX_TURN_MINUTES} value={limits.maxTurnMinutes ?? ''} onChange={(e) => mine('limits', setLimits)({ ...limits, maxTurnMinutes: limitInput(e.target.value, MAX_TURN_MINUTES) })} className={inputClass} />
          </Field>
          <label className="flex min-h-11 items-start gap-2">
            <input type="checkbox" checked={sendGuardOn} onChange={(e) => mine(SEND_GUARD_SETTING, setSendGuardOn)(e.target.checked)} className="mt-1 size-5 accent-[var(--accent)]" />
            <span>
              Confirm before sending right after switching session
              <span className="block text-[12px] text-ink-muted">Within 2 seconds of a switch, or when a message was started in another session, the composer asks once more and names the session. Enter sends, Escape cancels.</span>
            </span>
          </label>
          <label className="flex min-h-11 items-start gap-2">
            <input type="checkbox" checked={attachGitOnly} onChange={(e) => mine(ATTACH_GIT_ONLY_SETTING, setAttachGitOnly)(e.target.checked)} data-testid="set-attach-git-only" className="mt-1 size-5 accent-[var(--accent)]" />
            <span>
              Attach only files tracked by Git
              <span className="block text-[12px] text-ink-muted">@ and Attach file then leave out new and ignored files. Type @! in a message to choose from every file anyway.</span>
            </span>
          </label>
          <label className="flex min-h-11 items-start gap-2">
            <input type="checkbox" checked={suggestionsOn} onChange={(e) => mine(PROMPT_SUGGESTIONS_SETTING, setSuggestionsOn)(e.target.checked)} data-testid="set-prompt-suggestions" className="mt-1 size-5 accent-[var(--accent)]" />
            <span>
              Show the agent&apos;s suggested next prompt
              <span className="block text-[12px] text-ink-muted">After a turn the chat box offers what to ask next; Tab takes it. Claude Code makes one extra request per turn for this, on your account. Applies to sessions started or reconnected after saving.</span>
            </span>
          </label>
          <label className="flex min-h-11 items-start gap-2">
            <input type="checkbox" checked={commandHelpOn} onChange={(e) => mine(COMMAND_HELP_SETTING, setCommandHelpOn)(e.target.checked)} data-testid="set-command-help" className="mt-1 size-5 accent-[var(--accent)]" />
            <span>
              Help with commands in smart terminals
              <span className="block text-[12px] text-ink-muted">Suggests commands and options while you type, and explains the command over the command history once its name is complete.</span>
            </span>
          </label>
          <label className="flex min-h-11 items-start gap-2">
            <input type="checkbox" checked={keepOutputOn} onChange={(e) => mine(KEEP_COMMAND_OUTPUT_SETTING, setKeepOutputOn)(e.target.checked)} data-testid="set-keep-output" className="mt-1 size-5 accent-[var(--accent)]" />
            <span>
              Keep what commands print, so search finds it
              <span className="block text-[12px] text-ink-muted">For smart terminals, on this computer only, with known secrets masked. The oldest goes first when there is too much. Switching it off deletes what is kept.</span>
            </span>
          </label>
          <label className="flex min-h-11 items-start gap-2">
            <input type="checkbox" checked={loops.enabled} onChange={(e) => mine('loops', setLoops)({ ...loops, enabled: e.target.checked })} className="mt-1 size-5 accent-[var(--accent)]" />
            <span>
              Warn when an agent goes round in circles
              <span className="block text-[12px] text-ink-muted">The same step repeated, the same command failing, or a file switched back and forth, within one turn.</span>
            </span>
          </label>
          <label className={cx('flex min-h-11 items-start gap-2', !loops.enabled && 'opacity-60')}>
            <input type="checkbox" checked={loops.stopTurn} disabled={!loops.enabled} onChange={(e) => mine('loops', setLoops)({ ...loops, stopTurn: e.target.checked })} className="mt-1 size-5 accent-[var(--accent)]" />
            <span>
              Stop the turn if it carries on
              <span className="block text-[12px] text-ink-muted">ADE cancels the turn at twice the warning level. Nothing is undone and nothing lands.</span>
            </span>
          </label>
          <Field label="Context is nearly full at (%)" htmlFor="set-context-warn" hint="From 60 to 95. The context chip, the Sessions list and one notice in the timeline say so.">
            <input
              id="set-context-warn"
              type="number"
              min={60}
              max={95}
              value={contextSettings.warnAt}
              onChange={(e) => mine('context', setContextSettings)({ ...contextSettings, warnAt: Number(e.target.value) })}
              className={inputClass}
            />
          </Field>
          <label className="flex min-h-11 items-start gap-2">
            <input type="checkbox" checked={contextSettings.notify} onChange={(e) => mine('context', setContextSettings)({ ...contextSettings, notify: e.target.checked })} className="mt-1 size-5 accent-[var(--accent)]" />
            <span>
              Notify me when a session&apos;s context is nearly full
              <span className="block text-[12px] text-ink-muted">A desktop notification, once per agent conversation. Off unless you switch it on.</span>
            </span>
          </label>
          <Field label="Minutes after a usage limit resets before resuming" htmlFor="set-quota-margin" hint="From 0 to 30. Resume at suggests the reset the agent gave plus this margin.">
            <input
              id="set-quota-margin"
              type="number"
              min={0}
              max={30}
              value={quota.marginMinutes}
              onChange={(e) => mine('quota', setQuota)({ ...quota, marginMinutes: Number(e.target.value) })}
              className={inputClass}
            />
          </Field>
          <Field label="Extra usage limit wording (one regular expression per line, up to 10)" htmlFor="set-quota-patterns" hint="For an agent whose limit message ADE does not recognise. Case is ignored.">
            <textarea
              id="set-quota-patterns"
              rows={3}
              value={quota.patterns}
              onChange={(e) => mine('quota', setQuota)({ ...quota, patterns: e.target.value })}
              aria-invalid={!!quotaError}
              aria-describedby={quotaError ? 'set-quota-error' : undefined}
              spellCheck={false}
              className={cx(inputClass, 'py-2 font-mono text-[12px]')}
            />
          </Field>
          {quotaError ? (
            <p id="set-quota-error" role="alert" className="m-0 text-[12px] font-semibold text-ink">
              {quotaError}
            </p>
          ) : null}
          <label className="flex min-h-11 items-start gap-2">
            <input type="checkbox" checked={quota.notify} onChange={(e) => mine('quota', setQuota)({ ...quota, notify: e.target.checked })} className="mt-1 size-5 accent-[var(--accent)]" />
            <span>
              Notify me when an agent reports a usage limit
              <span className="block text-[12px] text-ink-muted">One desktop notification per agent and reset time, not one per session.</span>
            </span>
          </label>
          <label className="flex min-h-11 items-start gap-2">
            <input type="checkbox" checked={receipts.enabled} onChange={(e) => mine('receipts', setReceipts)({ ...receipts, enabled: e.target.checked })} className="mt-1 size-5 accent-[var(--accent)]" />
            <span>
              Check what agents say against what they did
              <span className="block text-[12px] text-ink-muted">After each turn ADE compares the agent&apos;s closing message with the commands it ran and the files Git says changed.</span>
            </span>
          </label>
          <label className={cx('flex min-h-11 items-start gap-2', !receipts.enabled && 'opacity-60')}>
            <input type="checkbox" checked={receipts.notify} disabled={!receipts.enabled} onChange={(e) => mine('receipts', setReceipts)({ ...receipts, notify: e.target.checked })} className="mt-1 size-5 accent-[var(--accent)]" />
            <span>Notify me when a finished turn has something to check</span>
          </label>
          <label className="flex min-h-11 items-start gap-2">
            <input type="checkbox" checked={ruleAdvice.enabled} onChange={(e) => mine('ruleAdvice', setRuleAdvice)({ ...ruleAdvice, enabled: e.target.checked })} className="mt-1 size-5 accent-[var(--accent)]" />
            <span>
              Suggest rules from my decisions
              <span className="block text-[12px] text-ink-muted">ADE counts how you answer requests in this repository and offers a rule when you keep deciding the same way. Nothing is added without you.</span>
            </span>
          </label>
          <label className="flex min-h-11 items-start gap-2">
            <input type="checkbox" checked={lessonAdvice} onChange={(e) => mine('lessonAdvice', setLessonAdvice)(e.target.checked)} className="mt-1 size-5 accent-[var(--accent)]" />
            <span>
              Suggest lessons from my corrections
              <span className="block text-[12px] text-ink-muted">When you correct agents the same way in two sessions or to two agents, ADE offers to keep it as a lesson. No model reads your messages.</span>
            </span>
          </label>
          <label className="flex min-h-11 items-start gap-2">
            <input type="checkbox" checked={keepRunning} onChange={(e) => mine('app.keepRunningInBackground', setKeepRunning)(e.target.checked)} className="mt-1 size-5 accent-[var(--accent)]" />
            <span>
              Keep sessions running when the window is closed
              <span className="block text-[12px] text-ink-muted">ADE stays in the system tray while a session is working and notifies you when it needs you.</span>
            </span>
          </label>
          <SectionLabel className="mt-2">Terminals</SectionLabel>
          <label className="flex min-h-11 items-start gap-2">
            <input type="checkbox" checked={autoWatch} onChange={(e) => mine(AUTO_WATCH_SETTING, setAutoWatchState)(e.target.checked)} className="mt-1 size-5 accent-[var(--accent)]" />
            <span>
              Tell me when a long command finishes in a terminal I am not looking at
              <span className="block text-[12px] text-ink-muted">After 30 seconds ADE watches the command and tells you when it ends. Decided from the output alone; nothing leaves this machine.</span>
            </span>
          </label>
          <p className="m-0 text-ink-muted">Discarded sessions keep their final patch for 30 days. Notifications appear when a session needs you, finishes or fails, while ADE is in the background. The external editor comes from the ADE_EDITOR environment variable, or your system default.</p>
        </section>
        </SettingsPart>
        <SettingsPart id="settings-setup">
        <section className="flex flex-col gap-3">
          <SectionLabel>Workspace setup</SectionLabel>
          <p className="m-0 text-ink-muted">Setup commands, files to copy and MCP servers every session receives live in .ade/workspace.yaml, versioned with your code. Write secrets as $VARIABLE; ADE reads them from its environment.</p>
          <pre className="m-0 max-h-40 overflow-auto rounded-[var(--radius)] border border-line bg-surface-sunken p-2.5 font-mono text-[12px]">{setupFile?.exists ? setupFile.content : 'setup:\n  - ["pnpm", "install"]\ncopy:\n  - .env.local\nmcpServers:\n  - name: docs\n    command: ["npx", "-y", "my-docs-mcp"]\n    env:\n      API_KEY: $DOCS_API_KEY'}</pre>
          {!setupFile?.exists ? <span className="text-[12px] text-ink-muted">No file yet; the example above shows the format.</span> : null}
          <SectionLabel className="mt-2">Connectors</SectionLabel>
          {creds && !creds.available ? <p className="m-0 text-danger">No secure credential store is available ({creds.backend}). Install and unlock a keyring to connect.</p> : null}
          {(['shortcut', 'github'] as const).map((k) => (
            <div key={k} className="flex flex-col gap-1.5">
              <div className="flex items-center gap-2">
                <span className="font-semibold">{k === 'shortcut' ? 'Shortcut' : 'GitHub'}</span>
                <Badge tone={creds?.stored.includes(k) ? 'ok' : 'neutral'}>{creds?.stored.includes(k) ? 'Connected' : 'Not connected'}</Badge>
              </div>
              <div className="flex gap-2">
                <label htmlFor={`tok-${k}`} className="sr-only">
                  {k} token
                </label>
                <input id={`tok-${k}`} type="password" autoComplete="off" value={token[k]} onChange={(e) => setToken({ ...token, [k]: e.target.value })} placeholder="Read-only token" className={`${inputClass} flex-1`} disabled={!creds?.available} />
                <Button icon={<Save className="size-4" aria-hidden="true" />}
                  disabled={!token[k].trim() || !creds?.available}
                  onClick={() =>
                    void attempt(() => main('main.credentials.set', { key: k, secret: token[k] }).then(() => true)).then(async (ok) => {
                      if (!ok) return; // it stays in the box to try again
                      setToken((t) => ({ ...t, [k]: '' }));
                      setCreds(await main('main.credentials.status', {}));
                    })
                  }
                >
                  Save {k === 'shortcut' ? 'Shortcut' : 'GitHub'} token
                </Button>
                {creds?.stored.includes(k) ? (
                  <Button icon={<Trash2 className="size-4" aria-hidden="true" />} variant="ghost" onClick={() => void attempt(() => main('main.credentials.delete', { key: k })).then(async () => setCreds(await main('main.credentials.status', {})))}>
                    Remove
                  </Button>
                ) : null}
              </div>
            </div>
          ))}
          <p className="m-0 text-[12px] text-ink-muted">Tokens are encrypted by your operating system's credential store and never written to the database, logs or prompts.</p>
          <label className="flex min-h-11 items-start gap-2">
            <input type="checkbox" checked={share} onChange={(e) => mine('connectors.shareWithAgents', setShare)(e.target.checked)} className="mt-1 size-5 accent-[var(--accent)]" />
            <span>
              Give new sessions the Shortcut connector as an MCP server
              <span className="block text-[12px] text-ink-muted">The agent then holds your Shortcut token. Off by default; only agents that support HTTP MCP receive it.</span>
            </span>
          </label>
        </section>
        </SettingsPart>
        <SettingsPart id="settings-remote">
          <RemoteSettingsSection value={remoteReconnect} onChange={mine('remote', setRemoteReconnect)} />
        </SettingsPart>
        <SettingsPart id="settings-telegram">
        <TelegramSettings available={!!creds?.available} stored={creds?.stored ?? []} onStoredChange={async () => setCreds(await main('main.credentials.status', {}))} />
        </SettingsPart>
        <SettingsPart id="settings-workflows">
        <section className="flex flex-col gap-2" aria-label="Workflows">
          <SectionLabel>Workflows</SectionLabel>
          <label className="flex min-h-11 items-start gap-2">
            <input type="checkbox" checked={autoTriggers} onChange={(e) => mine('workflows.autoTriggers', setAutoTriggers)(e.target.checked)} className="mt-1 size-5 accent-[var(--accent)]" />
            <span>
              Let workflows start on events
              <span className="block text-[12px] text-ink-muted">
                Workflows in .ade/workflows/ with the trigger ready-session or failed-check start by themselves when a session finishes a turn or a run fails. Templates never do. Nothing lands without your approval at a gate.
              </span>
            </span>
          </label>
        </section>
        </SettingsPart>
        <SettingsPart id="settings-containment">
        <section className="flex flex-col gap-2" aria-label="Containment">
          <SectionLabel>Containment</SectionLabel>
          <div className="flex items-center gap-2">
            <span className="font-semibold">Host sandbox</span>
            <Badge tone={containment?.available ? 'ok' : 'attention'}>{containment?.available ? 'Available' : 'Not available'}</Badge>
          </div>
          <p className="m-0 text-[12px] text-ink-muted">{sandboxSummary(containment)}</p>
          {containment?.kind === 'bubblewrap' ? (
            <label className="flex min-h-11 items-start gap-2">
              <input type="checkbox" checked={sandboxByDefault} onChange={(e) => mine('sandbox.byDefault', setSandboxByDefault)(e.target.checked)} className="mt-1 size-5 accent-[var(--accent)]" />
              <span>
                Run new sessions in the sandbox
                <span className="block text-[12px] text-ink-muted">You can still turn it off for one session when you start it.</span>
              </span>
            </label>
          ) : null}
          {containment?.kind === 'wsl' ? (
            <p className="m-0 text-[12px] text-ink-muted">Choose "Run inside WSL" when you start a session. The agent's CLI and Node.js must be installed inside the distribution.</p>
          ) : null}
          <label className="flex min-h-11 items-start gap-2">
            <input type="checkbox" checked={runInPlace} onChange={(e) => mine('sessions.runInPlace', setRunInPlace)(e.target.checked)} className="mt-1 size-5 accent-[var(--accent)]" />
            <span>
              Let one session at a time work in my checkout
              <span className="block text-[12px] text-ink-muted">
                The agent then edits your real files instead of a worktree. ADE takes a snapshot first; Discard puts every file back. Off by default.
              </span>
            </span>
          </label>
          {platform() === 'win32' ? (
            <label className="flex min-h-11 items-start gap-2">
              <input type="checkbox" checked={claudeNoConsoles} onChange={(e) => mine('agents.claudeNoConsoleWindows', setClaudeNoConsoles)(e.target.checked)} className="mt-1 size-5 accent-[var(--accent)]" />
              <span>
                Stop Claude Code opening console windows
                <span className="block text-[12px] text-ink-muted">
                  Claude Code on Windows opens a console window for each background task. This turns off its background tasks: Claude then runs those commands in the foreground. Applies to sessions started after you save. Off by default.
                </span>
              </span>
            </label>
          ) : null}
        </section>
        </SettingsPart>
        <SettingsPart id="settings-lessons">
          <LessonsSettings key={`lessons-${imported}`} workspaceId={workspaceId} />
        </SettingsPart>
        {workspaceId ? (
          <SettingsPart id="settings-rules">
            <WorkspaceRules key={`rules-${imported}`} workspaceId={workspaceId} onPending={onRulesPending} />
          </SettingsPart>
        ) : null}
        {workspaceId ? (
          <SettingsPart id="settings-sensitive">
            <SensitiveSettingsSection workspaceId={workspaceId} />
          </SettingsPart>
        ) : null}
        {workspaceId ? (
          <SettingsPart id="settings-sync">
            <WorkItemSyncSettings workspaceId={workspaceId} />
          </SettingsPart>
        ) : null}
        {workspaceId ? (
          <SettingsPart id="settings-instructions">
            <InstructionFiles workspaceId={workspaceId} />
          </SettingsPart>
        ) : null}
        {workspaceId ? (
          <SettingsPart id="settings-audit">
            <section aria-label="Audit log" className="flex flex-col gap-2">
              <SectionLabel>Audit log</SectionLabel>
              <ExportAuditButton workspaceId={workspaceId} />
            </section>
          </SettingsPart>
        ) : null}
        {workspaceId ? (
          <SettingsPart id="settings-sharing">
            <SharingSettings workspaceId={workspaceId} onImported={() => setImported((n) => n + 1)} />
          </SettingsPart>
        ) : null}
        <SettingsPart id="settings-mcp">
          <PersonalMcpSettings
            onOpen={() => {
              if (rulesDirty) return setConfirmClose(true);
              close();
              set({ mcpOpen: true });
            }}
          />
        </SettingsPart>
      </SettingsLayout>
    </Modal>
  );
}

/** PK-02: one screen with Git, shells, agents and their sign-in state, connectors and sandbox state. */
export function FirstRunDialog() {
  const open = useStore((s) => s.firstRunOpen);
  const set = useStore((s) => s.set);
  const agents = useStore((s) => s.agents);
  const refreshAgents = useStore((s) => s.refreshAgents);
  const workspaces = useStore((s) => s.workspaces);
  const shells = useTerminals((t) => t.shells);
  const [info, setInfo] = useState<{ platform: string } | null>(null);
  const [creds, setCreds] = useState<{ available: boolean; backend: string } | null>(null);
  const [containment, setContainment] = useState<ContainmentStatus | null>(null);
  // Each check says "Checking" until its answer is in, never "Needs attention" before it knows.
  const [checked, setChecked] = useState({ containment: false, shells: false });
  useEffect(() => {
    if (!open) return;
    void attempt(() => host.call('containment.status', {})).then((s) => {
      setContainment(s ?? null);
      setChecked((c) => ({ ...c, containment: true }));
    });
    void main('main.info', {}).then(setInfo);
    void main('main.credentials.status', {}).then(setCreds);
    void pty
      .call('pty.shells', {})
      .then((s) => useTerminals.setState({ shells: s }))
      .finally(() => setChecked((c) => ({ ...c, shells: true })));
  }, [open]);
  const finish = () => {
    void host.call('settings.set', { key: 'firstRunDone', value: true });
    set({ firstRunOpen: false });
  };
  /** `ok` is null while the check runs: a neutral "Checking" with a spinner, not a warning. */
  const row = (label: string, ok: boolean | null, detail: string) => (
    <div className="flex items-center gap-3 rounded-[var(--radius)] border border-line px-3 py-2">
      <span className="w-40 font-semibold">{label}</span>
      <span className="flex-1 text-ink-muted">{detail}</span>
      {ok === null ? (
        <Badge>
          <Spinner className="size-3.5" />
          Checking
        </Badge>
      ) : (
        <Badge tone={ok ? 'ok' : 'attention'}>{ok ? 'Ready' : 'Needs attention'}</Badge>
      )}
    </div>
  );
  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && finish()}
      title="Welcome to ADE"
      icon={<Logo size={44} />}
      description="ADE supervises the coding agents you already use. Nothing leaves this machine except what agents and connectors send themselves."
      wide
      footer={
        <>
          <Button icon={<RefreshCw className="size-4" aria-hidden="true" />} onClick={() => void refreshAgents(true)}>Check again</Button>
          {workspaces.length === 0 ? (
            <>
              <Button icon={<FolderPlus className="size-4" aria-hidden="true" />} onClick={() => { finish(); useFolders.getState().setNewOpen(true); }}>
                New folder
              </Button>
              <Button icon={<FolderOpen className="size-4" aria-hidden="true" />} variant="primary" onClick={() => void pickAndOpenWorkspace().then(finish)}>
                Open a folder
              </Button>
            </>
          ) : null}
          <Button icon={<Check className="size-4" aria-hidden="true" />} variant={workspaces.length ? 'primary' : 'secondary'} onClick={finish}>
            Done
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2">
        <SectionLabel>This machine</SectionLabel>
        {row('Shells', shells.length > 0 ? true : checked.shells ? false : null, shells.map((s) => s.label).join(', ') || (checked.shells ? 'No supported shell found' : 'Checking…'))}
        {row('Host sandbox', checked.containment ? !!containment?.available : null, sandboxSummary(containment))}
        {row('Credential store', creds ? creds.available : null, creds ? `${creds.backend}${creds.available ? '' : ' · install a keyring to connect Shortcut or GitHub'}` : 'Checking…')}
        <SectionLabel className="mt-3">Agents</SectionLabel>
        {inAgentOrder(agents)
          .filter((a) => a.id !== 'fake')
          .map((a) => (
            <div key={a.id} className="flex flex-wrap items-center gap-3 rounded-[var(--radius)] border border-line px-3 py-2">
              <span className="w-40 font-semibold">{a.label}</span>
              <span className="flex-1 text-ink-muted">{a.health === 'not-installed' ? a.reason : `${a.version ?? 'version unknown'}${a.path ? ` · ${a.path}` : ' · runs through the bundled adapter'}`}</span>
              {containment?.available && containment.agents.includes(a.id) ? (
                <Tooltip label={SANDBOX_SCOPE}><Badge tone="ok">
                  {containment.kind === 'wsl' ? 'Can run sandboxed in WSL' : 'Runs sandboxed'}
                </Badge></Tooltip>
              ) : (
                <Tooltip label="Shown honestly: nothing is labelled sandboxed unless the operating system enforces it"><Badge tone="danger">
                  Not sandboxed{info?.platform === 'win32' ? ' on Windows' : ''}
                </Badge></Tooltip>
              )}
              <Badge tone={a.health === 'ready' ? 'ok' : 'attention'}>{a.health === 'ready' ? 'Ready' : a.health === 'needs-sign-in' ? 'Needs sign-in' : 'Not installed'}</Badge>
              {a.health === 'not-installed' ? (
                <Button icon={<Download className="size-4" aria-hidden="true" />} size="dense" onClick={() => void main('main.openExternal', { url: a.id === 'opencode' ? 'https://opencode.ai/docs/' : a.id === 'gemini' ? 'https://geminicli.com/docs/get-started/installation/' : a.id === 'codex' ? 'https://developers.openai.com/codex/cli' : 'https://code.claude.com/docs/en/setup' })}>
                  Get {a.label}
                </Button>
              ) : null}
            </div>
          ))}
        <p className="m-0 mt-2 text-[12px] text-ink-muted">Sign-in always happens in each agent's own flow: start its terminal UI from a session and sign in there. ADE never reads or stores agent credentials.</p>
      </div>
    </Modal>
  );
}

/** WA-05: raw ACP messages for a session, with search. Credentials are redacted in the host. */
export function ProtocolDialog() {
  const sessionId = useStore((s) => s.protocolSessionId);
  const set = useStore((s) => s.set);
  const [messages, setMessages] = useState<ProtocolMessage[]>([]);
  const [q, setQ] = useState('');
  useEffect(() => {
    if (!sessionId) return;
    void attempt(() => host.call('sessions.protocol', { sessionId })).then((m) => setMessages(m ?? []));
  }, [sessionId]);
  const shown = messages.filter((m) => !q || m.body.toLowerCase().includes(q.toLowerCase())).slice(-500);
  return (
    <Modal open={!!sessionId} onOpenChange={(o) => !o && set({ protocolSessionId: null })} title="Protocol messages" description="Messages exchanged with the agent while it ran in this app session." wide>
      <div className="flex flex-col gap-2">
        <label htmlFor="proto-search" className="sr-only">
          Search messages
        </label>
        <input id="proto-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" className={inputClass} />
        {shown.length === 0 ? (
          <p className="m-0 text-ink-muted">{messages.length ? 'No messages match the search.' : 'No messages. The log covers the agent process started in this run of ADE.'}</p>
        ) : null}
        <div className="flex max-h-[60vh] flex-col gap-1 overflow-auto font-mono text-[12px]">
          {shown.map((m, i) => (
            <div key={i} className="rounded-[var(--radius-small)] border border-line p-1.5">
              <span className={m.direction === 'out' ? 'text-accent-soft' : 'text-attention'}>{m.direction === 'out' ? 'ADE → agent' : 'agent → ADE'}</span> <span className="text-ink-muted">{m.ts.slice(11, 23)}</span>
              <div className="break-all whitespace-pre-wrap">{m.body.length > 4000 ? `${m.body.slice(0, 4000)}…` : m.body}</div>
            </div>
          ))}
        </div>
      </div>
    </Modal>
  );
}

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div aria-live="polite" className="pointer-events-none fixed right-4 bottom-4 z-50 flex flex-col gap-2">
      {/* Toasts rise in, leave with a short fade, and the stack closes the gap smoothly. */}
      <AnimatePresence initial={false}>
        {toasts.map((t) => (
          <motion.div
            key={t.id}
            layout="position"
            variants={listItem}
            initial="initial"
            animate="animate"
            exit="exit"
            transition={{ layout: layoutTransition }}
            role={t.tone === 'danger' ? 'alert' : 'status'}
            className={cx('pointer-events-auto flex max-w-md items-center gap-2.5 rounded-[var(--radius)] border p-3 shadow-[var(--shadow-pop)] backdrop-blur-xl', t.tone === 'danger' ? 'border-danger-line bg-danger-tint text-danger' : 'border-line bg-[var(--surface-glass)] text-ink')}
          >
            {t.tone === 'danger' ? <CircleAlert className="size-4 shrink-0" aria-hidden="true" /> : <Info className="size-4 shrink-0 text-accent-soft" aria-hidden="true" />}
            <span className="min-w-0 flex-1 break-words">{t.text}</span>
            {t.action ? (
              <Button
                size="dense"
                className="shrink-0"
                onClick={() => {
                  useStore.getState().dismissToast(t.id);
                  t.action!.run();
                }}
              >
                {t.action.label}
              </Button>
            ) : null}
            {/* HI-20: what failed can be copied as it is. */}
            {t.tone === 'danger' ? (
              <Tooltip label="Copy this message">
                <Button size="icon" variant="ghost" className="-my-1.5 shrink-0" aria-label="Copy this message" onClick={() => void copyText(t.text)}>
                  <Copy className="size-4" aria-hidden="true" />
                </Button>
              </Tooltip>
            ) : null}
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

/** PL-05: a broken database is set aside, never deleted, and ADE starts with an empty one. */
function startFresh() {
  useStore.getState().ask({
    title: 'Start with an empty database?',
    body: "ADE's database is damaged and cannot be opened. Starting fresh keeps the damaged file in ADE's data folder under another name, so it can still be repaired. Your repositories, worktrees and branches are not touched, but the list of workspaces, the session history and your settings start empty.",
    confirmLabel: 'Start fresh',
    cancelLabel: 'Not now',
    danger: true,
    onConfirm: async () => {
      const done = await attempt(() => main('main.startFresh', {}));
      if (done) useStore.getState().toast(`Started fresh. The old database is kept as ${done.file}.`);
    },
  });
}

export function ReconnectBanner() {
  const connection = useStore((s) => s.connection);
  const down = [!connection.host && 'host', !connection.pty && 'terminal'].filter(Boolean);
  if (!down.length) return null;
  if (!connection.host && connection.hostProblem) {
    return (
      <div role="alert" className="ade-fade-in flex items-center gap-2 border-b border-attention-line bg-attention-tint px-4 py-1.5 text-attention">
        <Spinner />
        <span className="min-w-0 flex-1 break-words">
          The host process cannot start. {/[.!?]$/.test(connection.hostProblem) ? connection.hostProblem : `${connection.hostProblem}.`} ADE keeps trying.
        </span>
        {connection.hostDamaged ? (
          <Button size="dense" variant="attention" onClick={startFresh} icon={<DatabaseBackup className="size-4" aria-hidden="true" />}>
            Start fresh…
          </Button>
        ) : null}
      </div>
    );
  }
  return (
    <div role="status" className="ade-fade-in flex items-center gap-2 border-b border-attention-line bg-attention-tint px-4 py-1.5 text-attention">
      <Spinner />
      Reconnecting to the {down.join(' and ')} process… Running sessions that were mid-turn will show as Interrupted.
    </div>
  );
}
