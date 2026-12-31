import { useRemoteAgents } from '../../lib/agents-here.ts';
import { releaseCli } from '../../lib/handover.ts';
import { Radar, Server, ChevronRight, CircleStop, KeyRound, LayoutGrid, ListPlus, LoaderCircle, MessageSquareText, MessagesSquare, Paperclip, Plus, ReceiptText, Repeat2, SendHorizontal, Shield, ShieldCheck, ShieldOff, SquareTerminal, Zap } from 'lucide-react';
import { OpenRepositoryButton } from '../OpenRepositoryButton.tsx';
import { Badge, Button, cx, EmptyState } from '@ade/ui';
import type { PromptBlock, Session } from '@ade/contracts';
import { isLive, loopTitle, STATE_LABELS } from '@ade/session-core';
import { WorkingLight } from '../ambient/WorkingLight.tsx';
import { AgentOrb } from './AgentOrb.tsx';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from 'react';
import { host } from '../../lib/bridge.ts';
import { PendingApprovals } from './PendingApprovals.tsx';
import { Tooltip } from '../Tooltip.tsx';
import { agentLabel, attachmentText, elapsed, fileUri, joinPath, profileLabel, SANDBOX_LABELS, textPrompt } from '../../lib/format.ts';
import { attempt, useStore, EMPTY } from '../../lib/store.ts';
import { shortcut } from '../../lib/shortcuts.ts';
import { isToolCommand, sessionTools, toolCommands, toolWithWords, type ToolCommand } from '../../lib/session-tools.ts';
import { QUIET_WORDS, useQuietFacts, useQuietOnes, type QuietFact } from '../../lib/session-facts.ts';
import { fileAttachment, withMention } from '../../lib/file-mention.ts';
import { recall, sentPrompts } from '../../lib/prompt-history.ts';
import { runInSession, shellCommand } from '../../lib/shell-command.ts';
import { useReceipts } from '../../lib/receipts.ts';
import { sendChecked } from '../../lib/guards.ts';
import { defaultComposer, useComposer } from '../../lib/composer.ts';
import { boardPrompt } from '../../lib/prompt-board.ts';
import { PromptBoard } from './PromptBoard.tsx';
import { PlanPanel } from './PlanPanel.tsx';
import { AgentSettings } from './AgentSettings.tsx';
import { SessionMenu } from './SessionMenu.tsx';
import { useSessionRemote } from '../remote/RemoteMarker.tsx';
import { calmRows, foldOf } from '../../lib/calm-timeline.ts';
import { WorkLine } from './WorkLine.tsx';
import { useOpenSteps } from '../../lib/open-steps.ts';
import { AttachPicker } from './AttachPicker.tsx';
import { FileMenu, useFileMenu } from './FileMenu.tsx';
import { QueuedMessages, TimelineRow } from './TimelineItems.tsx';
import { finalAnswers } from '../../lib/final-answer.ts';
import { tailGrowth } from '../../lib/timeline-follow.ts';
import { useHeldTimeline } from '../../lib/held-timeline.ts'; // WA-01
import { FenceChip } from './FenceChip.tsx';
import { LinkedChip } from './LinkedRepos.tsx'; // ST-12
import { useViewing } from '../../lib/viewing.ts';
import { ContextChip } from './ContextChip.tsx';
import { UsageReadout } from '../UsagePanel.tsx';
import { StaleChip } from './StaleChip.tsx';
// PL-12
import { DriftChip } from './DriftChip.tsx';
import { QuotaChip } from './QuotaChip.tsx';
import { AcceptanceChip } from './AcceptanceChip.tsx'; // RV-24
import { ApprovedPlanChip } from './PlanReview.tsx'; // AP-13
import { AgentQuotaLine } from '../NewSessionDialog.tsx';
import { SubagentsToggle } from './SubagentPanel.tsx';
import { NowStrip } from './NowStrip.tsx';
import { SessionSidePanes } from './StepsPane.tsx';
import { useStepsUi } from '../../lib/steps.ts';
import { IdentityPicker } from './IdentityPicker.tsx';
import { RenameButton, RenameField } from './RenameField.tsx';
import { useRename } from '../../lib/rename-session.ts';
import { ComposerTarget, SendConfirm, useSendGuard } from './ComposerGuard.tsx';
import { SessionLabel } from '../SessionMark.tsx';
import { useSessionIdentity } from '../../lib/session-identity.ts';
// SR-12
import { AsideButton } from './AsideButton.tsx';
import { AsideBox, AsidePane, AsidesToggle } from './AsidePane.tsx';
import { AutoAnswersToggle } from './AutoAnswers.tsx';
import { FoldToggle, HeaderIndicators } from './SessionFold.tsx';
import { useSessionFold } from '../../lib/session-fold.ts';
import { PromptSuggestionHint } from './PromptSuggestion.tsx';
import { offeredSuggestion } from '../../lib/prompt-suggestion.ts';
import { useIsCurrentTab, usePanelKey, usePanelSession, useTabSuffix } from '../../lib/panel-session.ts';
import { useSessionTabs } from '../../lib/session-tabs.ts';
import { useSuggestionsEnabled } from '../../lib/suggestion-setting.ts';
import { inputHintText, slashQuery, useAgentCommands, withCommand, useKnownCommands } from '../../lib/agent-commands.ts';
import { ContinueInTerminal } from './ContinueInTerminal.tsx';
import { CommandBrowser, CommandInputHint, SlashMenu, useSlashMenu } from './CommandPicker.tsx';

function stateTone(s: Session['state']) {
  return s === 'waiting-on-user' || s === 'interrupted' ? 'attention' : s === 'working' || s === 'starting' ? 'accent' : s === 'ready' ? 'ok' : 'neutral';
}

