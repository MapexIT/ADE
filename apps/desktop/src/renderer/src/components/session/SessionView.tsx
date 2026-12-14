import { ArrowRightLeft, CircleStop, Columns2, ExternalLink, KeyRound, LayoutGrid, ListPlus, LoaderCircle, MessageSquareText, MessagesSquare, Paperclip, Plus, ReceiptText, Repeat2, ScrollText, SendHorizontal, Shield, ShieldCheck, ShieldOff, Zap } from 'lucide-react';
import { OpenRepositoryButton } from '../OpenRepositoryButton.tsx';
import { Badge, Button, cx, EmptyState, SectionLabel } from '@ade/ui';
import type { PromptBlock, Session } from '@ade/contracts';
import { intensity, isBusy, isLive, loopTitle, STATE_LABELS } from '@ade/session-core';
import { ActivityWave } from '../observe/Teams.tsx';
import { useTick } from '../../lib/teams.ts';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useId, useMemo, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from 'react';
import { host } from '../../lib/bridge.ts';
import { PendingApprovals } from './PendingApprovals.tsx';
import { Tooltip } from '../Tooltip.tsx';
import { agentLabel, attachmentText, elapsed, fileUri, joinPath, profileLabel, SANDBOX_LABELS, textPrompt } from '../../lib/format.ts';
import { attempt, useStore, EMPTY } from '../../lib/store.ts';
import { shortcut } from '../../lib/shortcuts.ts';
import { agentUiCommand } from '../../lib/agent-ui.ts';
import { useTerminals } from '../../lib/terminals.ts';
import { useReceipts } from '../../lib/receipts.ts';
import { sendChecked } from '../../lib/guards.ts';
import { FilePicker } from '../FilePicker.tsx';
import { defaultComposer, useComposer } from '../../lib/composer.ts';
import { boardPrompt } from '../../lib/prompt-board.ts';
import { PromptBoard } from './PromptBoard.tsx';
import { ReasoningPicker } from './ReasoningPicker.tsx';
import { QueuedMessages, TimelineRow } from './TimelineItems.tsx';
import { finalAnswers } from '../../lib/final-answer.ts';
import { tailGrowth } from '../../lib/timeline-follow.ts';
import { FenceChip } from './FenceChip.tsx';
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
import { ComposerTarget, SendConfirm, useSendGuard } from './ComposerGuard.tsx';
import { SessionLabel } from '../SessionMark.tsx';
import { useSessionIdentity } from '../../lib/session-identity.ts';
// SR-12
import { AsideButton } from './AsideButton.tsx';
import { AsideBox, AsidePane, AsidesToggle } from './AsidePane.tsx';
import { ReplyFormatToggle } from './ReplyText.tsx';
import { AutoAnswersToggle } from './AutoAnswers.tsx';
import { HeaderAction } from './HeaderAction.tsx';
import { FoldToggle, HeaderIndicators } from './SessionFold.tsx';
import { useSessionFold } from '../../lib/session-fold.ts';
import { PromptSuggestionHint } from './PromptSuggestion.tsx';
import { offeredSuggestion } from '../../lib/prompt-suggestion.ts';
import { usePanelSession } from '../../lib/panel-session.ts';
import { useSuggestionsEnabled } from '../../lib/suggestion-setting.ts';
import { inputHintText, useAgentCommands, withCommand, useKnownCommands } from '../../lib/agent-commands.ts';
import { CommandBrowser, CommandInputHint, SlashMenu, useSlashMenu } from './CommandPicker.tsx';

function stateTone(s: Session['state']) {
  return s === 'waiting-on-user' || s === 'interrupted' ? 'attention' : s === 'working' || s === 'starting' ? 'accent' : s === 'ready' ? 'ok' : 'neutral';
}

