import { startLeaveGuard } from './lib/leave-guard.ts';
import { UsagePanel } from './components/UsagePanel.tsx';
import { Activity, GitFork, GitMerge, ListTodo, Play, SquareTerminal } from 'lucide-react';
import { PageFrame } from './components/PageFrame.tsx';
import { GitScreen } from './components/GitScreen.tsx';
import { IntegrateScreen } from './components/IntegrateScreen.tsx';
import { ScorecardScreen } from './components/ScorecardScreen.tsx';
import { PlanScreen } from './components/PlanScreen.tsx';
import { PullRequestsScreen } from './components/PullRequestsScreen.tsx';
import { WorktreesScreen } from './components/WorktreesScreen.tsx';
import { LandingsScreen } from './components/LandingsScreen.tsx';
import { BenchScreen } from './components/BenchScreen.tsx';
import { LoopsScreen } from './components/LoopsScreen.tsx';
import { TerritoryScreen } from './components/TerritoryScreen.tsx';
import { SentinelScreen } from './components/SentinelScreen.tsx';
import { ClisScreen } from './components/ClisScreen.tsx'; // ST-09
import { openSession } from './lib/open-session.ts';
import { followSentinel } from './lib/sentinel.ts';
import { McpDialog } from './components/McpDialog.tsx';
import { motion } from 'motion/react';
import { pageIn } from './lib/motion.ts';
import { useEffect, type ReactNode } from 'react';
import { OwnPagesView } from './components/own-pages/OwnPagesView.tsx';
import { PageNameDialog } from './components/own-pages/PageNameDialog.tsx';
import { ConfirmDialog } from './components/Modal.tsx';
import { SubagentDialog } from './components/session/SubagentPanel.tsx';
import {
  CommandPalette,
  FirstRunDialog,
  InboxDialog,
  ProtocolDialog,
  ReconnectBanner,
  SettingsDialog,
  Toasts,
} from './components/Dialogs.tsx';
import { NewSessionDialog } from './components/NewSessionDialog.tsx';
import { BulkStartDialog } from './components/BulkStart.tsx';
import { ContinueCliDialog } from './components/ContinueCliDialog.tsx';
import { CompareDialog, HandOffDialog } from './components/ParallelDialogs.tsx';
import { FreshStartDialog } from './components/session/FreshStartDialog.tsx';
import { MarkQuotaDialog, SwitchAgentDialog } from './components/session/SwitchAgentDialog.tsx';
import { RuleSuggestionDialog } from './components/RuleAdvice.tsx';
import { LessonDialog } from './components/Lessons.tsx';
import { SessionSearchDialog } from './components/HistoryTools.tsx';
import { ReviewScreen } from './components/ReviewScreen.tsx';
import { ReviewPullDialog } from './components/review-pull/ReviewPullDialog.tsx';
import { RunScreen } from './components/RunScreen.tsx';
import { ObserveScreen } from './components/observe/ObserveScreen.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { HelpCenter } from './components/HelpCenter.tsx';
import { SessionsWorkspace } from './components/SessionsWorkspace.tsx';
import { TerminalsScreen } from './components/terminal/TerminalsScreen.tsx';
import { TopBar } from './components/TopBar.tsx';
import { TrialBanner } from './components/TrialBanner.tsx'; // RV-26
import { PeekRoot } from './components/peek/PeekRoot.tsx';
import { WorkflowsScreen } from './components/workflows/WorkflowsScreen.tsx';
import { SkillsScreen } from './components/SkillsScreen.tsx';
import { WorkItemsScreen } from './components/WorkItemsScreen.tsx';
import { host, isReplacedConnection, onMain, platform, pty } from './lib/bridge.ts';
import { terminalWorkspace } from './lib/telegram-alert-state.ts';
import { KeepTerminalLayout } from './components/terminal/TerminalExtras.tsx';
import { foldFrom, SESSION_FOLD_SETTING, useSessionFold } from './lib/session-fold.ts';
import { draftsFrom, PLAN_DRAFTS_SETTING, usePlanDrafts } from './lib/plan-review.ts';
import { buildCommands } from './lib/commands.ts';
import { runTerminalShortcut, terminalShortcut } from './lib/terminal-shortcuts.ts';
import { pageForKey, pageForShiftKey, PAGES } from './lib/pages.ts';
import { closeAppErrors, followAppErrors } from './lib/app-errors.ts'; // HI-20
import { AppErrorsDialog } from './components/AppErrors.tsx'; // HI-20
import { TooltipProvider } from './components/Tooltip.tsx';
import { useStore } from './lib/store.ts';
import { streamIntake } from './lib/stream.ts';
import { forgetEndedSessionTerminals, onBlockFinished, wireTerminals } from './lib/terminals.ts';
import { wireRuns } from './lib/runs.ts';
import { wireWatch } from './lib/watch.ts';
import { wireTelegramAlerts } from './lib/telegram-alerts.ts';
import { wireHandover } from './lib/handover.ts'; // SM-23
import { useComparisons, wireComparisons } from './lib/comparisons.ts';
import { FanOutDialog } from './components/terminal/Comparison.tsx';
import { recordBlock } from './lib/problems.ts';
import { useWindowTitle } from './lib/session-identity.ts';
import { wireAsides } from './lib/aside.ts'; // SR-12

