import { Activity, Bell, BellOff, FlaskConical, LandPlot, History, ChevronDown, CircleHelp, FolderGit2, Gauge, HardDrive, GitFork, GitMerge, GitPullRequest, GitPullRequestArrow, ListChecks, ListTodo, MessagesSquare, Play, Search, Send, Server, Settings, Sparkles, SquareTerminal, Workflow, type LucideIcon } from 'lucide-react';
import { useNotificationsMuted } from '../lib/notifications-mute.ts';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { Button, cx, Kbd, Logo } from '@ade/ui';
import { pickAndOpenWorkspace } from '../lib/commands.ts';
import { currentWorkspace, useStore, type Tab } from '../lib/store.ts';
import { PanelsMenu } from './PanelsMenu.tsx';
import { RemoteMarker } from './remote/RemoteMarker.tsx';
import { useRemote, workspaceLocation } from '../lib/remote.ts';
import { Tooltip } from './Tooltip.tsx';
import { PAGES } from '../lib/pages.ts';
import { shortcut } from '../lib/shortcuts.ts';
import { followTelegram, telegramSummary, useTelegram } from '../lib/telegram.ts';
import { useEffect, useRef } from 'react';
import { useTopBarFit } from '../lib/topbar-fit.ts';
import { motion } from 'motion/react';
import { layoutTransition } from '../lib/motion.ts';
import { AgentPulse } from './observe/Teams.tsx';
import { CliStatus } from './CliStatus.tsx';
import { PeekButton } from './peek/PeekButton.tsx';
import { followPullRequests, usePullRequests, yoursCount } from '../lib/pull-requests.ts';
import { useWorktreeAttention } from '../lib/worktrees.ts';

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
};
const TABS = PAGES.map((p) => ({ ...p, label: p.title, Icon: PAGE_ICONS[p.tab] }));