/** WA-04: state, agent and version, branch, sandbox badge, elapsed time, usage or "not reported". */
export function SessionHeader({ session }: { session: Session }) {
  const view = useStore((s) => s.views[session.id]);
  const agent = useStore((s) => s.agents.find((a) => a.id === session.agentId));
  const loop = useStore((s) => s.activity[session.id]?.loop ?? null);
  const { open: receiptOpen } = useReceipts(session.id);
  const set = useStore((s) => s.set);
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
  return (
    // The same violet edge and tint as the session's selected card in the Sessions list, so the two read as one.
    // Two tight rows: who and what state with the actions (icons with tooltips), then the facts as small chips.
    <div data-testid="session-header" className="flex items-start gap-2 border-b border-l-[3px] border-b-accent/40 border-l-accent bg-accent-tint px-3 py-1.5">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        {/* PL-11: the session's mark and name, the same as in the Sessions list and the composer. */}
        <h1 className="m-0 flex min-w-0 text-[13px] font-semibold" data-testid="session-header-name">
          <SessionLabel session={session} size="md" />
        </h1>
        <Badge tone={stateTone(session.state)} className="font-semibold">
          {STATE_LABELS[session.state]}
        </Badge>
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
          Turn {Math.max(1, view?.turnCount ?? 0)} · {elapsed(session.createdAt, session.endedAt)} · {usageText}
        </span>
        <div className="flex shrink-0 items-center gap-0.5" aria-label="Session actions" role="group">
          {session.compareGroup ? (
            <HeaderAction label="Compare" description="Compare this session with the others started from the same prompt" onClick={() => set({ compareGroup: session.compareGroup })} icon={<Columns2 className="size-4" aria-hidden="true" />} />
          ) : null}
          <HeaderAction
            label="Hand off"
            description={isLive(session.state) ? 'Wait for the turn to finish' : 'Continue this work with another agent'}
            disabled={ended || isLive(session.state)}
            onClick={() => set({ handOffSessionId: session.id })}
            icon={<ArrowRightLeft className="size-4" aria-hidden="true" />}
          />
          <IdentityPicker session={session} />
          <SubagentsToggle session={session} />
          <AsidesToggle session={session} />
          <OpenInAgentUi session={session} ended={ended} />
          <ReplyFormatToggle />
          <HeaderAction label="Protocol" description="Every ACP message between ADE and the agent" onClick={() => set({ protocolSessionId: session.id })} icon={<ScrollText className="size-4" aria-hidden="true" />} />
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
      <div id={`session-header-facts-${session.id}`} hidden={!open} className="flex flex-wrap items-center gap-x-1 gap-y-2 [&_button]:relative [&_button]:min-h-6 [&_button]:py-0 [&_button]:before:absolute [&_button]:before:inset-x-0 [&_button]:before:-inset-y-1 [&_button]:before:content-['']">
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
        <FenceChip session={session} />
        <ContextChip session={session} />
        <UsageReadout agentId={session.agentId} />
        <StaleChip session={session} />
        <DriftChip session={session} />
        <QuotaChip session={session} />
        <AcceptanceChip session={session} />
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
        {session.workItemRef ? <Badge tone="accent">{session.workItemRef}</Badge> : null}
      </div>
      </div>
      {/* WA-04: always in the top right corner, open or folded. */}
      <FoldToggle area="header" controls={`session-header-facts-${session.id}`} />
    </div>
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

/** SR-08: continue the conversation in the agent's own terminal UI. ADE's connection stops first. */
function OpenInAgentUi({ session, ended }: { session: Session; ended: boolean }) {
  const agent = useStore((s) => s.agents.find((a) => a.id === session.agentId));
  const ask = useStore((s) => s.ask);
  const set = useStore((s) => s.set);
  const createTerminal = useTerminals((t) => t.create);
  const ui = agentUiCommand(session.agentId, session.agentSessionId);
  if (!ui || !agent?.path || ended || !session.worktreePath) return null;
  const wsl = session.containment === 'wsl';
  return (
    <HeaderAction
      icon={<ExternalLink className="size-4" aria-hidden="true" />}
      label={`Open in ${agent.label}`}
      description={wsl ? 'This session runs inside WSL; open the agent from a WSL shell.' : isLive(session.state) ? 'Wait for the turn to finish' : "Continue this conversation in the agent's own terminal UI"}
      disabled={wsl || isLive(session.state)}
      onClick={() =>
        ask({
          title: `Open in ${agent.label}'s own UI?`,
          body: `${ui.resumes ? `${agent.label} resumes this conversation` : `${agent.label} cannot resume this conversation from ADE, so its UI starts a new one`} in the session worktree. ADE stops its own connection first; sending a message here later reconnects.${session.containment !== 'none' ? " The agent's own UI runs outside ADE's sandbox." : ''}`,
          confirmLabel: 'Open',
          onConfirm: () =>
            void attempt(async () => {
              await host.call('sessions.detach', { sessionId: session.id });
              await createTerminal({ kind: 'agent-ui', cwd: session.worktreePath!, sessionId: session.id, command: ui.command, title: `${agent.label} UI`, agentId: session.agentId });
              set({ tab: 'terminals' });
              return true;
            }),
        })
      }
    />
  );
}

/** WA-03: the agent's plan, live. Hidden when no plan was sent. */
function PlanPanel({ sessionId }: { sessionId: string }) {
  const plan = useStore((s) => s.views[sessionId]?.plan ?? EMPTY);
  if (!plan.length) return null;
  return (
    <section aria-label="Plan" className="mx-4 mt-3 flex max-h-32 shrink-0 flex-col gap-1.5 overflow-auto rounded-[var(--radius-card)] border border-line bg-surface p-3">
      <SectionLabel>Plan</SectionLabel>
      {plan.map((p, i) => (
        <div key={i} className={cx(p.status === 'completed' && 'text-ink-muted line-through', p.status === 'in_progress' && 'font-semibold')}>
          {p.content}
          {p.status === 'in_progress' ? ' · in progress' : p.status === 'completed' ? ' · done' : ''}
        </div>
      ))}
    </section>
  );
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
  // WA-17: each ended turn's final answer is set apart with a copy button.
  const finals = useMemo(() => finalAnswers(items), [items]);
  const parentRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 64,
    overscan: 8,
    getItemKey: (i) => items[i]?.key ?? i,
  });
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
  useEffect(() => {
    if (stick.current && items.length) virtualizer.scrollToIndex(items.length - 1, { align: 'end' });
  }, [items.length, growth, virtualizer]);
  // RV-17: Open in timeline scrolls to a tool call and marks it for a moment.
  const focus = useStore((s) => s.timelineFocus);
  const [marked, setMarked] = useState<string | null>(null);
  useEffect(() => {
    if (!focus || focus.sessionId !== sessionId) return;
    const index = items.findIndex((i) => i.key === focus.key);
    if (index < 0) return;
    stick.current = false;
    useStepsUi.getState().setFollowing(sessionId, false);
    virtualizer.scrollToIndex(index, { align: 'center' });
    setMarked(focus.key);
    const timer = setTimeout(() => setMarked(null), 2400);
    return () => clearTimeout(timer);
    // Only a new request scrolls; items arriving later do not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.seq, sessionId]);
  // WA-14: Follow in the Now strip scrolls to the newest item and sticks there again.
  const followRequest = useStepsUi((u) => (u.followRequest?.sessionId === sessionId ? u.followRequest.seq : null));
  useEffect(() => {
    if (followRequest === null) return;
    stick.current = true;
    setMarked(null);
    if (items.length) virtualizer.scrollToIndex(items.length - 1, { align: 'end' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [followRequest]);

  if (!items.length) {
    // SR-02: a message waiting while the session starts (or waits for a free slot) shows, and can be edited or
    // removed, before anything else arrived.
    return (
      <div className="flex-1 overflow-auto px-4">
        <EmptyState
          icon={<LoaderCircle className="size-5" />}
          title={waitingForSlot ? 'Waiting for a free slot' : 'Waiting for the agent'}
          body={waitingForSlot ? 'This session starts when another one finishes. Messages, tool calls and approvals appear here.' : 'The worktree is being prepared. Messages, tool calls and approvals appear here.'}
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
      className="min-h-40 flex-1 overflow-auto px-4"
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        useStepsUi.getState().setFollowing(sessionId, stick.current);
      }}
    >
      <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
        {virtualizer.getVirtualItems().map((v) => (
          <div
            key={v.key}
            data-index={v.index}
            ref={virtualizer.measureElement}
            data-marked={marked === items[v.index]?.key || undefined}
            className={cx('absolute left-0 w-full py-1.5', marked === items[v.index]?.key && 'ade-timeline-mark')}
            style={{ transform: `translateY(${v.start}px)` }}
          >
            <TimelineEntry fresh={!seenKeys.has(String(v.key))}>
              <TimelineRow item={items[v.index]!} sessionId={sessionId} final={finals.get(items[v.index]!.key)} />
            </TimelineEntry>
          </div>
        ))}
      </div>
      <div className="pb-3">
        <QueuedMessages sessionId={sessionId} />
      </div>
    </div>
  );
}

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
  const [text, setText] = useState('');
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
      const box = document.getElementById(`composer-${session.id}`);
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
  const menu = useSlashMenu({ commands: board ? [] : offered.commands, recent: offered.recent, text, onPick: insertCommand });
  // "Send" in the Commands browser puts the command in the box and sends it through the usual path (guards included).
  const [sendQueued, setSendQueued] = useState(false);
  // ST-11: the agent's suggested next prompt, offered while the chat box is empty.
  const suggestionsOn = useSuggestionsEnabled();
  const suggestion = board || !suggestionsOn ? null : offeredSuggestion(view?.promptSuggestions, text);
  const takeSuggestion = (value: string) => {
    guard.noteDraft(text, value);
    setText(value);
    requestAnimationFrame(() => {
      const box = document.getElementById(`composer-${session.id}`);
      if (box instanceof HTMLTextAreaElement) {
        box.focus();
        box.setSelectionRange(value.length, value.length);
      }
    });
  };
  // PL-11: the composer always names its target, and asks first right after a switch.
  const targetName = useSessionIdentity(session.id)?.name ?? session.title;
  const guard = useSendGuard(session);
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
    if (!pending || pending.sessionId !== session.id) return;
    useStore.getState().set({ composerDraft: null });
    setText(pending.text);
    noteDraft('', pending.text);
    if (useComposer.getState().states[session.id]?.mode === 'board') updateComposer(session.id, (s) => ({ ...s, mode: 'chat' }));
    requestAnimationFrame(() => {
      const box = document.getElementById(`composer-${session.id}`);
      if (box instanceof HTMLTextAreaElement) {
        box.focus();
        box.setSelectionRange(box.value.length, box.value.length);
      }
    });
  }, [composerDraft, session.id, updateComposer, noteDraft]);

  const send = async (mode: 'send' | 'interrupt', confirmed = false) => {
    const content: PromptBlock[] = textPrompt(draft, attachments);
    if (!content.length) return;
    if (!confirmed && !guard.check(mode)) return;
    const all = content.map((b) => ('text' in b ? b.text : '')).join('\n');
    sendChecked(all, async () => {
      // Interrupting sends the words as written: reasoning first would leave the agent idle meanwhile.
      const ok = await attempt<unknown>(() =>
        mode === 'interrupt'
          ? host.call('sessions.interrupt', { sessionId: session.id, content })
          : method === 'io'
            ? host.call('sessions.prompt', { sessionId: session.id, content })
            : host.call('sessions.promptReasoned', { sessionId: session.id, content, settings: composer.reasoning }),
      );
      if (ok) {
        // The board stays as it is so it can be reused; the chat box is cleared, unless something new was typed in
        // it while the message was on its way. Only the attachments that went with it are removed.
        if (!board) setText((now) => (now === draft ? '' : now));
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
      guard.cancel();
      return;
    }
    // ST-04: while the command menu is open, arrows, Enter, Tab and Escape are its keys.
    if (menu.keyDown(e)) return;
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
          id={`composer-${session.id}`}
          rows={1}
          value={text}
          aria-label={`${label} in ${targetName}`}
          onChange={(e) => {
            guard.noteDraft(text, e.target.value);
            setText(e.target.value);
          }}
          onKeyDown={onKey}
          {...menu.inputProps}
          aria-describedby={[suggestion ? `suggestion-${session.id}` : '', inputHintText(text, offered.commands) ? `command-hint-${session.id}` : ''].filter(Boolean).join(' ') || undefined}
          placeholder={suggestion ?? (busy ? 'Type a follow-up. It is queued until the turn ends.' : 'Ask for a change, or type / for commands.')}
          className="block max-h-48 min-h-9 w-full resize-none rounded-[var(--radius)] border border-line-control bg-bg px-2.5 py-1.5 leading-5 text-ink [field-sizing:content] placeholder:text-ink-muted focus:border-accent focus:outline-none"
        />
        <SlashMenu menu={menu} agent={agentName} />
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
        <ComposerTarget session={session} htmlFor={board ? undefined : `composer-${session.id}`} />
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
              {a.type === 'resource' ? a.name : a.type === 'image' ? 'Image' : 'Text'}
              <button type="button" aria-label={`Remove ${a.type === 'resource' ? a.name : 'attachment'}`} onClick={() => detach(session.id, i)} className="min-h-6 min-w-6 rounded-full hover:bg-surface">
                ×
              </button>
            </span>
          ))}
        </div>
      ) : null}
      {guard.pending ? (
        <SendConfirm session={session} name={targetName} mode={guard.pending.mode} reason={guard.pending.reason} focus={board} onConfirm={confirmSend} onCancel={guard.cancel} />
      ) : null}
      {/* WA-04: the message box, Send and the fold button share one row, open or folded. The box is one line high, like
          the buttons, and grows with what is typed (up to 12 rows), so it never starts a row above them. */}
      <div className="flex items-end gap-2" data-testid="composer-row">
        {/* Never narrower than this, whatever sits beside it. */}
        <div className="min-w-48 flex-1">{input}</div>
        <div className="flex shrink-0 items-center gap-2">
          {actions}
          <FoldToggle area="footer" />
        </div>
      </div>
      {/* The agent's suggestion sits under the row, not inside it, so it never pushes Send and the fold button down. */}
      {!board && suggestion ? <PromptSuggestionHint id={`suggestion-${session.id}`} suggestion={suggestion} onUse={() => takeSuggestion(suggestion)} /> : null}
      {board ? null : <CommandInputHint id={`command-hint-${session.id}`} text={text} commands={offered.commands} />}
      {open ? (
      <div className="flex flex-wrap items-center gap-2">
        <Button size="dense" onClick={() => setPicker(true)} disabled={!session.worktreePath} icon={<Paperclip className="size-4" aria-hidden="true" />}>
          Attach file
        </Button>
        {view?.modes.length ? (
          <>
            <label htmlFor={`mode-${session.id}`} className="sr-only">
              Mode
            </label>
            <select
              id={`mode-${session.id}`}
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
        <ReasoningPicker sessionId={session.id} agent={agentLabel(session.agentId)} />
        {board ? null : (
          <CommandBrowser
            commands={offered.commands}
            recent={offered.recent}
            source={offered.source}
            agent={agentName}
            onInsert={insertCommand}
            onSend={(command) => {
              const value = `/${command.name}`;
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
      ) : null}
      {picker && session.worktreePath ? (
        <FilePicker
          root={session.worktreePath}
          onClose={() => setPicker(false)}
          onPick={async (rel) => {
            const path = joinPath(session.worktreePath!, rel);
            const file = await attempt(() => host.call('files.read', { path }));
            // The file's real place in the worktree, not `file:///<relative path>` (which named a file at the root).
            if (file) attach(session.id, attachmentText(rel, file.content, fileUri(path)));
            setPicker(false);
          }}
        />
      ) : null}
    </div>
  );
}

/** WA-08: the header's activity wave, in its own component so its ticks do not re-render the timeline. */
function SessionWave({ session }: { session: Session }) {
  const now = useTick(500);
  const activity = useStore((s) => s.activity[session.id]);
  // Reasoning agents work for the session before its turn starts (GN-01), so they move the wave too.
  const reasoning = useStore((s) => !!s.views[session.id]?.reasoningRunId);
  const busy = session.state === 'working' && !!activity && isBusy(activity.phase);
  const level = busy && activity ? Math.max(0.12, intensity(activity.times, now)) : reasoning ? 0.6 : 0;
  return <ActivityWave active={busy || reasoning} level={level} />;
}

export function SessionView() {
  // PL-14: a pinned panel shows its own session; the others follow the selection.
  const session = usePanelSession();
  const set = useStore((s) => s.set);
  const hasWorkspace = useStore((s) => !!s.workspaceId);
  const memoSession = useMemo(() => session, [session]);
  const footerOpen = useSessionFold((s) => s.open.footer);
  if (!memoSession) {
    return (
      <EmptyState icon={<MessagesSquare className="size-5" />}
        title={hasWorkspace ? 'No session selected' : 'Open a repository to begin'}
        body={hasWorkspace ? 'A session is one conversation with one agent in its own Git worktree.' : 'ADE works on Git repositories. Each session gets its own worktree, so your checkout is never touched.'}
        action={hasWorkspace ? <Button icon={<Plus className="size-4" aria-hidden="true" />} variant="primary" onClick={() => set({ newSession: {} })}>New session</Button> : <OpenRepositoryButton />}
      />
    );
  }
  return (
    <main className="flex h-full min-w-0 flex-col overflow-y-auto" aria-label="Session">
      <SessionHeader session={memoSession} />
      <SessionWave session={memoSession} />
      {/* WA-12: the sub-agent pane opens beside the timeline, inside the session. */}
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <PlanPanel sessionId={memoSession.id} />
          <Timeline sessionId={memoSession.id} />
          <PendingApprovals key={memoSession.id} sessionId={memoSession.id} />
          {/* The user's side (what runs now, asides, the composer) wears the header's violet edge and tint, so the
              agent's timeline reads apart from it. */}
          <div className="flex shrink-0 flex-col border-t border-l-[3px] border-t-accent/40 border-l-accent bg-accent-tint" data-testid="session-footer">
            {footerOpen ? (
              <>
                <NowStrip session={memoSession} />
                <AsideBox session={memoSession} />
              </>
            ) : null}
            <Composer session={memoSession} />
          </div>
        </div>
        <SessionSidePanes session={memoSession} />
        <AsidePane session={memoSession} />
      </div>
    </main>
  );
}