// SM-11: every finished terminal command goes into the searchable history. SM-18: the same (single) listener reads
// the block for problems; a second onBlockFinished registration would replace this one.
onBlockFinished((terminal, block) => {
  const s = useStore.getState();
  // The user may be in another repository by the time the command ends.
  const workspaceId = terminalWorkspace(terminal, s.sessions, s.workspaces, platform()) ?? s.workspaceId;
  void host
    .call('history.record', {
      workspaceId,
      sessionId: terminal.sessionId,
      command: block.command.slice(0, 10_000),
      cwd: block.cwd ?? terminal.cwd,
      exitCode: block.exitCode,
      terminalId: terminal.id,
      blockId: block.id,
      durationMs: Math.max(0, (block.endedAt ?? block.startedAt) - block.startedAt),
      output: block.output,
      truncated: block.truncated,
    })
    .catch(() => undefined);
  void recordBlock(terminal, block);
});


/** WA-04: the folded or open session header and message area come back from the host's settings after a restart. */
function restoreSessionFold() {
  void host
    .call('settings.get', { key: SESSION_FOLD_SETTING })
    .then((r) => {
      if (r.value !== undefined && r.value !== null) useSessionFold.getState().restore(foldFrom(r.value));
    })
    .catch(() => {});
}

/** WA-04: every fold or unfold is saved in the host's settings, so it survives a restart and a new dev-server port. */
function keepSessionFold(): () => void {
  return useSessionFold.subscribe((state, prev) => {
    if (state.open === prev.open) return;
    void host.call('settings.set', { key: SESSION_FOLD_SETTING, value: state.open }).catch(() => {});
  });
}

/** Until the kept drafts are read, saving would overwrite them with this window's (empty) ones. */
let planDraftsRestored = false;
/** AP-13: draft plan comments come back from the host's settings after a restart. */
function restorePlanDrafts() {
  void host
    .call('settings.get', { key: PLAN_DRAFTS_SETTING })
    .then((r) => {
      planDraftsRestored = true;
      usePlanDrafts.getState().restore(draftsFrom(r.value));
    })
    .catch(() => {});
}

/** AP-13: every change to the draft plan comments is saved in the host's settings (a moment after typing stops). */
function keepPlanDrafts(): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const save = () => {
    timer = null;
    if (!planDraftsRestored) return;
    void host.call('settings.set', { key: PLAN_DRAFTS_SETTING, value: usePlanDrafts.getState().bySession }).catch(() => {});
  };
  const flush = () => timer && (clearTimeout(timer), save());
  window.addEventListener('beforeunload', flush);
  const off = usePlanDrafts.subscribe((state, prev) => {
    if (state.bySession === prev.bySession) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(save, 300);
  });
  return () => {
    flush();
    window.removeEventListener('beforeunload', flush);
    off();
  };
}

