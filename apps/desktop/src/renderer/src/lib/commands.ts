import type { Workspace } from '@ade/contracts';
import { useRemote } from './remote.ts';
import { checkForUpdates } from './updates.ts';
import { identitiesOf } from './session-identity.ts';
import { useRename } from './rename-session.ts';
import { isLive, isTerminal, openItems } from '@ade/session-core';
import { redirectLoop } from './loops.ts';
import { canFreshStart, openFreshStart } from './context.ts';
import { askForProof, receiptsOf } from './receipts.ts';
import { host, main } from './bridge.ts';
import { PAGES } from './pages.ts';
import { shortcut as keysOf } from './shortcuts.ts';
import { AS_NEEDED, namePage, setPageScroll, useOwnPages } from './own-pages.ts';
import { setHomePage } from './home-page.ts';
import { addAnotherPanel, defaultLayout, PANELS, PINNABLE, showPanel, workspaceLayout } from './layout.ts';
import { reviewActions } from './review.ts';
import { attempt, useStore } from './store.ts';
import { fixNewProblems, latestProblems, problemKey, useProblems } from './problems.ts';
import { useTerminals } from './terminals.ts';
import { openUsage } from './usage.ts';
import { openAppErrors } from './app-errors.ts';
import { useCatchUp } from './catch-up.ts';
import { peek, usePeek } from './peek.ts';
import { closePeek, contextNow, openPeek } from '../components/peek/controller.ts';
import { runTerminalShortcut, TERMINAL_SHORTCUTS, type TerminalShortcut } from './terminal-shortcuts.ts';

/** One action the user can take (Command pattern). Every action is reachable from the palette (UI rule). */
export interface Command {
  id: string;
  title: string;
  group: 'Workspace' | 'Session' | 'Navigate' | 'Terminal' | 'App';
  shortcut?: string;
  /** PL-11: a command about one session shows its mark. */
  sessionId?: string;
  run: () => void | Promise<void>;
}


export async function pickAndOpenWorkspace() {
  const res = await attempt(() => main('main.pickDirectory', { title: 'Open a Git repository' }));
  if (res?.path) await useStore.getState().openWorkspace(res.path);
}

/** HI-19: points a workspace whose folder was moved at its new place. */
export async function locateWorkspace(ws: Workspace) {
  const res = await attempt(() => main('main.pickDirectory', { title: `Where is ${ws.name} now?` }));
  if (!res?.path) return;
  const found = await attempt(() => host.call('workspace.relocate', { workspaceId: ws.id, path: res.path! }));
  if (!found) return;
  await useStore.getState().reloadWorkspaces();
  useStore.getState().toast(`${found.name} is at ${found.rootPath} now.`);
}

/** HI-19: takes a workspace off the list, after saying what stays. */
export function removeWorkspace(ws: Workspace) {
  useStore.getState().ask({
    title: `Remove ${ws.name} from the list?`,
    body: 'Nothing on disk is deleted: the folder, its worktrees and branches stay, and so does the session history. Open the folder again to get it back.',
    confirmLabel: 'Remove from list',
    cancelLabel: 'Keep it',
    onConfirm: async () => {
      if (await attempt(() => host.call('workspace.remove', { workspaceId: ws.id }))) await useStore.getState().reloadWorkspaces();
    },
  });
}