/** WA-04: state, agent and version, branch, sandbox badge, elapsed time, usage or "not reported". */
export function SessionHeader({ session }: { session: Session }) {
  const view = useStore((s) => s.views[session.id]);
  // HI-17: the version of the CLI that runs it: on a remote machine, the one there (once it is known).
  const remoteHost = useStore((s) => s.workspaces.find((w) => w.id === session.workspaceId)?.remote?.host ?? null);
  const localAgent = useStore((s) => s.agents.find((a) => a.id === session.agentId));
  const remoteAgent = useRemoteAgents((s) => (remoteHost ? s.byHost[remoteHost]?.agents?.find((a) => a.id === session.agentId) : undefined));
  const agent = remoteHost ? remoteAgent : localAgent;
  const loop = useStore((s) => s.activity[session.id]?.loop ?? null);
  const { open: receiptOpen } = useReceipts(session.id);
  const ended = session.state === 'landed' || session.state === 'discarded';
  const [, tick] = useState(0);
  useEffect(() => {
    if (!isLive(session.state)) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [session.state]);
  // WA-13: how full the context is goes to the context chip; this line says only what the agent reports as tokens
  // and cost. ACP usage reports carry no input or output token counts, so for ACP agents it is the cost alone.
  const usageText = usageLine(view?.usage ?? null);
  const open = useSessionFold((s) => s.open.header);
  const currentTab = useIsCurrentTab();
  const factsId = `session-header-facts-${session.id}${useTabSuffix()}`;
  const renaming = useRename((r) => r.at?.place === 'header' && r.at.sessionId === session.id) && currentTab;
  const quiet = useQuietOnes(session);
  const allFacts = useQuietFacts((q) => q.shown);
  const show = (fact: QuietFact) => allFacts || !quiet.has(fact);
  const remoteSide = useSessionRemote(session); // HI-17
  return (
    // The same violet edge and tint as the session's selected card in the Sessions list, so the two read as one.
    // Two tight rows: who and what state with the actions (icons with tooltips), then the facts as small chips.
    <div data-testid="session-header" className="flex items-start gap-2 border-b border-l-[3px] border-b-accent/40 border-l-accent bg-accent-tint px-3 py-1.5">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        {/* PL-11: the session's mark and name, the same as in the Sessions list and the composer. */}
        {renaming ? (
          <RenameField session={session} className="w-60 max-w-full" />
        ) : (
          <div className="flex min-w-0 items-center gap-0.5">
            <h1 className="m-0 flex min-w-0 text-[13px] font-semibold" data-testid="session-header-name" onDoubleClick={() => useRename.getState().start(session.id, 'header')}>
              <SessionLabel session={session} size="md" />
            </h1>
            <RenameButton sessionId={session.id} place="header" />
          </div>
        )}
        <Badge tone={stateTone(session.state)} className="font-semibold">
          {STATE_LABELS[session.state]}
        </Badge>
        {remoteSide ? (
          <ExplainedBadge tone={remoteSide.connected ? 'accent' : 'attention'} explanation={remoteSide.full} data-testid="session-remote">
            <Server className="size-3.5" aria-hidden="true" />
            {remoteSide.short}
          </ExplainedBadge>
        ) : null}
        {loop ? (
          <ExplainedBadge tone="attention" explanation={loopTitle(loop)}>
            <Repeat2 className="size-3.5" aria-hidden="true" />
            May be looping
          </ExplainedBadge>
        ) : null}
        {receiptOpen.length ? (
          <ExplainedBadge tone="attention" explanation={receiptOpen.map((i) => `Turn ${i.turnIndex + 1}: ${i.text}`).join('\n')}>
            <ReceiptText className="size-3.5" aria-hidden="true" />
            {receiptOpen.length} to check
          </ExplainedBadge>
        ) : null}
        {session.inPlace ? (
          <ExplainedBadge
            tone="danger"
            explanation="Works in your checkout; Discard restores the snapshot taken when it started"
          >
            In your checkout
          </ExplainedBadge>
        ) : null}
        {open ? (
          <>
        <span className="ml-auto min-w-0 truncate text-[12px] text-ink-muted tabular-nums" data-testid="session-header-meta">
          Turn {Math.max(1, view?.turnCount ?? 0)} · {elapsed(session.createdAt, session.endedAt)}{view?.usage ? ` · ${usageText}` : ''}
        </span>
        <div className="flex shrink-0 items-center gap-0.5" aria-label="Session actions" role="group">
          <IdentityPicker session={session} />
          <SubagentsToggle session={session} />
          <AsidesToggle session={session} />
          <ContinueInTerminal session={session} />
          <SessionMenu session={session} />
        </div>
        <AutoAnswersToggle sessionId={session.id} disabled={ended} />
          </>
        ) : (
          // Folded: one row, with what is on and off as icons and the fold button in the top right corner.
          <span className="mr-auto">
            <HeaderIndicators session={session} />
          </span>
        )}
      </div>
      {/* The facts: small chips that wrap. Chip buttons look as tall as the badges (24 px) but keep a 32 px hit area
          (a transparent ::before 4 px above and below, UI-R4); rows are 8 px apart so the areas never overlap. */}
      <div id={factsId} hidden={!open} className="flex flex-wrap items-center gap-x-1 gap-y-2 [&_button]:relative [&_button]:min-h-6 [&_button]:py-0 [&_button]:before:absolute [&_button]:before:inset-x-0 [&_button]:before:-inset-y-1 [&_button]:before:content-['']">
        <Badge>
          {agentLabel(session.agentId)}
          {agent?.version ? ` ${agent.version.replace(/^[^\d]*/, '').split(' ')[0]}` : ''}
        </Badge>
        {session.branch ? <Badge className="font-mono">{session.branch}</Badge> : null}
        {/* Rule 5: what the sandbox does and does not contain is safety information, so it is reachable by keyboard and
            read out as the badge's description, not only shown on hover. */}
        <ExplainedBadge
          tone={session.sandboxState === 'sandboxed' ? 'ok' : session.sandboxState === 'commands-sandboxed' ? 'accent' : 'danger'}
          explanation={
            session.containment === 'none'
              ? 'Derived from the agent and this platform, never assumed'
              : `${session.containment === 'wsl' ? 'Inside WSL2 and bubblewrap' : 'Inside bubblewrap'}: writes are limited to the worktree, its Git data and the agent's own folders. Reads and the network are not limited.`
          }
        >
          {/* Safety state: a shape and words as well as the tone (open shield when nothing is enforced). */}
          {session.sandboxState === 'sandboxed' ? <ShieldCheck className="size-3.5" aria-hidden="true" /> : session.sandboxState === 'commands-sandboxed' ? <Shield className="size-3.5" aria-hidden="true" /> : <ShieldOff className="size-3.5" aria-hidden="true" />}
          {SANDBOX_LABELS[session.sandboxState]}
          {session.containment === 'wsl' ? ' in WSL' : ''}
        </ExplainedBadge>
        <LinkedChip session={session} />
        {show('fence') ? <FenceChip session={session} /> : null}
        {show('context') ? <ContextChip session={session} /> : null}
        {show('usage') ? <UsageReadout agentId={session.agentId} /> : null}
        <StaleChip session={session} />
        <DriftChip session={session} />
        <QuotaChip session={session} />
        {show('acceptance') ? <AcceptanceChip session={session} /> : null}
        <ApprovedPlanChip session={session} />
        {/* UI-R3: a lasting risk uses the danger style with an icon and words; the attention tint is kept for what
            needs an answer now (approvals, questions, gates). */}
        {session.permissionProfile === 'autonomous' && session.sandboxState !== 'sandboxed' ? (
          <Badge tone="danger">
            <KeyRound className="size-3.5" aria-hidden="true" />
            {profileLabel(session.permissionProfile, session.sandboxState)}
          </Badge>
        ) : (
          <Badge>{profileLabel(session.permissionProfile, session.sandboxState)}</Badge>
        )}
        {session.startedBy === 'sentinel' ? (
          <Tooltip label="Started by the Sentinel for an item you watch">
            <Badge tone="accent" tabIndex={0}>
              <Radar className="size-3.5" aria-hidden="true" />
              Sentinel
            </Badge>
          </Tooltip>
        ) : null}
        {session.loopRunId ? (
          <Button size="dense" variant="ghost" icon={<Repeat2 className="size-4" aria-hidden="true" />} onClick={() => useStore.getState().set({ tab: 'loops', focusLoopId: session.loopRunId! })}>
            Part of a loop
          </Button>
        ) : null}
        {session.workItemRef ? <Badge tone="accent">{session.workItemRef}</Badge> : null}
        {quiet.size ? <QuietToggle quiet={quiet} /> : null}
      </div>
      </div>
      {/* WA-04: always in the top right corner, open or folded. WA-08: the agent orb sits with it: under it when open,
          in the strip the facts never use, so it takes no width from the rows and never makes them wrap; beside it
          when folded, where the row has room. Its state is in its name for screen readers. While the agent generates
          it grows (1.7 times open, from its top right corner; 1.5 times folded, from its right edge) into a canvas
          that overhangs its square, so the header's layout and height never change. In a short header a grown orb
          reaches a little over the top of the timeline; it takes no clicks anywhere. */}
      <div className={cx('relative flex shrink-0 items-center', open ? 'flex-col' : 'gap-1.5')}>
        {open ? null : <AgentOrb session={session} size={24} grow={1.5} anchor="right" />}
        <FoldToggle area="header" controls={factsId} />
        {open ? (
          // No transform here: it would make a stacking context and lift the grown orb over the chips.
          <div className="pointer-events-none absolute right-px top-full mt-0.5">
            <AgentOrb session={session} size={34} grow={1.7} anchor="top-right" />
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** WA-19: shows the chips that have nothing to say yet, or puts them away again. */
function QuietToggle({ quiet }: { quiet: ReadonlySet<QuietFact> }) {
  const shown = useQuietFacts((q) => q.shown);
  const toggle = useQuietFacts((q) => q.toggle);
  const names = [...quiet].map((q) => QUIET_WORDS[q]).join(', ');
  return (
    <Tooltip label={shown ? 'Show less' : `Not set or not reported: ${names}`}>
      <button
        type="button"
        data-testid="quiet-facts"
        aria-expanded={shown}
        aria-label={shown ? 'Show fewer details' : `Show ${quiet.size} more: ${names}`}
        onClick={toggle}
        className="inline-flex items-center gap-1 rounded-[var(--radius-small)] border border-transparent px-2 text-[12px] text-ink-muted transition-[border-color,color] duration-[var(--motion)] ease-[var(--ease)] hover:border-line-strong hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        {shown ? 'Less' : `${quiet.size} more`}
        <ChevronRight className={cx('size-3.5', shown && 'rotate-180')} aria-hidden="true" />
      </button>
    </Tooltip>
  );
}

/**
 * UI-R2: a header badge with an explanation: focusable, so the tooltip opens on keyboard focus as well as hover, and
 * with the same words as its accessible description, so a screen reader hears them without the tooltip.
 */
function ExplainedBadge({ explanation, ...props }: ComponentProps<typeof Badge> & { explanation: string }) {
  const id = useId();
  return (
    <>
      <Tooltip label={explanation}>
        <Badge tabIndex={0} aria-describedby={id} {...props} />
      </Tooltip>
      <span id={id} hidden>
        {explanation}
      </span>
    </>
  );
}

/** The header's usage words: tokens the agent counted as such, and cost; context fill is the context chip's. */
export function usageLine(usage: { inputTokens: number | null; outputTokens: number | null; costUsd: number | null } | null): string {
  if (!usage) return 'usage not reported';
  const counted = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
  const parts = [
    usage.inputTokens !== null || usage.outputTokens !== null ? `${counted.toLocaleString('en-GB')} tokens used` : null,
    usage.costUsd !== null ? `$${usage.costUsd.toFixed(2)}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'usage not reported';
}

/** Keeps whether the row was new when it mounted, so its fade-in runs once and is not cut short by the next render. */
function TimelineEntry({ fresh, children }: { fresh: boolean; children: ReactNode }) {
  const [animate] = useState(fresh);
  return <div className={animate ? 'ade-item-in' : undefined}>{children}</div>;
}

/** WA-01: virtualised, streaming appends only touch the last row. */
function Timeline({ sessionId }: { sessionId: string }) {
  const items = useStore((s) => s.views[sessionId]?.items ?? EMPTY);
  const waitingForSlot = useStore((s) => s.sessions[sessionId]?.state === 'queued');
  // Not read from the host yet: a long conversation takes a moment, and that is not the agent's doing.
  const opening = useStore((s) => !s.views[sessionId]);
  const connecting = useStore((s) => !!s.connecting[sessionId]);
  // WA-17: each ended turn's final answer is set apart with a copy button.
  const finals = useMemo(() => finalAnswers(items), [items]);
  const parentRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  /** Where the user last left the scroll position, so content growing under it is not taken for scrolling up. */
  const lastTop = useRef(0);
  // The agent's work folds into quiet lines, so what was asked and answered stands out; unfolded ones are kept here.
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set());
  // A tool call that started a sub-agent or a background task stays in view: it is where that work opens from.
  const subagentIds = useStore((s) => s.views[sessionId]?.subagents.byId);
  const taskIds = useStore((s) => s.views[sessionId]?.background.byId);
  const held = useOpenSteps((o) => o.keys);
  const keep = useMemo(() => new Set([...Object.keys(subagentIds ?? {}), ...Object.keys(taskIds ?? {}), ...held]), [subagentIds, taskIds, held]);
  const rows = useMemo(() => calmRows(items, finals, unfolded, keep), [items, finals, unfolded, keep]);
  const toggle = (key: string) =>
    setUnfolded((u) => {
      const next = new Set(u);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 64,
    overscan: 8,
    getItemKey: (i) => rows[i]?.key ?? i,
  });
  // WA-01: older items come whole as the timeline nears them, and go back to an outline when it closes. Only rows
  // that show an item count: a folded line needs nothing filled.
  const shown = virtualizer.getVirtualItems();
  const shownItems = shown.flatMap((v) => (rows[v.index]?.kind === 'item' ? [(rows[v.index] as { index: number }).index] : []));
  useHeldTimeline(sessionId, items, shownItems.length ? Math.min(...shownItems) : -1, shownItems.length ? Math.max(...shownItems) : -1);
  // Entries that arrive while the timeline is open fade in once. What is already there when it opens (or switches
  // session) does not, a row the virtualiser re-mounts on scroll does not replay, and streaming text never animates.
  const seen = useRef<{ sessionId: string; keys: Set<string> } | null>(null);
  if (seen.current?.sessionId !== sessionId) seen.current = { sessionId, keys: new Set(items.map((i) => i.key)) };
  const seenKeys = seen.current.keys;
  useEffect(() => {
    for (const i of items) seenKeys.add(i.key);
  }, [items, seenKeys]);
  // A reply, thought, command output or tool call growing in place keeps the end in view too, not only a new item.
  const growth = tailGrowth(items.at(-1));
  // A conversation always opens at its end, and stays there while it grows and its rows are measured.
  const total = virtualizer.getTotalSize();
  useLayoutEffect(() => {
    const el = parentRef.current;
    if (!stick.current || !el || !items.length) return;
    el.scrollTop = el.scrollHeight;
    lastTop.current = el.scrollTop;
  }, [items.length, growth, total]);
  // RV-17: Open in timeline scrolls to a tool call and marks it for a moment.
  const currentTab = useIsCurrentTab();
  const focus = useStore((s) => s.timelineFocus);
  const [marked, setMarked] = useState<string | null>(null);
  useEffect(() => {
    if (!marked) return;
    const timer = setTimeout(() => setMarked(null), 2400);
    return () => clearTimeout(timer);
  }, [marked]);
  const wanted = !!focus && focus.sessionId === sessionId && currentTab;
  useEffect(() => {
    if (!focus || !wanted) return;
    // Asked for long ago, and the item never came: the user is somewhere else by now.
    if (Date.now() - focus.seq > 15_000) return useStore.getState().set({ timelineFocus: null });
    if (!items.some((i) => i.key === focus.key)) return;
    // A step folded away is unfolded first; the next render finds its row.
    const fold = foldOf(rows, items, focus.key);
    if (fold) return toggle(fold);
    const index = rows.findIndex((r) => r.key === focus.key);
    if (index < 0) return;
    // Done once: coming back to this session later must not jump here again.
    useStore.getState().set({ timelineFocus: null });
    stick.current = false;
    useStepsUi.getState().setFollowing(sessionId, false);
    virtualizer.scrollToIndex(index, { align: 'center' });
    setMarked(focus.key);
    // A session that still loads has the item a moment later; without a request, items arriving do nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.seq, wanted, sessionId, wanted ? rows.length : 0]);
  // WA-14: Follow in the Now strip scrolls to the newest item and sticks there again.
  const followRequest = useStepsUi((u) => (u.followRequest?.sessionId === sessionId ? u.followRequest.seq : null));
  useEffect(() => {
    if (followRequest === null || !currentTab) return;
    useStepsUi.setState({ followRequest: null });
    stick.current = true;
    setMarked(null);
    if (rows.length) virtualizer.scrollToIndex(rows.length - 1, { align: 'end' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [followRequest]);

  if (!items.length) {
    // SR-02: a message waiting while the session starts (or waits for a free slot) shows, and can be edited or
    // removed, before anything else arrived.
    return (
      <div className="flex-1 overflow-auto px-4">
        <EmptyState
          icon={<LoaderCircle className={cx('size-5', !waitingForSlot && 'ade-spinner')} />}
          title={opening ? 'Opening the conversation' : waitingForSlot ? 'Waiting for a free slot' : connecting ? 'Connecting to the agent' : 'Waiting for the agent'}
          body={
            opening
              ? 'Its messages and tool calls are being read.'
              : waitingForSlot
                ? 'This session starts when another one finishes. Messages, tool calls and approvals appear here.'
                : connecting
                  ? 'The agent is starting in its worktree. Messages, tool calls and approvals appear here.'
                  : 'The worktree is being prepared. Messages, tool calls and approvals appear here.'
          }
        />
        <div className="pb-3">
          <QueuedMessages sessionId={sessionId} />
        </div>
      </div>
    );
  }
  return (
    <div
      ref={parentRef}
      // The scrollbar's own 10 px are part of the right margin, so both sides are 16 px with or without it.
      className="min-h-40 flex-1 overflow-auto pl-4 pr-1.5 [scrollbar-gutter:stable]"
      onScroll={(e) => {
        const el = e.currentTarget;
        // Only the user's own scrolling up lets go of the end; rows growing or being measured do not.
        if (el.scrollHeight - el.scrollTop - el.clientHeight < 80) stick.current = true;
        else if (el.scrollTop < lastTop.current - 2) stick.current = false;
        lastTop.current = el.scrollTop;
        if (currentTab) useStepsUi.getState().setFollowing(sessionId, stick.current);
      }}
    >
      <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
        {shown.map((v) => {
          const row = rows[v.index]!;
          const item = row.kind === 'item' ? items[row.index]! : null;
          return (
            <div
              key={v.key}
              data-index={v.index}
              ref={virtualizer.measureElement}
              data-marked={marked === row.key || undefined}
              className={cx('absolute left-0 w-full', row.kind === 'work' ? 'py-0.5' : 'py-1.5', marked === row.key && 'ade-timeline-mark')}
              style={{ transform: `translateY(${v.start}px)` }}
            >
              {row.kind === 'work' ? (
                <WorkLine summary={row.summary} open={row.open} live={row.live} onToggle={() => toggle(row.key)} />
              ) : (
                // An unfolded step sits under its line, set in, so it reads as part of the work and not as an answer.
                <div className={row.inGroup ? 'ml-3 border-l border-line pl-3 text-[12px]' : undefined}>
                  <TimelineEntry fresh={!seenKeys.has(String(v.key))}>
                    <TimelineRow item={item!} sessionId={sessionId} final={finals.get(item!.key)} />
                  </TimelineEntry>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="pb-3">
        <QueuedMessages sessionId={sessionId} />
      </div>
    </div>
  );
}

/** What is in the message box of each session panel. The box is gone while its panel has no session to show. */
const typed = new Map<string, { text: string; startedIn: string | null }>();

/** ST-03 chips, ST-04 slash commands, SR-01..SR-05 steering, GN-01 generation method, GN-02 prompt board. */
export function Composer({ session }: { session: Session }) {
  const view = useStore((s) => s.views[session.id]);
  const attachments = useStore((s) => s.attachments[session.id] ?? EMPTY);
  const detach = useStore((s) => s.detach);
  const attach = useStore((s) => s.attach);
  const takeAttachments = useStore((s) => s.takeAttachments);
  const stored = useComposer((c) => c.states[session.id]);
  const composer = stored ?? defaultComposer();
  const loadComposer = useComposer((c) => c.load);
  const updateComposer = useComposer((c) => c.update);
  const currentTab = useIsCurrentTab();
  const suffix = useTabSuffix();
  const panelKey = usePanelKey();
  const boxId = `composer-${session.id}${suffix}`;
  const [text, setText] = useState(() => typed.get(panelKey)?.text ?? '');
  const [picker, setPicker] = useState(false);
  const busy = isLive(session.state) || session.state === 'queued';
  const ended = session.state === 'landed' || session.state === 'discarded';
  const board = composer.mode === 'board';
  // WA-04: folded, the message area is one row: the message box, Send and the fold button.
  const open = useSessionFold((s) => s.open.footer);
  const reasoning = !!view?.reasoningRunId;
  const method = composer.reasoning.method;
  const label = `Message ${agentLabel(session.agentId)}`;
  // ST-04: the agent's slash commands: this session's own list, or the one it sent last time until then.
  const agentName = agentLabel(session.agentId);
  const offered = useAgentCommands(session.agentId, view?.commands);
  const remember = useKnownCommands((k) => k.remember);
  const usedCommand = useKnownCommands((k) => k.used);
  useEffect(() => {
    if (view?.commands.length) remember(session.agentId, view.commands);
  }, [view?.commands, session.agentId, remember]);
  const focusBox = () =>
    requestAnimationFrame(() => {
      const box = document.getElementById(boxId);
      if (box instanceof HTMLTextAreaElement) {
        box.focus();
        box.setSelectionRange(box.value.length, box.value.length);
      }
    });
  const insertCommand = (command: { name: string }) => {
    const value = withCommand(text, command);
    guard.noteDraft(text, value);
    setText(value);
    usedCommand(session.agentId, command.name);
    focusBox();
  };
  // WA-19: the `/` menu also lists what ADE does itself (`/model`, `/rewind`...); picking one of those runs it.
  const typingCommand = slashQuery(text) !== null;
  const commands = useMemo(
    () => (board ? [] : typingCommand ? [...offered.commands, ...toolCommands(sessionTools(session), offered.commands)] : offered.commands),
    [board, typingCommand, offered.commands, session],
  );
  // What was in the box when a command was sent from the browser; it comes back once the command is on its way.
  const parked = useRef('');
  const takeParked = () => {
    const back = parked.current;
    parked.current = '';
    return back;
  };
  const runTool = (command: ToolCommand) => {
    setText(takeParked());
    guard.noteDraft(text, '');
    command.tool.run();
  };
  const menu = useSlashMenu({ commands, recent: offered.recent, text, onPick: (c) => (isToolCommand(c) ? runTool(c) : insertCommand(c)) });
  // WA-19: `@` completes a file of the worktree and attaches it.
  const [caret, setCaret] = useState(0);
  const fileMenu = useFileMenu({
    sessionId: session.id,
    root: board ? null : session.worktreePath,
    text,
    caret,
    onPick: (path, mention, fromCheckout) => {
      const next = withMention(text, mention, path);
      guard.noteDraft(text, next.text);
      setText(next.text);
      setCaret(next.caret);
      requestAnimationFrame(() => {
        const box = document.getElementById(boxId);
        if (box instanceof HTMLTextAreaElement) box.setSelectionRange(next.caret, next.caret);
      });
      void attachFile(path, fromCheckout);
    },
  });
  // ST-03: a file Git does not track may be only in the user's checkout, not in this session's worktree.
  const checkoutRoot = useStore((s) => s.workspaces.find((w) => w.id === session.workspaceId)?.rootPath);
  const attachFile = async (rel: string, fromCheckout: boolean) => {
    const path = joinPath((fromCheckout && checkoutRoot) || session.worktreePath!, rel);
    const file = await attempt(() => host.call('files.attachment', { path, pictures: view?.images !== false }));
    // The file's real place in the worktree, not `file:///<relative path>` (which named a file at the root).
    if (file) attach(session.id, file.type === 'image' ? file : attachmentText(rel, file.text, fileUri(path)));
  };
  // WA-19: pictures and text files pasted or dropped on the box.
  const attachOutside = (files: readonly File[]) =>
    void attempt(async () => {
      for (const f of files) attach(session.id, await fileAttachment(f, view?.images ?? null));
      return true;
    });
  // WA-19: Up recalls what was sent before, as in a shell.
  const [recalled, setRecalled] = useState(-1);
  // WA-19: `!` runs a command in this session's terminal instead of asking the agent.
  const shell = board ? null : shellCommand(text);
  // "Send" in the Commands browser puts the command in the box and sends it through the usual path (guards included).
  const [sendQueued, setSendQueued] = useState(false);
  // ST-11: the agent's suggested next prompt, offered while the chat box is empty.
  const suggestionsOn = useSuggestionsEnabled();
  const suggestion = board || !suggestionsOn ? null : offeredSuggestion(view?.promptSuggestions, text);
  const takeSuggestion = (value: string) => {
    guard.noteDraft(text, value);
    setText(value);
    requestAnimationFrame(() => {
      const box = document.getElementById(boxId);
      if (box instanceof HTMLTextAreaElement) {
        box.focus();
        box.setSelectionRange(value.length, value.length);
      }
    });
  };
  // PL-11: the composer always names its target, and asks first right after a switch.
  const targetName = useSessionIdentity(session.id)?.name ?? session.title;
  const guard = useSendGuard(session, typed.get(panelKey)?.startedIn);
  useEffect(() => {
    if (text.trim()) typed.set(panelKey, { text, startedIn: guard.startedIn() });
    else typed.delete(panelKey);
  });
  const noteDraft = guard.noteDraft;
  const boxes = useComposer((c) => c.boards[session.workspaceId]);
  const draft = board ? boardPrompt(boxes ?? []) : text;
  const empty = !draft.trim() && !attachments.length;
  const waitForReasoning = reasoning && method !== 'io';

  useEffect(() => {
    void loadComposer(session.id);
  }, [session.id, loadComposer]);

  // WA-10: "Redirect the agent" leaves a draft for this session. It is read from the store, not from the render, so
  // StrictMode's second run of the effect finds it already taken and does nothing; the focus is never cancelled.
  const composerDraft = useStore((s) => s.composerDraft);
  useEffect(() => {
    const pending = useStore.getState().composerDraft;
    if (!pending || pending.sessionId !== session.id || !currentTab) return;
    useStore.getState().set({ composerDraft: null });
    // What was already typed stays, under the new draft.
    setText((typed) => (typed.trim() ? `${pending.text}\n\n${typed}` : pending.text));
    noteDraft('', pending.text);
    if (useComposer.getState().states[session.id]?.mode === 'board') updateComposer(session.id, (s) => ({ ...s, mode: 'chat' }));
    requestAnimationFrame(() => {
      const box = document.getElementById(boxId);
      if (box instanceof HTMLTextAreaElement) {
        box.focus();
        box.setSelectionRange(box.value.length, box.value.length);
      }
    });
  }, [composerDraft, session.id, currentTab, boxId, updateComposer, noteDraft]);

  const onItsWay = useRef(new Set<string>());
  /** The "Sending to" step was answered with no: what a browser command had put aside comes back. */
  const cancelSend = () => {
    guard.cancel();
    const back = takeParked();
    if (back) setText(back);
  };
  const send = async (mode: 'send' | 'interrupt', confirmed = false) => {
    if (shell) {
      setText(takeParked());
      noteDraft(text, '');
      await runInSession(session, shell);
      return;
    }
    const tool = board ? undefined : toolCommands(sessionTools(session), offered.commands).find((c) => text.trim() === `/${c.name}`);
    if (tool) return runTool(tool);
    const worded = board ? null : toolWithWords(sessionTools(session), offered.commands, text);
    if (worded) {
      setText(takeParked());
      noteDraft(text, '');
      worded();
      return;
    }
    const content: PromptBlock[] = textPrompt(draft, attachments);
    if (!content.length) return;
    if (!confirmed && !guard.check(mode)) return;
    const all = content.map((b) => ('text' in b ? b.text : '')).join('\n');
    sendChecked(all, async () => {
      // A second Enter before the host answered is the same message, not another one.
      const same = JSON.stringify([session.id, content]);
      if (onItsWay.current.has(same)) return;
      onItsWay.current.add(same);
      // Interrupting sends the words as written: reasoning first would leave the agent idle meanwhile.
      const ok = await attempt<unknown>(async () => {
        await releaseCli(session.id);
        return mode === 'interrupt'
          ? host.call('sessions.interrupt', { sessionId: session.id, content })
          : method === 'io'
            ? host.call('sessions.prompt', { sessionId: session.id, content })
            : host.call('sessions.promptReasoned', { sessionId: session.id, content, settings: composer.reasoning });
      }).finally(() => onItsWay.current.delete(same));
      if (ok) {
        // The board stays as it is so it can be reused; the chat box is cleared, unless something new was typed in
        // it while the message was on its way. Only the attachments that went with it are removed.
        if (!board) {
          const back = takeParked();
          setText((now) => (now === draft ? back : now));
        }
        guard.sent();
        takeAttachments(session.id, attachments);
      }
    });
  };

  useEffect(() => {
    if (!sendQueued) return;
    setSendQueued(false);
    void send('send');
    // Runs once the box holds the command; send reads it from this render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sendQueued]);

  const confirmSend = () => {
    const mode = guard.confirm();
    if (mode) void send(mode, true);
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // PL-11: while "Sending to" is open, Enter confirms and Escape cancels; neither does anything else.
    if (guard.pending && e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      confirmSend();
      return;
    }
    if (guard.pending && e.key === 'Escape') {
      e.preventDefault();
      cancelSend();
      return;
    }
    // ST-04: while the command menu is open, arrows, Enter, Tab and Escape are its keys.
    if (menu.keyDown(e) || fileMenu.keyDown(e)) return;
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !e.nativeEvent.isComposing) {
      const step = recall(sentPrompts(view?.items ?? []), recalled, text, e.key);
      if (step) {
        e.preventDefault();
        guard.noteDraft(text, step.text);
        setText(step.text);
        setRecalled(step.at);
        focusBox();
        return;
      }
    }
    // ST-11: Tab in the empty box takes the agent's suggestion; otherwise Tab moves focus as usual.
    if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && suggestion) {
      e.preventDefault();
      takeSuggestion(suggestion);
      return;
    }
    // An IME composition uses Enter to commit its text, not to send.
    // While a reasoning method runs, Send is disabled ("Wait for reasoning to finish, or cancel it"); so is Enter.
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (!waitForReasoning) void send('send');
    }
    if (e.key === 'Escape' && busy) void attempt(() => host.call('sessions.cancel', { sessionId: session.id }));
  };

  const input = (
    board ? (
        <div
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              if (guard.pending) confirmSend();
              else if (!empty && !waitForReasoning) void send('send');
            }
          }}
        >
          <PromptBoard workspaceId={session.workspaceId} />
        </div>
      ) : (
      <div className="relative">
        <textarea
          id={boxId}
          rows={1}
          value={text}
          aria-label={`${label} in ${targetName}`}
          onChange={(e) => {
            // WA-14: the first character of a message connects a session at rest, so sending does not wait for it.
            if (!text && e.target.value) void host.call('sessions.connect', { sessionId: session.id }).catch(() => undefined);
            guard.noteDraft(text, e.target.value);
            setText(e.target.value);
            setCaret(e.target.selectionStart);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={onKey}
          onPaste={(e) => {
            const files = [...e.clipboardData.files];
            // Text copied from an office app carries a picture of itself too; the words are what was meant.
            if (!files.length || e.clipboardData.getData('text/plain')) return;
            e.preventDefault();
            attachOutside(files);
          }}
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes('Files')) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
          }}
          onDrop={(e) => {
            if (!e.dataTransfer.files.length) return;
            e.preventDefault();
            attachOutside([...e.dataTransfer.files]);
          }}
          {...menu.inputProps}
          {...fileMenu.inputProps}
          aria-describedby={[suggestion ? `suggestion-${session.id}${suffix}` : '', inputHintText(text, offered.commands) ? `command-hint-${session.id}${suffix}` : ''].filter(Boolean).join(' ') || undefined}
          placeholder={suggestion ?? (busy ? 'Type a follow-up. It is queued until the turn ends.' : 'Ask for a change. / for commands, @ for files, ! to run a command.')}
          className={cx('block max-h-48 min-h-9 w-full resize-none rounded-[var(--radius)] border border-line-control bg-bg px-2.5 py-1.5 leading-5 text-ink [field-sizing:content] placeholder:text-ink-muted focus:border-accent focus:outline-none', shell && 'border-accent font-mono')}
        />
        <SlashMenu menu={menu} agent={agentName} />
        <FileMenu menu={fileMenu} />
      </div>
      )
  );

  const actions = (
    <>
          {/* WA-04: while a turn runs the actions are icon buttons, so the message box keeps its room on the one row.
              Their full wording is their accessible name and their tooltip. */}
          {reasoning ? (
            <Tooltip label="Cancel reasoning">
              <Button size="icon" variant="ghost" aria-label="Cancel reasoning" onClick={() => void attempt(() => host.call('sessions.cancel', { sessionId: session.id }))}>
                <CircleStop className="size-4" aria-hidden="true" />
              </Button>
            </Tooltip>
          ) : null}
          {busy ? (
            <>
              <Tooltip label="Cancel turn" shortcut={shortcut('session.cancel').label}>
                <Button
                  size="icon"
                  variant="ghost"
                  onClick={() => void attempt(() => host.call('sessions.cancel', { sessionId: session.id }))}
                  aria-label="Cancel turn"
                  aria-keyshortcuts={shortcut('session.cancel').aria}
                >
                  <CircleStop className="size-4" aria-hidden="true" />
                </Button>
              </Tooltip>
              <Tooltip label="Interrupt and send" description={method !== 'io' ? 'Cancels the turn and sends your words as written, without reasoning first.' : 'Cancels the turn and sends your message at once.'}>
                <Button size="icon" onClick={() => void send('interrupt')} disabled={empty} aria-label={`Interrupt and send to ${targetName}`}>
                  <Zap className="size-4" aria-hidden="true" />
                </Button>
              </Tooltip>
              <Tooltip label="Queue message" description="Sent when the turn ends." shortcut={shortcut(board ? 'composer.send-board' : 'composer.send').label}>
                <Button
                  size="icon"
                  variant="primary"
                  onClick={() => void send('send')}
                  disabled={empty || waitForReasoning}
                  aria-label={`Queue message for ${targetName}`}
                  aria-keyshortcuts={shortcut(board ? 'composer.send-board' : 'composer.send').aria}
                >
                  <ListPlus className="size-4" aria-hidden="true" />
                </Button>
              </Tooltip>
            </>
          ) : (
            <Tooltip label={waitForReasoning
                  ? 'Wait for reasoning to finish, or cancel it'
                  : board
                    ? `Send the selected boxes (${shortcut('composer.send-board').label})`
                    : `Send (${shortcut('composer.send').label})`}><Button
              size="dense"
              variant="primary"
              onClick={() => void send('send')}
              disabled={empty || waitForReasoning}
              aria-label={`Send to ${targetName}`}
              aria-keyshortcuts={shortcut(board ? 'composer.send-board' : 'composer.send').aria}
              icon={<SendHorizontal className="size-4" aria-hidden="true" />}
            >
              Send
            </Button></Tooltip>
          )}
    </>
  );

  if (ended) {
    return (
      <div className="flex flex-wrap items-center gap-2 border-t border-accent/25 px-4 py-2 text-ink-muted first:border-t-0">
        This session has {session.state === 'landed' ? 'landed' : 'been discarded'}. Its history stays here, read-only.
        {/* SR-12: an ended session can still be asked aside, from its last checkpoint. */}
        <span className="ml-auto flex items-center gap-2">
          <AsideButton session={session} />
          <FoldToggle area="footer" />
        </span>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5 border-t border-accent/25 px-4 py-2 first:border-t-0" data-testid="composer" data-folded={open ? undefined : 'true'}>
      <div className="flex flex-wrap items-center gap-2" hidden={!open}>
        <ComposerTarget session={session} htmlFor={board ? undefined : boxId} />
        <div role="radiogroup" aria-label="Prompt style" className="ml-auto flex gap-0.5 rounded-[var(--radius)] border border-line bg-surface-sunken p-0.5">
          {(
            [
              ['chat', 'Chat', MessageSquareText],
              ['board', 'Board', LayoutGrid],
            ] as const
          ).map(([mode, name, Icon]) => (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={composer.mode === mode}
              onClick={() => updateComposer(session.id, (s) => ({ ...s, mode }))}
              className={cx(
                'flex min-h-7 items-center gap-1.5 rounded-[var(--radius-small)] px-2.5 text-[12px]',
                composer.mode === mode ? 'bg-accent-tint font-semibold text-ink' : 'text-ink-muted hover:text-ink',
              )}
            >
              <Icon className="size-3.5" aria-hidden="true" />
              {name}
            </button>
          ))}
        </div>
      </div>
      {attachments.length ? (
        <div className="flex flex-wrap gap-1.5" aria-label="Attachments">
          {attachments.map((a, i) => (
            <span key={i} className="inline-flex items-center gap-1.5 rounded-[var(--radius-small)] border border-accent bg-accent-tint px-2 py-0.5 text-[12px] text-accent-soft">
              {a.type === 'image' ? <img src={`data:${a.mimeType};base64,${a.data}`} alt="" className="-ml-1 size-6 rounded-[var(--radius-small)] object-cover" /> : null}
              {a.type === 'resource' ? a.name : a.type === 'image' ? 'Picture' : 'Text'}
              <button type="button" aria-label={`Remove ${a.type === 'resource' ? a.name : 'attachment'}`} onClick={() => detach(session.id, i)} className="min-h-6 min-w-6 rounded-full hover:bg-surface">
                ×
              </button>
            </span>
          ))}
        </div>
      ) : null}
      {guard.pending ? (
        <SendConfirm session={session} name={targetName} mode={guard.pending.mode} reason={guard.pending.reason} focus={board} onConfirm={confirmSend} onCancel={cancelSend} />
      ) : null}
      {/* WA-04: the message box, Send and the fold button share one row, open or folded. The box is one line high, like
          the buttons, and grows with what is typed (up to 12 rows), so it never starts a row above them. A taller box (a narrow tab wraps its words) keeps them at its middle;
          beside the board, which can fill the panel, they stay at the bottom. */}
      <div className={cx('flex gap-2', board ? 'items-end' : 'items-center')} data-testid="composer-row">
        {/* Never narrower than this, whatever sits beside it. */}
        <div className="min-w-48 flex-1">{input}</div>
        <div className="flex shrink-0 items-center gap-2">
          {actions}
          <FoldToggle area="footer" />
        </div>
      </div>
      {/* The agent's suggestion sits under the row, not inside it, so it never pushes Send and the fold button down. */}
      {!board && suggestion ? <PromptSuggestionHint id={`suggestion-${session.id}${suffix}`} suggestion={suggestion} onUse={() => takeSuggestion(suggestion)} /> : null}
      {shell ? (
        <p className="m-0 flex items-center gap-1.5 text-[12px] text-ink-muted" role="status">
          <SquareTerminal className="size-3.5 text-accent" aria-hidden="true" />
          Runs in this session&apos;s terminal. The agent does not see it.
        </p>
      ) : null}
      {board ? null : <CommandInputHint id={`command-hint-${session.id}${suffix}`} text={text} commands={offered.commands} />}
      {/* Hidden, not removed: the Ask aside key works while the area is folded. */}
      <div className="flex flex-wrap items-center gap-2" hidden={!open}>
        <Button size="dense" onClick={() => setPicker(true)} disabled={!session.worktreePath} icon={<Paperclip className="size-4" aria-hidden="true" />}>
          Attach file
        </Button>
        {view?.modes.length ? (
          <>
            <label htmlFor={`mode-${session.id}${suffix}`} className="sr-only">
              Mode
            </label>
            <select
              id={`mode-${session.id}${suffix}`}
              value={view.modeId ?? ''}
              onChange={(e) => void attempt(() => host.call('sessions.setMode', { sessionId: session.id, modeId: e.target.value }))}
              className="min-h-9 rounded-[var(--radius)] border border-line bg-surface px-3 text-ink"
            >
              {view.modes.map((m) => (
                <option key={m.id} value={m.id}>
                  Mode: {m.name}
                </option>
              ))}
            </select>
          </>
        ) : (
          <span className="text-[12px] text-ink-muted">Modes: not supported</span>
        )}
        <AgentSettings session={session} />
        {board ? null : (
          <CommandBrowser
            commands={offered.commands}
            recent={offered.recent}
            source={offered.source}
            agent={agentName}
            onInsert={insertCommand}
            onSend={(command) => {
              const value = `/${command.name}`;
              parked.current = text.trim() === value ? '' : text;
              guard.noteDraft(text, value);
              setText(value);
              usedCommand(session.agentId, command.name);
              setSendQueued(true);
            }}
          />
        )}
        {/* SR-11: a limit another session of this agent reported; this session's own limit is its card. */}
        {view?.quota.reached ? null : <AgentQuotaLine agentId={session.agentId} />}
        <div className="ml-auto flex flex-wrap gap-2">
          <AsideButton session={session} />
        </div>
      </div>
      {picker && session.worktreePath ? (
        <AttachPicker
          sessionId={session.id}
          root={session.worktreePath}
          onClose={() => setPicker(false)}
          onPick={(rel, fromCheckout) => {
            setPicker(false);
            void attachFile(rel, fromCheckout);
          }}
          onOutside={(files) => {
            setPicker(false);
            attachOutside(files);
          }}
        />
      ) : null}
    </div>
  );
}

export function SessionView() {
  // PL-14: a pinned panel shows its own session; the others follow the selection.
  const session = usePanelSession();
  const set = useStore((s) => s.set);
  const hasWorkspace = useStore((s) => !!s.workspaceId);
  const severalTabs = useSessionTabs((t) => t.ids.length > 1);
  const currentTab = useIsCurrentTab();
  const memoSession = useMemo(() => session, [session]);
  const footerOpen = useSessionFold((s) => s.open.footer);
  // A turn finishing in a session on screen makes no notice: the user is looking at it.
  const mainRef = useRef<HTMLElement>(null);
  useViewing(memoSession?.id ?? '', mainRef);
  if (!memoSession) {
    return (
      <EmptyState icon={<MessagesSquare className="size-5" />}
        title={hasWorkspace ? (severalTabs ? 'No session in this tab' : 'No session selected') : 'Open a repository to begin'}
        body={hasWorkspace && severalTabs ? (currentTab ? 'Choose one in the Sessions list, or start a new one.' : 'Make this tab current, then choose one in the Sessions list.') : hasWorkspace ? 'A session is one conversation with one agent in its own Git worktree.' : 'Open any folder, or make a new one. Each session gets its own Git worktree, so your checkout is never touched.'}
        action={hasWorkspace ? <Button icon={<Plus className="size-4" aria-hidden="true" />} variant="primary" onClick={() => set({ newSession: {} })}>New session</Button> : <OpenRepositoryButton />}
      />
    );
  }
  return (
    <div className="relative h-full min-w-0">
    <main ref={mainRef} className="flex h-full min-w-0 flex-col overflow-y-auto" aria-label="Session">
      <SessionHeader session={memoSession} />
      {/* WA-12: the sub-agent pane opens beside the timeline, inside the session. */}
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <PlanPanel sessionId={memoSession.id} />
          <Timeline key={`timeline-${memoSession.id}`} sessionId={memoSession.id} />
          <PendingApprovals key={memoSession.id} sessionId={memoSession.id} />
          {/* The user's side (what runs now, asides, the composer) wears the header's violet edge and tint, so the
              agent's timeline reads apart from it. */}
          <div className="flex shrink-0 flex-col border-t border-l-[3px] border-t-accent/40 border-l-accent bg-accent-tint" data-testid="session-footer">
            {footerOpen ? (
              <>
                <NowStrip session={memoSession} />
              </>
            ) : null}
            {/* Opened with its key too, so folding never hides a question being written. */}
            {currentTab ? <AsideBox session={memoSession} /> : null}
            <Composer session={memoSession} />
          </div>
        </div>
        <SessionSidePanes session={memoSession} />
        <AsidePane session={memoSession} />
      </div>
    </main>
    <WorkingLight session={memoSession} />
    </div>
  );
}