function useWiring() {
  useEffect(() => {
    const s = useStore.getState();
    const offs = [
      keepSessionFold(),
      keepPlanDrafts(),
      host.onConnection((up) => {
        useStore.setState((st) => ({ connection: { ...st.connection, host: up, ...(up ? { hostProblem: null, hostDamaged: false } : {}) } }));
        if (up) restoreSessionFold();
        if (up) restorePlanDrafts();
        if (up)
          void useStore
            .getState()
            .init()
            // A reconnect cancels the calls of the connection it replaces; the new connection runs init again, so
            // that cancellation is not news for the user (it showed as a bare "reconnected" toast at launch).
            .catch((err: Error) => {
              if (!isReplacedConnection(err)) s.toast(err.message, 'danger');
            });
      }),
      pty.onConnection((up) => {
        useStore.setState((st) => ({ connection: { ...st.connection, pty: up } }));
        if (up) {
          wireTerminals();
          wireRuns();
          wireWatch();
          wireTelegramAlerts();
          wireHandover();
          wireComparisons();
        }
      }),
      host.on('session.event', (e) => useStore.getState().onEvent(e)),
      // WA-14: live context and cost for the Now strip.
      host.on('session.usage', (u) => useStore.getState().onUsage(u)),
      host.on('agents.changed', () => void useStore.getState().refreshAgents()),
      host.on('session.connecting', ({ sessionId, since }) => useStore.setState((s) => ({ connecting: { ...s.connecting, [sessionId]: since } }))),
      host.on('session.changed', ({ session }) => {
        const before = useStore.getState().sessions[session.id]?.state;
        useStore.getState().upsertSession(session);
        // TM-06: only when it ends; a terminal opened later in a landed session's worktree stays.
        if (before && before !== 'landed' && before !== 'discarded') forgetEndedSessionTerminals(session);
      }),
      host.on('inbox.changed', (inbox) => useStore.setState({ inbox })),
      // AP-15: notifications are kept in the host; muted, a new one slides the notifications drawer in.
      followNotices(),
      // AP-17: attention windows: what is held and when it comes; a summary's desktop notification opens the drawer.
      followAttention(),
      onMain('focus.notices', () => useNotices.getState().setOpen(true)),
      // A host that cannot start says why; the banner shows it while main keeps trying.
      onMain('process.status', ({ which, status, reason, damaged }) => {
        if (which === 'host' && status === 'restarting') useStore.setState((st) => ({ connection: { ...st.connection, hostProblem: reason ?? null, hostDamaged: damaged === true } }));
      }),
      // AP-14: a review request opens on its own window; everything else on Needs you.
      onMain('focus.inbox', ({ reviewUrl }) => useStore.getState().set(reviewUrl ? { reviewPullUrl: reviewUrl, inboxOpen: false } : { inboxOpen: true })),
      onMain('focus.session', ({ sessionId }) => {
        void openSession(sessionId);
      }),
      // CO-17: the watched items, for the page, the top bar and Needs you.
      followSentinel(),
      // WA-16: the activity stream folds live events into its own store (lib/stream.ts).
      host.on('session.event', streamIntake),
      // SR-12: asides and their streamed answers go to the Aside pane's store.
      ...wireAsides(),
      // HI-17: remote hosts' connections, for the top bar marker and the banner.
      followRemote(),
      // PL-05: closing or quitting with unsaved editor text or an unsaved plan asks first.
      startLeaveGuard(),
      // HI-20: errors caught anywhere in ADE, for the top bar and the toasts.
      followAppErrors(),
    ];
    if (host.connected) void s.init();
    return () => offs.forEach((off) => off());
  }, []);
}

function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F1') {
        e.preventDefault();
        useStore.getState().set({ helpOpen: true });
        return;
      }
      if (!(e.ctrlKey || e.metaKey)) return;
      const terminalAction = terminalShortcut(e);
      if (terminalAction) {
        if (runTerminalShortcut(terminalAction)) e.preventDefault();
        return;
      }
      const s = useStore.getState();
      // HI-14: Ctrl Shift S (the Scorecard), PL-08: Ctrl Shift P (Plan), RV-19: Ctrl Shift G (Pull requests). Before the letters below, which do not look at Shift.
      const shiftPage = pageForShiftKey(e);
      if (shiftPage) {
        e.preventDefault();
        s.setTab(shiftPage.tab);
        return;
      }
      const key = e.key.toLowerCase();
      if (key === 'k') s.set({ paletteOpen: true });
      // Pressed again with the dialog open, it must not empty what was typed there.
      else if (key === 'n') s.set(s.newSession ? {} : { newSession: {} });
      else if (key === 'i') s.set({ inboxOpen: true });
      else if (key === ',') s.set({ settingsOpen: true });
      else if (key === 'o')
        void buildCommands()
          .find((c) => c.id === 'workspace.open')
          ?.run();
      else if (/^[0-9]$/.test(key) && pageForKey(key)) s.setTab(pageForKey(key)!.tab);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

