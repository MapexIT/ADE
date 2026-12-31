import './needs-you.css'; // AP-15
import { HomeMark } from './HomeMark.tsx'; // PL-20
import { useHomeKey } from '../lib/home-page.ts';
import { Radar, Repeat2, SquareChevronRight, Activity, Inbox, Bell, BellOff, Check, LayoutGrid, FlaskConical, LandPlot, ListX, History, ChevronDown, CircleHelp, FolderGit2, FolderOpen, FolderPlus, Gauge, HardDrive, GitFork, GitMerge, GitPullRequest, GitPullRequestArrow, ListChecks, ListTodo, MessagesSquare, Play, Search, Send, Server, Settings, Sparkles, SquareTerminal, Workflow, type LucideIcon } from 'lucide-react';
import { useNotificationsMuted } from '../lib/notifications-mute.ts';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { APP_VERSION } from '@ade/contracts';
import { Badge, Button, cx, Kbd, Logo } from '@ade/ui';
import { removeWorkspace } from '../lib/commands.ts';
import { pickAndOpenWorkspace, useFolders } from '../lib/folders.ts';
import { currentWorkspace, useStore, type Tab } from '../lib/store.ts';
import { PanelsMenu } from './PanelsMenu.tsx';
import { RemoteMarker } from './remote/RemoteMarker.tsx';
import { useShallow } from 'zustand/react/shallow';
import { seenKey, unseenCount, useInboxSeen } from '../lib/inbox-seen.ts';
import { useNotices } from '../lib/notices.ts';
import { RemoteConnectionControl } from './remote/RemoteConnection.tsx'; // HI-17
import { useRemote, workspaceLocation } from '../lib/remote.ts';
import { Tooltip } from './Tooltip.tsx';
import { PAGES } from '../lib/pages.ts';
import { shortcut } from '../lib/shortcuts.ts';
import { followTelegram, telegramSummary, useTelegram } from '../lib/telegram.ts';
import { useEffect, useRef, useState } from 'react';
import { useTopBarFit } from '../lib/topbar-fit.ts';
import { motion } from 'motion/react';
import { NavPill, OwnPageTabs } from './own-pages/OwnPageTabs.tsx'; // PL-19
import { useOwnPages } from '../lib/own-pages.ts';
import { AppErrorsButton } from './AppErrors.tsx'; // HI-20
import { AgentPulse } from './observe/Teams.tsx';
import { CliStatus } from './CliStatus.tsx';
import { StayAwakeChip } from './awake/StayAwakeChip.tsx'; // PL-16
import { AttentionChip } from './attention/AttentionChip.tsx'; // AP-17
import { useAttentionOn } from '../lib/attention.ts'; // AP-17
import { PeekButton } from './peek/PeekButton.tsx';
import { followPullRequests, usePullRequests, yoursCount } from '../lib/pull-requests.ts';
import { useWorktreeAttention } from '../lib/worktrees.ts';
import { sentinelAttention, useSentinel } from '../lib/sentinel.ts';

const PAGE_ICONS: Record<Tab, LucideIcon> = {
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
  landings: History, // RV-22
  bench: FlaskConical, // HI-16
  territory: LandPlot, // PL-15
  sentinel: Radar, // CO-17
  clis: SquareChevronRight, // ST-09
  loops: Repeat2, // PL-22
};
const TABS = PAGES.map((p) => ({ ...p, label: p.title, Icon: PAGE_ICONS[p.tab] }));
/** The core pages are always tabs with their names; the rest are in the More menu (fewer, labelled tabs). */
const CORE_TABS = TABS.filter((t) => t.core);
const MORE_TABS = TABS.filter((t) => !t.core);