export function TopBar() {
  const tab = useStore((s) => s.tab);
  const setTab = useStore((s) => s.setTab);
  const workspace = useStore(currentWorkspace);
  const workspaces = useStore((s) => s.workspaces);
  const selectWorkspace = useStore((s) => s.selectWorkspace);
  const inboxCount = useStore((s) => s.inbox.length);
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
  // Every page tab and control stays visible: the bar drops words, then space, until it fits (lib/topbar-fit.ts).
  const headerRef = useRef<HTMLElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const rightRef = useRef<HTMLDivElement>(null);
  useTopBarFit(headerRef, navRef, rightRef, [tab, prCount, inboxCount, telegram?.tokenStored, workspace?.name, worktreeAttention.length]);
  const tabLabel = (t: (typeof TABS)[number]) =>
    t.tab === 'pull-requests' && prCount ? `${t.label} (${prCount} waiting on you)` : t.tab === 'worktrees' && worktreeAttention.length ? `${t.label}, needs attention: ${worktreeAttention.join(' ')}` : t.label;
  const tabDescription = (t: (typeof TABS)[number]) => (t.tab === 'worktrees' && worktreeAttention.length ? `${t.description}. Needs attention: ${worktreeAttention.join(' ')}` : t.description);

  return (
    <header ref={headerRef} data-fit="0" className="relative z-[35] flex h-13 shrink-0 flex-nowrap items-center gap-3 border-b border-line bg-[var(--surface-glass)] px-4 backdrop-blur-xl">
      <span className="flex shrink-0 items-center gap-2 font-semibold tracking-[0.12em]" aria-label="ADE">
        <Logo size={24} className="drop-shadow-[0_0_10px_var(--accent-glow)]" />
        <span aria-hidden="true" data-fit-hide="2" className="hidden lg:inline">
          ADE
        </span>
      </span>
      <Menu.Root>
        <Menu.Trigger asChild>
          <Button size="dense" className="max-w-56 shrink-0 font-semibold" aria-label="Switch workspace" title={workspace ? `${workspace.name} · ${workspaceLocation(workspace)}` : undefined} icon={<FolderGit2 className="size-4 shrink-0 text-accent-soft" aria-hidden="true" />}>
            <span className="truncate" data-fit-hide="4">{workspace?.name ?? 'No workspace'}</span>
            {workspace?.remote ? <RemoteMarker workspace={workspace} className="shrink-0" /> : null}
            <ChevronDown className="size-3.5 text-ink-muted" aria-hidden="true" data-fit-hide="4" />
          </Button>
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Content sideOffset={6} className="z-50 min-w-64 rounded-[var(--radius)] ade-pop border border-line bg-[var(--surface-glass)] p-1 shadow-[var(--shadow-pop)] backdrop-blur-xl">
            {workspaces.map((w) => (
              <Menu.Item
                key={w.id}
                onSelect={() => void selectWorkspace(w.id)}
                className="flex min-h-9 cursor-pointer flex-col justify-center rounded px-3 py-1 outline-none data-[highlighted]:bg-accent-tint"
              >
                <span className={cx('flex items-center gap-2', w.id === workspace?.id && 'font-semibold')}>
                  {w.name}
                  <RemoteMarker workspace={w} />
                </span>
                <span className="font-mono text-[11px] text-ink-muted">{workspaceLocation(w)}</span>
              </Menu.Item>
            ))}
            {workspaces.length ? <Menu.Separator className="my-1 h-px bg-line" /> : null}
            <Menu.Item
              onSelect={() => void pickAndOpenWorkspace()}
              aria-keyshortcuts={shortcut('workspace.open').aria}
              className="flex min-h-9 cursor-pointer items-center justify-between gap-3 rounded px-3 outline-none data-[highlighted]:bg-accent-tint"
            >
              Open repository…
              <Kbd>{shortcut('workspace.open').label}</Kbd>
            </Menu.Item>
            <Menu.Item
              onSelect={() => useRemote.getState().setDialogOpen(true)}
              className="flex min-h-9 cursor-pointer items-center gap-2 rounded px-3 outline-none data-[highlighted]:bg-accent-tint"
            >
              <Server className="size-4 text-ink-muted" aria-hidden="true" />
              Add remote workspace…
            </Menu.Item>
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>

      <motion.nav ref={navRef} layoutScroll aria-label="Main" data-fit-tight="" className="flex min-w-0 shrink gap-1 overflow-x-auto rounded-[var(--radius)] border border-line bg-surface-sunken/70 p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {TABS.map((t) => (
          <Tooltip key={t.tab} label={t.label} description={tabDescription(t)} shortcut={shortcut(`nav.${t.tab}`).label}>
          <button
            type="button"
            aria-keyshortcuts={shortcut(`nav.${t.tab}`).aria}
            aria-current={tab === t.tab ? 'page' : undefined}
            aria-label={tabLabel(t)}
            onClick={() => setTab(t.tab)}
            data-fit-tab=""
            className={cx(
              'relative flex min-h-8 shrink-0 items-center gap-2 rounded-[var(--radius-small)] px-2.5 2xl:px-3',
              tab === t.tab ? 'font-semibold text-ink' : 'text-ink-muted hover:bg-surface-raised hover:text-ink',
            )}
          >
            {/* The selected pill slides between pages instead of jumping (200 ms; none under reduced motion). */}
            {tab === t.tab ? (
              <motion.span
                layoutId="ade-nav-pill"
                transition={layoutTransition}
                aria-hidden="true"
                className="absolute inset-0 rounded-[var(--radius-small)] bg-accent-tint shadow-[inset_0_0_0_1px_rgb(139_92_246/0.55)]"
              />
            ) : null}
            <t.Icon className="relative size-4" aria-hidden="true" />
            <span className="relative hidden 2xl:inline" data-fit-hide="1">{t.label}</span>
            {t.tab === 'pull-requests' && prCount ? (
              <span aria-hidden="true" className="relative min-w-4 rounded-full border border-accent bg-accent-tint px-1 text-center text-[11px] leading-4 font-semibold text-ink">
                {prCount}
              </span>
            ) : null}
            {t.tab === 'worktrees' && worktreeAttention.length ? <span aria-hidden="true" data-attention-dot="" className="absolute top-1 right-1 size-2 rounded-full bg-accent shadow-[0_0_6px_var(--accent-glow)]" /> : null}
          </button>
          </Tooltip>
        ))}
      </motion.nav>

      <div ref={rightRef} data-fit-tight="" data-fit-right="" className="ml-auto flex shrink-0 flex-nowrap items-center gap-2">
        <AgentPulse />
        {tab === 'sessions' ? <PanelsMenu /> : null}
        <PeekButton />
        <Tooltip label="Needs you" description="Approvals, questions and anything else waiting on you" shortcut={shortcut('inbox.open').label}>
          <Button
            size="dense"
            variant={inboxCount ? 'attention' : 'secondary'}
            onClick={() => set({ inboxOpen: true })}
            aria-label={`Needs you: ${inboxCount}${muted ? ', notifications muted' : ''}`}
            aria-keyshortcuts={shortcut('inbox.open').aria}
            icon={muted ? <BellOff className="size-4" aria-hidden="true" /> : <Bell className="size-4" aria-hidden="true" />}
          >
            <span className="hidden xl:inline" data-fit-hide="2">Needs you:</span> {inboxCount}
          </Button>
        </Tooltip>
        {telegram?.tokenStored ? (
          <Tooltip label="Telegram notifications" description={`${telegramText}. Click to change it in Settings.`}>
            <Button
              size="dense"
              variant={telegramOn ? 'secondary' : 'ghost'}
              className={cx('relative w-9 px-0', telegramOn ? 'text-accent-soft' : 'text-ink-muted')}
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
        <Tooltip label="Help centre" description="Every feature, with search and shortcuts" shortcut={shortcut('app.help').label}>
          <Button size="dense" variant="ghost" onClick={() => set({ helpOpen: true })} aria-label="Help centre" aria-keyshortcuts={shortcut('app.help').aria} icon={<CircleHelp className="size-4" aria-hidden="true" />}>
            <span className="hidden 2xl:inline" data-fit-hide="2">Help</span>
          </Button>
        </Tooltip>
        <Tooltip label="Settings" description="Agents, connectors, notifications and more" shortcut={shortcut('app.settings').label}>
          <Button size="dense" variant="ghost" onClick={() => set({ settingsOpen: true })} aria-label="Settings" aria-keyshortcuts={shortcut('app.settings').aria} icon={<Settings className="size-4" aria-hidden="true" />}>
            <span className="hidden 2xl:inline" data-fit-hide="2">Settings</span>
          </Button>
        </Tooltip>
        <Tooltip label="Search and commands" description="Every action, by name" shortcut={shortcut('palette').label}>
          <Button size="dense" variant="secondary" className="text-ink-muted" onClick={() => set({ paletteOpen: true })} aria-keyshortcuts={shortcut('palette').aria} icon={<Search className="size-4" aria-hidden="true" />}>
            <span className="sr-only lg:not-sr-only" data-fit-sr="2">Search</span>
            <span className="sr-only"> and commands</span>
            <span className="hidden xl:inline" data-fit-hide="2">
              <Kbd>{shortcut('palette').label}</Kbd>
            </span>
          </Button>
        </Tooltip>
        <CliStatus />
      </div>
    </header>
  );
}