import { MakeRepositoryDialog, NewFolderDialog } from './components/NewFolder.tsx';
import { useFolders } from './lib/folders.ts';
import { AddRemoteWorkspaceDialog } from './components/remote/AddRemoteWorkspace.tsx';
import { CommandSearchDialog } from './components/terminal/CommandSearch.tsx'; // SM-11
import { closeCommandSearch } from './lib/command-search.ts';
import { SignInDialog } from './components/remote/SignInDialog.tsx';
import { UpdateBar } from './components/Updates.tsx';
import { useUpdateWatch } from './lib/updates.ts';
import { openHomeAtStart } from './lib/home-page.ts'; // PL-20
import { GitTrustBar } from './components/GitTrustBar.tsx';
import { MissingFolderBar } from './components/MissingFolderBar.tsx';
import { followNotices, useNotices } from './lib/notices.ts'; // AP-15
import { followAttention } from './lib/attention.ts'; // AP-17
import { NoticeDrawer } from './components/NoticeDrawer.tsx';
import { REMOTE_GATED_TABS, RemoteBanner, RemoteUnsupported } from './components/remote/RemoteMarker.tsx';
import { cancelSignIns, followRemote, useRemote } from './lib/remote.ts';
import { peek } from './lib/peek.ts';
import { useOwnPages } from './lib/own-pages.ts';
import { useUsage } from './lib/usage.ts';

/** Closes what the store keeps open, so a dialog that failed does not fail again at once. */
const shut = (patch: Parameters<ReturnType<typeof useStore.getState>['set']>[0]) => () => useStore.getState().set(patch);

/**
 * HI-20: everything drawn over the pages. Each has a boundary of its own: one that fails leaves the rest usable. `close`
 * shuts the overlay, so its error card offers Close it (Try again would fail again at once).
 */
const OVERLAYS: [where: string, Overlay: () => ReactNode, close?: () => void][] = [
  ['New session', NewSessionDialog, shut({ newSession: null })],
  ['Start several sessions', BulkStartDialog, shut({ bulkStart: null })],
  ['Continue a CLI session', ContinueCliDialog, shut({ cliSessionsOpen: false })],
  ['Add remote workspace', AddRemoteWorkspaceDialog, () => useRemote.getState().setDialogOpen(false)],
  // ST-13: after the Add dialog too: a remote folder may need a repository.
  ['New folder', NewFolderDialog, () => useFolders.getState().setNewOpen(false)],
  ['Make a repository', MakeRepositoryDialog, () => useFolders.getState().ask(null)],
  // HI-17: after the Add dialog, so a sign-in prompt opens over it.
  ['Sign in to a remote computer', SignInDialog, cancelSignIns],
  ['Compare', CompareDialog, shut({ compareGroup: null })],
  ['Command history', CommandSearchDialog, closeCommandSearch],
  ['Search sessions', SessionSearchDialog, shut({ sessionSearchOpen: false })],
  ['Hand off', HandOffDialog, shut({ handOffSessionId: null })],
  ['Fresh start', FreshStartDialog, shut({ freshStartSessionId: null })],
  ['Switch agent', SwitchAgentDialog, shut({ quotaSwitchSessionId: null })],
  ['Usage limit', MarkQuotaDialog, shut({ quotaMarkSessionId: null })],
  ['Search and commands', CommandPalette, shut({ paletteOpen: false })],
  ['Help centre', HelpCenter, shut({ helpOpen: false })],
  ['Needs you', InboxDialog, shut({ inboxOpen: false })],
  ['Review a pull request', ReviewPullDialog, shut({ reviewPullUrl: null })],
  ['Run on several', FanOutDialog, () => useComparisons.setState({ dialog: null })],
  ['Settings', SettingsDialog, shut({ settingsOpen: false })],
  ['Rule suggestions', RuleSuggestionDialog, shut({ ruleSuggestion: null })],
  ['Lessons', LessonDialog, shut({ lessonDialog: null })],
  ['MCP servers', McpDialog, shut({ mcpOpen: false })],
  ['Welcome', FirstRunDialog, shut({ firstRunOpen: false })],
  ['Protocol log', ProtocolDialog, shut({ protocolSessionId: null })],
  ['Subagent', SubagentDialog, shut({ subagents: null })],
  ['Peek', PeekRoot, () => peek({ type: 'close' })],
  ['Notifications', NoticeDrawer, () => useNotices.getState().setOpen(false)],
  ['Name a page', PageNameDialog, () => useOwnPages.setState({ dialog: null })],
  ['Confirm', ConfirmDialog, shut({ confirm: null })],
  ['Usage', UsagePanel, () => useUsage.getState().setOpen(false)],
  ['Errors in ADE', AppErrorsDialog, closeAppErrors],
  ['Messages', Toasts],
];