export function buildCommands(): Command[] {
  const s = useStore.getState();
  const session = s.selectedSessionId ? s.sessions[s.selectedSessionId] : null;
  const peekState = usePeek.getState();
  const cmds: Command[] = [
    { id: 'app.updates', title: 'Check for updates', group: 'App', run: () => { s.set({ settingsOpen: true }); void checkForUpdates(); } },
    { id: 'workspace.open', title: 'Open repository', group: 'Workspace', shortcut: keysOf('workspace.open').label, run: pickAndOpenWorkspace },
    ...s.workspaces.filter((w) => w.id === s.workspaceId).map((w) => ({ id: 'workspace.remove', title: `Remove ${w.name} from the list`, group: 'Workspace' as const, run: () => removeWorkspace(w) })),
    // HI-17: the same as the workspace menu's "Add remote workspace".
    { id: 'workspace.remote', title: 'Add remote workspace (SSH)', group: 'Workspace', run: () => useRemote.getState().setDialogOpen(true) },
    ...s.workspaces.filter((w) => w.id !== s.workspaceId).map((w) => ({
      id: `workspace.switch.${w.id}`,
      title: `Switch to ${w.name}`,
      group: 'Workspace' as const,
      run: () => s.selectWorkspace(w.id),
    })),
    { id: 'session.new', title: 'New session', group: 'Session', shortcut: keysOf('session.new').label, run: () => s.set({ newSession: {} }) },
    // PL-11: open any session that has not ended by its name; the palette shows its mark.
    ...Object.values(s.sessions)
      .filter((x) => !isTerminal(x.state) && x.id !== session?.id)
      .map((x) => ({
        id: `session.open.${x.id}`,
        title: `Open session ${identitiesOf(s.sessions).get(x.id)?.name ?? x.title}`,
        group: 'Session' as const,
        sessionId: x.id,
        run: () => {
          s.selectSession(x.id);
          s.setTab('sessions');
        },
      })),
    { id: 'inbox.open', title: 'Open the Needs-you inbox', group: 'Navigate', shortcut: keysOf('inbox.open').label, run: () => s.set({ inboxOpen: true }) },
    // PL-07: what moved in each session since you last looked.
    {
      id: 'catch-up.open',
      title: 'Catch up on sessions',
      group: 'Navigate',
      shortcut: keysOf('catch-up.open').label,
      // The palette closes first, so the dialog opens once it has gone.
      run: () => {
        void useCatchUp.getState().refresh();
        setTimeout(() => useCatchUp.getState().set({ open: true }), 50);
      },
    },
    // PL-09: glance at a session and answer it without leaving the page. The palette closes first.
    { id: 'peek.toggle', title: 'Peek at a session', group: 'Navigate', shortcut: keysOf('peek.toggle').label, run: () => void setTimeout(() => openPeek(contextNow(), null), 50) },
    ...(peekState.open && peekState.sessionId
      ? [
          peekState.pinned
            ? { id: 'peek.unpin', title: 'Unpin the peek', group: 'Navigate' as const, run: () => peek({ type: 'unpin' }) }
            : { id: 'peek.pin', title: 'Pin the peek', group: 'Navigate' as const, run: () => peek({ type: 'pin' }) },
        ]
      : []),
    ...(peekState.open ? [{ id: 'peek.close', title: 'Close the peek', group: 'Navigate' as const, run: closePeek }] : []),
    ...PAGES.map((t) => ({ id: `nav.${t.tab}`, title: `Go to ${t.title}`, group: 'Navigate' as const, shortcut: keysOf(`nav.${t.tab}`).label, run: () => s.setTab(t.tab) })),
    // PL-19: the user's own pages.
    ...useOwnPages.getState().pages.map((p) => ({ id: `page.${p.id}`, title: `Go to ${p.name} (your page)`, group: 'Navigate' as const, run: () => s.openPage(p.id) })),
    { id: 'page.new', title: 'New page of your own', group: 'Navigate', run: () => void setTimeout(() => namePage(null), 50) },
    // PL-24: only a page of the user's can scroll.
    ...useOwnPages
      .getState()
      .pages.filter((p) => p.id === s.page)
      .map((p) => ({ id: 'page.scroll', title: p.scroll ? 'Fit this page to the window' : 'Let this page scroll', group: 'Navigate' as const, run: () => void setPageScroll(p.id, p.scroll ? undefined : AS_NEEDED) })),
    // PL-20: the page open now becomes the one ADE starts on.
    { id: 'page.home', title: 'Make this page the home page', group: 'Navigate', run: () => void setHomePage(s.page ?? s.tab) },
    ...PANELS.map((p) => ({
      id: `panel.${p.id}`,
      title: `Show the ${p.title.toLowerCase()} panel`,
      group: 'Navigate' as const,
      run: () => {
        if (!s.page) s.setTab('sessions');
        if (workspaceLayout.api) showPanel(workspaceLayout.api, p.id);
      },
    })),
    // PL-14: another panel of a type, pinned to the selected session where that makes sense.
    ...PANELS.map((p) => ({
      id: `panel.add.${p.id}`,
      title: PINNABLE.includes(p.id) ? `Add another ${p.title.toLowerCase()} panel for the selected session` : `Add another ${p.title.toLowerCase()} panel${p.id === 'session' ? ', with its own session' : ''}`,
      group: 'Navigate' as const,
      run: () => {
        if (!s.page) s.setTab('sessions');
        if (workspaceLayout.api) addAnotherPanel(workspaceLayout.api, p.id, PINNABLE.includes(p.id) ? s.selectedSessionId : null);
      },
    })),
    {
      id: 'panel.reset',
      title: 'Reset the panel layout',
      group: 'Navigate',
      run: () => {
        if (!s.page) s.setTab('sessions');
        if (workspaceLayout.api) defaultLayout(workspaceLayout.api);
      },
    },
    { id: 'app.help', title: 'Open the help centre', group: 'App', shortcut: keysOf('app.help').label, run: () => s.set({ helpOpen: true }) },
    { id: 'app.settings', title: 'Settings', group: 'App', shortcut: keysOf('app.settings').label, run: () => s.set({ settingsOpen: true }) },
    // AP-09: only while the open workspace has rule suggestions.
    ...(s.workspaceId && s.ruleAdvice[s.workspaceId]?.suggestions.length
      ? [{ id: 'workspace.rules.suggestions', title: 'Review rule suggestions', group: 'Workspace' as const, run: () => s.set({ settingsOpen: true, settingsSection: 'suggested-rules' as const }) }]
      : []),
    { id: 'app.mcp', title: 'MCP servers', group: 'App', run: () => s.set({ mcpOpen: true }) },
    { id: 'sessions.search', title: 'Search sessions', group: 'Session', run: () => s.set({ sessionSearchOpen: true }) },
    { id: 'app.setup', title: 'First-run setup', group: 'App', run: () => s.set({ firstRunOpen: true }) },
    { id: 'app.agents', title: 'Check agents again', group: 'App', run: () => s.refreshAgents(true) },
    { id: 'app.errors', title: 'Show errors in ADE', group: 'App', run: openAppErrors }, // HI-20
    { id: 'app.usage', title: 'Show usage by CLI', group: 'App', run: openUsage },
    { id: 'app.restart-host', title: 'Restart the host process', group: 'App', run: () => void main('main.restartProcess', { which: 'host' }) },
    { id: 'app.restart-pty', title: 'Restart the terminal process', group: 'App', run: () => void main('main.restartProcess', { which: 'pty' }) },
  ];
  // SM-19 to SM-21: act on the active terminal; they say so when there is nothing to act on.
  for (const [action, spec] of Object.entries(TERMINAL_SHORTCUTS) as [TerminalShortcut, (typeof TERMINAL_SHORTCUTS)[TerminalShortcut]][]) {
    cmds.push({
      id: `terminal.${action}`,
      title: spec.title,
      group: 'Terminal',
      shortcut: keysOf(`terminal.${action}`).label,
      // The palette closes first, so the button is clicked once it has gone.
      run: () =>
        void setTimeout(() => {
          if (!runTerminalShortcut(action)) s.toast(action === 'watch' ? 'Open a smart terminal to watch a command.' : 'Run a command in a smart terminal first.', 'danger');
        }, 50),
    });
  }
  // SM-18: on the active terminal's latest block that has problems; absent when there is none.
  const terms = useTerminals.getState();
  const problems = terms.active ? latestProblems(useProblems.getState().byBlock, terms.active, terms.blocks[terms.active] ?? []) : null;
  if (problems && problems.previousAt !== null && problems.counts.new > 0) {
    if (problems.sessionId) cmds.push({ id: 'terminal.problems.fix', title: 'Fix new problems with agent', group: 'Terminal', run: () => fixNewProblems(problems) });
    const key = problemKey(problems.terminalId, problems.blockId);
    cmds.push({
      id: 'terminal.problems.newOnly',
      title: problems.newOnly ? 'Show all problems' : 'Show new problems only',
      group: 'Terminal',
      run: () => {
        useProblems.getState().toggleNewOnly(key);
        s.setTab('terminals');
      },
    });
  }
  if (session) {
    if (isLive(session.state)) {
      cmds.push({ id: 'session.cancel', title: 'Cancel the running turn', group: 'Session', shortcut: keysOf('session.cancel').label, run: () => void attempt(() => host.call('sessions.cancel', { sessionId: session.id })) });
    }
    const loop = s.activity[session.id]?.loop;
    if (loop) {
      cmds.push(
        { id: 'session.loop.redirect', title: 'Redirect the looping agent', group: 'Session', run: () => redirectLoop(session.id, loop) },
        { id: 'session.loop.dismiss', title: 'Dismiss the loop warning', group: 'Session', run: () => void attempt(() => host.call('sessions.dismissLoop', { sessionId: session.id })) },
      );
    }
    // RV-16: only while the session's receipts have something to check.
    const receiptOpen = openItems(receiptsOf(s.views[session.id]?.items ?? []));
    const latest = receiptOpen.at(-1);
    if (latest) {
      cmds.push(
        { id: 'session.receipt.proof', title: 'Ask the agent for proof', group: 'Session', run: () => askForProof(session.id, receiptOpen) },
        {
          id: 'session.receipt.checked',
          title: 'Mark the latest receipt as checked',
          group: 'Session',
          run: () => void attempt(() => host.call('sessions.acknowledgeReceipt', { sessionId: session.id, turnId: latest.turnId })),
        },
      );
    }
    // WA-13: a new conversation in the same worktree, given a brief the user checks first.
    if (canFreshStart(session)) cmds.push({ id: 'session.freshStart', title: 'Fresh start: new conversation with a brief', group: 'Session', run: () => openFreshStart(session.id) });
    cmds.push(
      {
        id: 'session.rename',
        title: 'Rename session',
        group: 'Session',
        run: () => {
          s.setTab('sessions');
          useRename.getState().start(session.id, 'header');
        },
      },
      { id: 'session.review', title: 'Review changes', group: 'Session', run: () => s.setTab('review') },
      { id: 'session.protocol', title: 'Show protocol messages', group: 'Session', run: () => s.set({ protocolSessionId: session.id }) },
    );
    // RV-15: only while the Review screen shows a live session (it registers these actions).
    const { mark, next } = reviewActions;
    if (s.tab === 'review' && mark && next) {
      cmds.push(
        { id: 'review.mark', title: 'Mark file as reviewed', group: 'Session', run: mark },
        { id: 'review.next', title: 'Go to the next unreviewed file', group: 'Session', run: next },
      );
    }
    // HI-17: not for remote worktrees; a local editor cannot open a folder on another computer.
    if (session.worktreePath && !s.workspaces.find((w) => w.id === session.workspaceId)?.remote) {
      const path = session.worktreePath;
      cmds.push({ id: 'session.editor', title: 'Open worktree in my editor', group: 'Session', run: () => void attempt(() => main('main.openInEditor', { path })) });
    }
  }
  return cmds;
}