export function TopBar() {
  const tab = useStore((s) => s.tab);
  const setTab = useStore((s) => s.setTab);
  const home = useHomeKey(); // PL-20
  const ownPage = useStore((s) => s.page);
  const ownPages = useOwnPages((o) => o.pages);
  const current = (t: Tab) => tab === t && !ownPage;
  const workspace = useStore(currentWorkspace);
  const workspaces = useStore((s) => s.workspaces);
  const selectWorkspace = useStore((s) => s.selectWorkspace);
  const inboxCount = useStore((s) => s.inbox.length);
  // AP-15: items not seen yet make Needs you ask for attention; opening it marks them seen. A new review on a pull
  // request already seen is new again.
  const inboxIds = useStore(useShallow((s) => s.inbox.map(seenKey)));
  const inboxOpen = useStore((s) => s.inboxOpen);
  const seen = useInboxSeen((s) => s.seen);
  const unseen = unseenCount(inboxIds, seen);
  useEffect(() => {
    if (inboxOpen) useInboxSeen.getState().mark(inboxIds);
  }, [inboxOpen, inboxIds]);
  const noticesNew = useNotices((s) => s.list.filter((n) => !n.seen).length);
  const noticesOpen = useNotices((s) => s.open);
  const attentionOn = useAttentionOn(); // AP-17
  // AP-12: the bell is crossed out while desktop notifications are muted.
  const muted = useNotificationsMuted();
  const set = useStore((s) => s.set);
  const telegram = useTelegram((t) => t.status);
  useEffect(() => followTelegram(), []);
  const telegramOn = !!telegram?.enabled && telegram.tokenStored && telegram.passwordSet;
  const telegramText = telegramSummary(telegram);
  // RV-19: the count of pull requests whose next step is yours, from the last board (no GitHub call here).
  const workspaceId = workspace?.id ?? null;
  const prCount = usePullRequests((p) => (workspaceId ? yoursCount(p.boards[workspaceId]) : 0));
  useEffect(() => followPullRequests(), []);
  useEffect(() => {
    if (workspaceId) void usePullRequests.getState().load(workspaceId, false).catch(() => undefined);
  }, [workspaceId]);
  // CN-11: the Worktrees tab's dot (low space, a wrong server, a process left in an ended session's worktree).
  const worktreeAttention = useWorktreeAttention(workspaceId);
  // CO-17: watched items that wait for the user or cannot be read.
  const sentinelCount = useSentinel((s) => sentinelAttention(s.watches));
  const sentinelWords = `${sentinelCount} watched ${sentinelCount === 1 ? 'item needs' : 'items need'} you`;
  // Every page tab and control stays visible: the bar drops words, then space, until it fits (lib/topbar-fit.ts).
  const headerRef = useRef<HTMLElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const rightRef = useRef<HTMLDivElement>(null);
  useTopBarFit(headerRef, navRef, rightRef, [tab, ownPage, ownPages, prCount, inboxCount, telegram?.tokenStored, workspace?.name, worktreeAttention.length, sentinelCount, home]);
  const tabLabel = (t: (typeof TABS)[number]) =>
    t.tab === 'pull-requests' && prCount ? `${t.label} (${prCount} waiting on you)` : t.tab === 'worktrees' && worktreeAttention.length ? `${t.label}, needs attention: ${worktreeAttention.join(' ')}` : t.tab === 'sentinel' && sentinelCount ? `${t.label}, ${sentinelWords}` : t.label;
  // The open page is a tab too when it lives in the More menu, so the bar always shows where you are.
  const open = MORE_TABS.find((t) => t.tab === tab);
  const [moreTip, setMoreTip] = useState(false);
  const moreTipShut = useRef(false);
  const shownTabs = open ? [...CORE_TABS, open] : CORE_TABS;
  const moreAttention = [
    prCount ? `${prCount} pull ${prCount === 1 ? 'request' : 'requests'} waiting on you` : '',
    worktreeAttention.length ? 'worktrees need attention' : '',
  ]
    .filter(Boolean)
    .join(', ');
  const tabDescription = (t: (typeof TABS)[number]) => (t.tab === 'worktrees' && worktreeAttention.length ? `${t.description}. Needs attention: ${worktreeAttention.join(' ')}` : t.description);

  return (
    <header ref={headerRef} data-fit="0" className="ade-beam relative z-[35] flex h-13 shrink-0 flex-nowrap items-center gap-3 border-b border-line bg-[var(--surface-glass)] px-4 backdrop-blur-xl">
      <span className="flex shrink-0 items-center gap-2 font-semibold tracking-[0.12em]" aria-label="ADE">
        <Logo size={24} className="drop-shadow-[0_0_10px_var(--accent-glow)]" />
        <span aria-hidden="true" data-fit-hide="1" className="hidden lg:inline">
          ADE
        </span>
      </span>
      <Menu.Root>
        <Tooltip label={workspace ? `${workspace.name} · ${workspaceLocation(workspace)}` : undefined}><Menu.Trigger asChild>
          <Button size="dense" className="max-w-56 shrink-0 font-semibold" aria-label="Switch workspace" icon={<FolderGit2 className="size-4 shrink-0 text-accent-soft" aria-hidden="true" />}>
            <span className="truncate" data-fit-hide="4">{workspace?.name ?? 'No workspace'}</span>
            {workspace?.remote ? <RemoteMarker workspace={workspace} className="shrink-0" /> : null}
            <ChevronDown className="size-3.5 text-ink-muted" aria-hidden="true" data-fit-hide="4" />
          </Button>
        </Menu.Trigger></Tooltip>
        <Menu.Portal>
          <Menu.Content sideOffset={6} className="z-50 min-w-64 rounded-[var(--radius)] ade-pop border border-line bg-[var(--surface-glass)] p-1 shadow-[var(--shadow-pop)] backdrop-blur-xl">
            {workspaces.map((w) => (
              <Menu.Item
                key={w.id}
                onSelect={() => void selectWorkspace(w.id)}
                className="flex min-h-9 cursor-pointer flex-col justify-center rounded-[var(--radius-small)] px-3 py-1 outline-none data-[highlighted]:bg-accent-tint"
              >
                <span className={cx('flex items-center gap-2', w.id === workspace?.id && 'font-semibold')}>
                  {w.name}
                  <RemoteMarker workspace={w} />
                  {w.missing ? <Badge tone="attention">Folder missing</Badge> : null}
                </span>
                <span className="font-mono text-[11px] text-ink-muted">{workspaceLocation(w)}</span>
              </Menu.Item>
            ))}
            {workspaces.length ? <Menu.Separator className="my-1 h-px bg-line" /> : null}
            <Menu.Item
              onSelect={() => void pickAndOpenWorkspace()}
              aria-keyshortcuts={shortcut('workspace.open').aria}
              className="flex min-h-9 cursor-pointer items-center justify-between gap-3 rounded-[var(--radius-small)] px-3 outline-none data-[highlighted]:bg-accent-tint"
            >
              <span className="flex items-center gap-2">
                <FolderOpen className="size-4 text-ink-muted" aria-hidden="true" />
                Open folder…
              </span>
              <Kbd>{shortcut('workspace.open').label}</Kbd>
            </Menu.Item>
            <Menu.Item
              onSelect={() => useFolders.getState().setNewOpen(true)}
              className="flex min-h-9 cursor-pointer items-center gap-2 rounded px-3 outline-none data-[highlighted]:bg-accent-tint"
            >
              <FolderPlus className="size-4 text-ink-muted" aria-hidden="true" />
              New folder…
            </Menu.Item>
            <Menu.Item
              onSelect={() => useRemote.getState().setDialogOpen(true)}
              className="flex min-h-9 cursor-pointer items-center gap-2 rounded px-3 outline-none data-[highlighted]:bg-accent-tint"
            >
              <Server className="size-4 text-ink-muted" aria-hidden="true" />
              Add remote workspace…
            </Menu.Item>
            {workspace ? (
              <Menu.Item
                onSelect={() => removeWorkspace(workspace)}
                className="flex min-h-9 cursor-pointer items-center gap-2 rounded px-3 outline-none data-[highlighted]:bg-accent-tint"
              >
                <ListX className="size-4 text-ink-muted" aria-hidden="true" />
                Remove {workspace.name} from the list…
              </Menu.Item>
            ) : null}
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
      <RemoteConnectionControl /> {/* HI-17: only while a remote workspace is the current one */}

      {/* UI-R8: the page tabs fill all the width between the workspace switcher and the right-hand group. Each tab grows
          from its own width (`grow shrink-0`, basis auto), so the nav still overflows, and the fit still steps down, exactly
          when the tabs' natural widths no longer fit. */}
      <motion.nav ref={navRef} layoutScroll aria-label="Main" data-fit-tight="" className="flex min-w-0 flex-1 gap-1 overflow-x-auto rounded-[var(--radius)] border border-line bg-surface-sunken/70 p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {shownTabs.map((t) => (
          <Tooltip key={t.tab} label={t.label} description={tabDescription(t)} shortcut={shortcut(`nav.${t.tab}`).label}>
          <button
            type="button"
            aria-keyshortcuts={shortcut(`nav.${t.tab}`).aria}
            aria-current={current(t.tab) ? 'page' : undefined}
            aria-label={tabLabel(t)}
            aria-description={t.tab === home ? 'Home page' : undefined}
            onClick={() => setTab(t.tab)}
            data-fit-tab=""
            className={cx(
              'relative flex min-h-9 grow shrink-0 items-center justify-center gap-2 rounded-[var(--radius-small)] px-2.5 2xl:px-3',
              current(t.tab) ? 'font-semibold text-ink' : 'text-ink-muted hover:bg-surface-raised hover:text-ink',
            )}
          >
            {current(t.tab) ? <NavPill /> : null}
            <t.Icon className="relative size-4" aria-hidden="true" />
            <span className="relative" data-fit-hide="2">{t.label}</span>
            {t.tab === home ? <HomeMark /> : null}
            {t.tab === 'pull-requests' && prCount ? (
              <span aria-hidden="true" className="relative min-w-4 rounded-full border border-accent bg-accent-tint px-1 text-center text-[11px] leading-4 font-semibold text-ink">
                {prCount}
              </span>
            ) : null}
            {(t.tab === 'worktrees' && worktreeAttention.length) || (t.tab === 'sentinel' && sentinelCount) ? <span aria-hidden="true" data-attention-dot="" className="absolute top-1 right-1 size-2 rounded-full bg-accent shadow-[0_0_6px_var(--accent-glow)]" /> : null}
          </button>
          </Tooltip>
        ))}
        <Menu.Root
          onOpenChange={(o) => {
            // Focus comes back to the trigger when the menu shuts; its tooltip would then cover the page below.
            if (!o) moreTipShut.current = true;
            setMoreTip(false);
          }}
        >
          <Tooltip label="More pages" description="Every other page, with its shortcut" open={moreTip} onOpenChange={(o) => setMoreTip(o && !moreTipShut.current)}>
            <Menu.Trigger asChild>
              <button
                type="button"
                onPointerLeave={() => (moreTipShut.current = false)}
                onBlur={() => (moreTipShut.current = false)}
                aria-label={moreAttention ? `More pages, ${moreAttention}` : 'More pages'}
                data-fit-tab=""
                className="relative flex min-h-9 grow shrink-0 items-center justify-center gap-1.5 rounded-[var(--radius-small)] px-2.5 text-ink-muted hover:bg-surface-raised hover:text-ink data-[state=open]:bg-surface-raised data-[state=open]:text-ink"
              >
                <LayoutGrid className="size-4" aria-hidden="true" />
                <span data-fit-hide="4">More</span>
                <ChevronDown className="size-3.5" aria-hidden="true" />
                {moreAttention ? <span aria-hidden="true" data-attention-dot="" className="absolute top-1 right-1 size-2 rounded-full bg-accent shadow-[0_0_6px_var(--accent-glow)]" /> : null}
              </button>
            </Menu.Trigger>
          </Tooltip>
          <Menu.Portal>
            <Menu.Content align="start" sideOffset={6} collisionPadding={8} className="ade-pop z-50 min-w-72 rounded-[var(--radius)] border border-line bg-[var(--surface-glass)] p-1 shadow-[var(--shadow-pop)] backdrop-blur-xl">
              {MORE_TABS.map((t) => {
                const here = current(t.tab);
                return (
                  <Menu.Item
                    key={t.tab}
                    onSelect={() => setTab(t.tab)}
                    aria-label={tabLabel(t)}
                    aria-description={t.tab === home ? 'Home page' : undefined}
                    aria-current={here ? 'page' : undefined}
                    aria-keyshortcuts={shortcut(`nav.${t.tab}`).aria}
                    className={cx(
                      'flex min-h-9 cursor-pointer items-center gap-3 rounded-[var(--radius-small)] px-3 outline-none data-[highlighted]:bg-surface-raised',
                      here ? 'bg-accent-tint font-semibold text-ink' : 'text-ink',
                    )}
                  >
                    <t.Icon className="size-4 shrink-0 text-accent-soft" aria-hidden="true" />
                    <span className="flex-1">{t.label}</span>
                    {t.tab === home ? <HomeMark /> : null}
                    {t.tab === 'pull-requests' && prCount ? (
                      <span aria-hidden="true" className="min-w-4 rounded-full border border-accent bg-accent-tint px-1 text-center text-[11px] leading-4 font-semibold tabular-nums text-ink">
                        {prCount}
                      </span>
                    ) : null}
                    {t.tab === 'worktrees' && worktreeAttention.length ? <span aria-hidden="true" className="size-2 rounded-full bg-accent" /> : null}
                    {here ? <Check className="size-4 shrink-0 text-accent-soft" aria-hidden="true" /> : null}
                    <Kbd>{shortcut(`nav.${t.tab}`).label}</Kbd>
                  </Menu.Item>
                );
              })}
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>
        <OwnPageTabs />
      </motion.nav>

      <div ref={rightRef} data-fit-tight="" data-fit-right="" className="ml-auto flex shrink-0 flex-nowrap items-center gap-2">
        <AgentPulse />
        <AppErrorsButton /> {/* HI-20: only while there is an error to look at */}
        <StayAwakeChip /> {/* PL-16 */}
        <AttentionChip /> {/* AP-17 */}
        {tab === 'sessions' ? <PanelsMenu /> : null}
        {/* UI-R5: three groups (status, what waits on you, the app), split by a hairline that goes first when space is short. */}
        <span aria-hidden="true" data-fit-hide="2" className="h-5 w-px shrink-0 bg-line" />
        <PeekButton />
        <Tooltip label="Needs you" description="Approvals, questions and anything else waiting on you" shortcut={shortcut('inbox.open').label}>
          <Button
            size="dense"
            variant={inboxCount ? 'attention' : 'secondary'}
            onClick={() => set({ inboxOpen: true })}
            data-unseen={unseen || undefined}
            className={cx(unseen > 0 && 'ade-needs-you-new')}
            aria-label={`Needs you: ${inboxCount}${unseen ? `, ${unseen} new` : ''}${muted ? ', notifications muted' : ''}`}
            aria-keyshortcuts={shortcut('inbox.open').aria}
            icon={muted ? <BellOff className="size-4" aria-hidden="true" /> : <Bell className="size-4" aria-hidden="true" />}
          >
            <span className="hidden xl:inline" data-fit-hide="1">Needs you:</span> {inboxCount}
          </Button>
        </Tooltip>
        {/* AP-15: the notifications drawer, while desktop notifications are muted (otherwise the desktop shows them). */}
        {/* AP-17: and while attention windows are on, where the held items go when they are delivered. */}
        {muted || attentionOn ? (
          <Tooltip label="Notifications" description={noticesNew ? `${noticesNew} new. Kept for 30 days or until you delete them.` : 'Kept for 30 days or until you delete them.'}>
            <Button
              size="icon"
              variant={noticesOpen ? 'secondary' : 'ghost'}
              className={cx('relative', noticesNew ? 'text-accent-soft' : 'text-ink-muted')}
              aria-label={`Notifications${noticesNew ? `: ${noticesNew} new` : ''}`}
              aria-expanded={noticesOpen}
              aria-controls="notice-drawer"
              onClick={() => useNotices.getState().setOpen(!noticesOpen)}
            >
              <Inbox className="size-4" aria-hidden="true" />
              {noticesNew ? <span className="absolute -top-1 -right-1 min-w-4 rounded-full bg-accent px-1 text-center text-[10px] leading-4 font-semibold text-accent-ink">{noticesNew > 99 ? '99+' : noticesNew}</span> : null}
            </Button>
          </Tooltip>
        ) : null}
        {telegram?.tokenStored ? (
          <Tooltip label="Telegram notifications" description={`${telegramText}. Click to change it in Settings.`}>
            <Button
              size="icon"
              variant={telegramOn ? 'secondary' : 'ghost'}
              className={cx('relative', telegramOn ? 'text-accent-soft' : 'text-ink-muted')}
              onClick={() => set({ settingsOpen: true })}
              aria-label={`Telegram notifications: ${telegramText}`}
            >
              <Send className="size-4" aria-hidden="true" />
              <span
                aria-hidden="true"
                className={cx('absolute top-1.5 right-1.5 size-2 rounded-full border', telegramOn ? (telegram?.lastError ? 'border-accent bg-transparent' : 'border-accent bg-accent') : 'border-line-strong bg-transparent')}
              />
            </Button>
          </Tooltip>
        ) : null}
        <span aria-hidden="true" data-fit-hide="2" className="h-5 w-px shrink-0 bg-line" />
        <Tooltip label="Help centre" description="Every feature, with search and shortcuts" shortcut={shortcut('app.help').label}>
          <Button size="dense" variant="ghost" onClick={() => set({ helpOpen: true })} aria-label={`Help centre, version ${APP_VERSION}`} aria-keyshortcuts={shortcut('app.help').aria} icon={<CircleHelp className="size-4" aria-hidden="true" />}>
            <span className="hidden 2xl:inline" data-fit-hide="1">Help</span>
            {/* PK-05: no data-fit-hide, so the version shows at every window width. */}
            <span data-fit-version="" className="font-mono text-[12px] font-semibold tabular-nums text-accent-soft">
              v{APP_VERSION}
            </span>
          </Button>
        </Tooltip>
        <Tooltip label="Settings" description="Agents, connectors, notifications and more" shortcut={shortcut('app.settings').label}>
          <Button size="dense" variant="ghost" onClick={() => set({ settingsOpen: true })} aria-label="Settings" aria-keyshortcuts={shortcut('app.settings').aria} icon={<Settings className="size-4" aria-hidden="true" />}>
            <span className="hidden 2xl:inline" data-fit-hide="1">Settings</span>
          </Button>
        </Tooltip>
        <Tooltip label="Search and commands" description="Every action, by name" shortcut={shortcut('palette').label}>
          <Button size="dense" variant="secondary" className="text-ink-muted" onClick={() => set({ paletteOpen: true })} aria-keyshortcuts={shortcut('palette').aria} icon={<Search className="size-4" aria-hidden="true" />}>
            <span className="sr-only lg:not-sr-only" data-fit-sr="2">Search</span>
            <span className="sr-only"> and commands</span>
            <span className="hidden xl:inline" data-fit-hide="1">
              <Kbd>{shortcut('palette').label}</Kbd>
            </span>
          </Button>
        </Tooltip>
        <CliStatus />
      </div>
    </header>
  );
}