export function App() {
  useWiring();
  useShortcuts();
  useWindowTitle();
  const hostUp = useStore((s) => s.connection.host);
  useUpdateWatch(hostUp);
  // PL-20: once the host answers, ADE goes to the home page the user chose.
  useEffect(() => {
    if (hostUp) void openHomeAtStart();
  }, [hostUp]);
  const openWorkspaceId = useStore((s) => s.workspaceId);
  const tab = useStore((s) => s.tab);
  const page = useStore((s) => s.page); // PL-19
  // HI-17: a page that does not work on a remote workspace yet says so instead of loading.
  const remoteHost = useStore((s) => s.workspaces.find((w) => w.id === s.workspaceId)?.remote?.host ?? null);
  const gated = remoteHost ? (REMOTE_GATED_TABS[tab] ?? null) : null;
  return (
    <TooltipProvider delayDuration={300} skipDelayDuration={200}>
    <div className="flex h-full flex-col">
      <ErrorBoundary where="The top bar" kind="part">
        <TopBar />
        {/* SM-13: terminals opened on any page are remembered, not only while the Terminals page shows. */}
        <KeepTerminalLayout />
      </ErrorBoundary>
      <ErrorBoundary where="A banner" kind="part">
        <ReconnectBanner />
        <RemoteBanner />
        <GitTrustBar />
        <MissingFolderBar />
        <UpdateBar />
        <TrialBanner />
      </ErrorBoundary>
      <div className="relative min-h-0 flex-1 mr-[var(--peek-dock,0px)]">
        {/* The sessions workspace stays mounted so its layout, terminals and scroll positions survive tab switches. */}
        <div className="ade-fade-in absolute inset-0" hidden={tab !== 'sessions' || !!page}>
          <ErrorBoundary where="Sessions">
            <SessionsWorkspace />
          </ErrorBoundary>
        </div>
        <OwnPagesView />
        {tab !== 'sessions' ? (
          <motion.div
            key={tab}
            className="absolute inset-0"
            variants={pageIn}
            initial="initial"
            animate="animate"
          >
            <ErrorBoundary where={PAGES.find((p) => p.tab === tab)?.title ?? tab}>
              {gated ? <RemoteUnsupported feature={gated} hostName={remoteHost!} /> : null}
              {!gated && tab === 'work-items' ? (
                <PageFrame tab="work-items" icon={<ListTodo className="size-5" />}>
                  <WorkItemsScreen />
                </PageFrame>
              ) : null}
              {!gated && tab === 'workflows' ? <WorkflowsScreen key={openWorkspaceId} /> : null}
              {!gated && tab === 'skills' ? <SkillsScreen /> : null}
              {!gated && tab === 'terminals' ? (
                <PageFrame tab="terminals" emblem="end" icon={<SquareTerminal className="size-5" />}>
                  <TerminalsScreen />
                </PageFrame>
              ) : null}
              {!gated && tab === 'run' ? (
                <PageFrame tab="run" icon={<Play className="size-5" />}>
                  <RunScreen />
                </PageFrame>
              ) : null}
              {!gated && tab === 'review' ? <ReviewScreen /> : null}
              {!gated && tab === 'observe' ? (
                <PageFrame tab="observe" icon={<Activity className="size-5" />}>
                  <ObserveScreen />
                </PageFrame>
              ) : null}
              {!gated && tab === 'git' ? (
                <PageFrame tab="git" icon={<GitFork className="size-5" />}>
                  <GitScreen />
                </PageFrame>
              ) : null}
              {!gated && tab === 'integrate' ? (
                <PageFrame tab="integrate" emblem="foot" icon={<GitMerge className="size-5" />}>
                  <IntegrateScreen />
                </PageFrame>
              ) : null}
              {!gated && tab === 'scorecard' ? <ScorecardScreen /> : null}
              {!gated && tab === 'plan' ? <PlanScreen /> : null}
              {!gated && tab === 'pull-requests' ? <PullRequestsScreen /> : null}
              {!gated && tab === 'worktrees' ? <WorktreesScreen /> : null}
              {!gated && tab === 'landings' ? <LandingsScreen /> : null}
              {!gated && tab === 'bench' ? <BenchScreen /> : null}
              {!gated && tab === 'loops' ? <LoopsScreen /> : null}
              {!gated && tab === 'territory' ? <TerritoryScreen /> : null}
              {tab === 'sentinel' ? <SentinelScreen /> : null}
              {tab === 'clis' ? <ClisScreen /> : null}
            </ErrorBoundary>
          </motion.div>
        ) : null}
      </div>
      {OVERLAYS.map(([where, Overlay, close]) => (
        <ErrorBoundary key={where} where={where} kind="part" {...(close ? { onRetry: close } : {})}>
          <Overlay />
        </ErrorBoundary>
      ))}
    </div>
    </TooltipProvider>
  );
}
