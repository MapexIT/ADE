import { ArrowLeftRight, Ban, Bot, Brain, Check, CheckCheck, CornerDownLeft, FilePen, FileText, Globe, MessageSquareX, MoveRight, Pencil, Save, Search, Send, SquareTerminal, Trash2, Wrench, X, type LucideIcon } from 'lucide-react';
import { QuestionCard } from './QuestionCard.tsx';
import { Badge, Button, cx } from '@ade/ui';
import type { PermissionOption, PromptBlock, ToolContent } from '@ade/contracts';
import { backgroundStatusText, type TimelineItem } from '@ade/session-core';
import { memo, useEffect, useId, useRef, useState } from 'react';
import { host } from '../../lib/bridge.ts';
import { agentLabel, promptPreview, TOOL_STATUS_LABELS } from '../../lib/format.ts';
import { confirmFullAccess } from '../../lib/full-access.ts';
import { useKept } from '../../lib/kept.ts';
import { attempt, useStore, EMPTY } from '../../lib/store.ts';
import { hintFor } from '../../lib/rule-advice.ts';
import { editedQueuedContent } from '../../lib/queued-edit.ts';
import { inlineDiffLines } from '../../lib/inline-diff.ts';
import { ScreenshotItem } from '../HistoryTools.tsx';
import { Tooltip } from '../Tooltip.tsx';
import { WaitingTime } from './WaitingTime.tsx';
import { RuleHint } from '../RuleAdvice.tsx';
import { LessonHintFor } from '../Lessons.tsx';
import { CommandItem } from './CommandItem.tsx';
import { LoopItem } from './LoopItem.tsx';
import { ReceiptItem } from './ReceiptItem.tsx';
import { FenceItem } from './FenceItem.tsx';
import { StaleItem } from './StaleItem.tsx';
// PL-12
import { DriftItem } from './DriftItem.tsx';
import { ReasoningItem } from './ReasoningItem.tsx';
import { CompactionItem, FreshStartDivider } from './ContextItem.tsx';
import { ErrorNotice, QuotaItem } from './QuotaItem.tsx';
import { ClaimItem, NoteFromLabel, NoteItem } from './CrosstalkItems.tsx';
import { SessionLabel } from '../SessionMark.tsx';
// WA-17
import { FinalAnswer } from './FinalAnswer.tsx';
import { InterimReply, ThoughtItem } from './InterimItems.tsx';
import type { FinalAnswerMark } from '../../lib/final-answer.ts';
// AP-13
import { PlanReviewCard } from './PlanReview.tsx';
import { isPlanItem } from '../../lib/plan-review.ts';

export const TOOL_KIND_LABELS: Record<string, string> = {
  read: 'Read',
  edit: 'Edit',
  delete: 'Delete',
  move: 'Move',
  search: 'Search',
  execute: 'Run',
  think: 'Think',
  fetch: 'Fetch',
  switch_mode: 'Switch mode',
  other: 'Tool',
};

/**
 * UI-R5: one glyph per tool kind, always beside its word, so a long trace can be scanned by shape. The same glyphs as
 * the Steps pane and the Activity stream.
 */
export const TOOL_KIND_ICONS: Record<string, LucideIcon> = {
  read: FileText,
  edit: FilePen,
  delete: Trash2,
  move: MoveRight,
  search: Search,
  execute: SquareTerminal,
  think: Brain,
  fetch: Globe,
  switch_mode: ArrowLeftRight,
  other: Wrench,
};

/** WA-02: an inline unified diff for edit tool calls. */
export function InlineDiff({ oldText, newText }: { oldText: string | null; newText: string }) {
  // Only what changed: the common prefix and suffix are trimmed, and each side is capped with the rest counted.
  const { removed, added, hidden } = inlineDiffLines(oldText, newText);
  return (
    <div className="overflow-x-auto rounded-[var(--radius-small)] border border-line font-mono text-[12px]">
      {removed.map((l, i) => (
        <div key={`r${i}`} className="bg-danger-tint px-2 py-px whitespace-pre text-danger">
          - {l}
        </div>
      ))}
      {added.map((l, i) => (
        <div key={`a${i}`} className="bg-accent-tint px-2 py-px whitespace-pre text-accent-soft">
          + {l}
        </div>
      ))}
      {hidden ? <div className="px-2 py-1 text-ink-muted">{hidden === 1 ? '1 more changed line' : `${hidden} more changed lines`} in the review view.</div> : null}
      {removed.length + added.length === 0 ? <div className="px-2 py-1 text-ink-muted">No textual change.</div> : null}
    </div>
  );
}

export function ToolContentView({ content }: { content: ToolContent }) {
  if (content.type === 'diff') return <InlineDiff oldText={content.oldText} newText={content.newText} />;
  if (content.type === 'terminal') return <div className="text-[12px] text-ink-muted">Output shows live in the command below.</div>;
  return <pre className="m-0 max-h-60 overflow-auto rounded-[var(--radius-small)] bg-surface-sunken p-2 font-mono text-[12px] whitespace-pre-wrap text-ink">{content.text}</pre>;
}

/** WA-01: an older item's content, on its way. */
export function Loading() {
  return <div className="text-[12px] text-ink-muted">Loading…</div>;
}

/** WA-12: a tool call that started a sub-agent opens it in the sub-agent pane. */
function SubagentLink({ sessionId, toolCallId }: { sessionId: string; toolCallId: string }) {
  const agent = useStore((s) => s.views[sessionId]?.subagents.byId[toolCallId]);
  const set = useStore((s) => s.set);
  if (!agent) return null;
  const steps = agent.steps.length;
  return (
    <div>
      <Button size="dense" variant="ghost" icon={<Bot className="size-4" aria-hidden="true" />} onClick={() => set({ subagents: { sessionId, source: 'session', cwd: null, selected: toolCallId } })}>
        Show sub-agent · {steps} {steps === 1 ? 'step' : 'steps'}
      </Button>
    </div>
  );
}

/** WA-12: a tool call that started a background task opens it in the background work pane. */
function TaskLink({ sessionId, toolCallId }: { sessionId: string; toolCallId: string }) {
  const task = useStore((s) => s.views[sessionId]?.background.byId[toolCallId]);
  const set = useStore((s) => s.set);
  if (!task) return null;
  return (
    <div>
      <Button size="dense" variant="ghost" icon={<SquareTerminal className="size-4" aria-hidden="true" />} onClick={() => set({ subagents: { sessionId, source: 'session', cwd: null, selected: `task:${toolCallId}` } })}>
        Show background task · {backgroundStatusText(task)}
      </Button>
    </div>
  );
}

/** WA-19: puts a sent message back in the box to edit and send again (Up in an empty box does the same). */
function PromptActions({ sessionId, content }: { sessionId: string; content: PromptBlock[] }) {
  const set = useStore((s) => s.set);
  const ended = useStore((s) => ['landed', 'discarded'].includes(s.sessions[sessionId]?.state ?? ''));
  const text = content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');
  if (ended || !text.trim()) return null;
  return (
    <span className="opacity-0 transition-opacity duration-[var(--motion)] group-hover:opacity-100 focus-within:opacity-100">
      <Tooltip label="Use again" description="Puts this message back in the box.">
        <Button size="icon" variant="ghost" aria-label="Use again" onClick={() => set({ composerDraft: { sessionId, text } })}>
          <CornerDownLeft className="size-4" aria-hidden="true" />
        </Button>
      </Tooltip>
    </span>
  );
}

/** WA-02 / AP-02 helpers. */
function statusTone(status: string) {
  return status === 'failed' ? 'danger' : status === 'completed' ? 'ok' : status === 'in_progress' ? 'accent' : 'neutral';
}

export function ApprovalCard({ item, sessionId }: { item: Extract<TimelineItem, { kind: 'permission' }>; sessionId: string }) {
  const session = useStore((s) => s.sessions[sessionId]);
  const workspaceId = session?.workspaceId ?? null;
  // AP-09: a rule suggestion under the user's own decision; never on a pending card.
  const suggestions = useStore((s) => (workspaceId ? s.ruleAdvice[workspaceId]?.suggestions : undefined));
  const [noteFor, setNoteFor] = useKept<PermissionOption | null>(`note-for:${item.requestId}`, () => null);
  const [note, setNote] = useKept(`note:${item.requestId}`, () => '');
  // The buttons are off while an answer is on its way, so a second press cannot answer (or queue a note) again.
  const [busy, setBusy] = useState(false);
  const noteId = useId();
  const pending = item.decision === null;
  const isQuestion = item.toolKind === 'think';
  // The Needs-you inbox carries when the request arrived (its id is the request id).
  const waitingSince = useStore((s) => (pending ? s.inbox.find((i) => i.id === item.requestId)?.createdAt : undefined));

  const answer = async (optionId: string | null, withNote?: string, fullAccess = false) => {
    setBusy(true);
    await attempt(() => host.call('sessions.answerPermission', { sessionId, requestId: item.requestId, optionId, ...(withNote ? { note: withNote } : {}), ...(fullAccess ? { fullAccess } : {}) }));
    setBusy(false);
  };

  if (!pending) {
    const chosen = item.decision?.outcome === 'selected' ? item.options.find((o) => o.optionId === (item.decision as { optionId: string }).optionId) : null;
    const hint = item.decidedBy === 'user' && workspaceId ? hintFor(item, suggestions) : null;
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-[var(--radius-card)] border border-line bg-surface px-3 py-2">
        <span className="font-semibold">{isQuestion ? 'Question' : 'Approval'}</span>
        <span className="min-w-0 truncate">{item.title}</span>
        <span className="ml-auto text-ink-muted">
          {chosen ? chosen.name : 'Cancelled'} · {item.decidedBy === 'user' ? 'by you' : item.decidedBy?.startsWith('profile:') ? `by the ${item.decidedBy.slice(8)} profile` : item.decidedBy?.startsWith('rule:') ? 'by a workspace rule' : item.decidedBy?.startsWith('sentinel:') ? 'by ADE: the Sentinel never merges or pushes' : 'automatically'}
        </span>
        {item.note ? <span className="w-full text-ink-muted">Note: {item.note}</span> : null}
        {hint && workspaceId ? <RuleHint workspaceId={workspaceId} suggestion={hint} /> : null}
        <LessonHintFor sessionId={sessionId} itemKey={item.key} />
      </div>
    );
  }

  const rejectOptions = item.options.filter((o) => o.kind.startsWith('reject'));
  // UI-R6: the one-time answers first (allow once is the primary), then the standing "always" answers after a gap, so
  // the broadest grant is never the easiest to hit.
  const onceOptions = item.options.filter((o) => !o.kind.endsWith('_always'));
  const alwaysOptions = item.options.filter((o) => o.kind.endsWith('_always'));
  const primaryId = (item.options.find((o) => o.kind === 'allow_once') ?? item.options.find((o) => o.kind.startsWith('allow')))?.optionId;
  const optionButton = (o: PermissionOption) => (
    <Button
      key={o.optionId}
      variant={o.optionId === primaryId ? 'primary' : 'secondary'}
      disabled={busy}
      onClick={() => confirmFullAccess(sessionId, item, o, (fullAccess) => void answer(o.optionId, undefined, fullAccess))}
      icon={<OptionIcon kind={o.kind} />}
    >
      {o.name}
    </Button>
  );
  return (
    <section aria-label={isQuestion ? 'Question from the agent' : 'Approval request'} className="flex flex-col gap-2.5 rounded-[var(--radius-card)] border-2 border-attention-line bg-attention-tint p-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {/* PL-11: which session asks, by its mark and name, so an approval is never given to the wrong one. */}
        <SessionLabel sessionId={sessionId} fallback="Session" className="min-w-0 text-[12px] text-ink-muted" nameClassName="font-semibold text-ink" />
        <WaitingTime since={waitingSince} className="ml-auto" />
      </div>
      {/* UI-R6: what exactly would run comes first, in full, so it is checked before the agent's sentence is read. */}
      {item.detail ? <div className="whitespace-pre-wrap break-all rounded-[var(--radius-small)] bg-surface-sunken px-2.5 py-2 font-mono text-[12px] text-ink">{item.detail}</div> : null}
      <div className="font-semibold text-attention">
        {session ? agentLabel(session.agentId) : 'The agent'} {isQuestion ? 'asks' : 'asks to'}: {item.title}
      </div>
      {!isQuestion && session?.worktreePath ? (
        <div className="text-ink-muted">
          Runs in {session.inPlace ? 'your checkout' : 'the session worktree'}. This session is {session.sandboxState === 'not-sandboxed' ? 'not sandboxed' : session.sandboxState === 'sandboxed' ? 'sandboxed' : 'commands sandboxed'}.
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {onceOptions.map(optionButton)}
        {rejectOptions[0] ? (
          <Button disabled={busy} onClick={() => setNoteFor(rejectOptions[0]!)} aria-expanded={!!noteFor} icon={<MessageSquareX className="size-4" aria-hidden="true" />}>
            Reject with a note
          </Button>
        ) : null}
        {alwaysOptions.length ? (
          <div role="group" aria-label="Standing answers" className="flex flex-wrap gap-2 border-l border-line-strong pl-3 sm:ml-2">
            {alwaysOptions.map(optionButton)}
          </div>
        ) : null}
      </div>
      {noteFor ? (
        <div className="flex flex-col gap-2">
          <label htmlFor={noteId} className="text-[12px] font-semibold text-ink-muted">
            Tell the agent what to do instead. It is sent when the turn ends.
          </label>
          <textarea
            id={noteId}
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="rounded-[var(--radius)] border border-line-control bg-bg p-2.5 text-ink focus:border-accent focus:outline-none"
          />
          <div className="flex gap-2">
            <Button icon={<MessageSquareX className="size-4" aria-hidden="true" />} variant="primary" disabled={busy} onClick={() => void answer(noteFor.optionId, note)}>
              Reject and send the note
            </Button>
            <Button variant="ghost" onClick={() => setNoteFor(null)}>
              Never mind
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

export const TimelineRow = memo(function TimelineRow({ item, sessionId, final }: { item: TimelineItem; sessionId: string; final?: FinalAnswerMark | undefined }) {
  switch (item.kind) {
    case 'user':
      return (
        <div className="group flex flex-col gap-2">
          {/* CO-16: a note another session's agent left, which the user delivered. */}
          {item.noteFrom ? <NoteFromLabel from={item.noteFrom} /> : null}
          <div className="flex items-start justify-end gap-1.5">
          <PromptActions sessionId={sessionId} content={item.content} />
          <div className="max-w-[75%] rounded-[var(--radius)] bg-accent-tint px-3 py-2.5 whitespace-pre-wrap">
            {item.content.map((b, i) =>
              b.type === 'text' ? (
                <span key={i}>{b.text}</span>
              ) : (
                <Badge key={i} tone="accent" className="mr-1">
                  {b.type === 'resource' ? b.name : 'Image'}
                </Badge>
              ),
            )}
          </div>
          </div>
          {/* ED-05: a lesson suggestion under the user's newest correction in this session. */}
          <LessonHintFor sessionId={sessionId} itemKey={item.key} />
        </div>
      );
    case 'agent-message':
      if (final) return <FinalAnswer mark={final} />;
      return <InterimReply text={item.text} />;
    case 'agent-thought':
      return <ThoughtItem text={item.text} streaming={!!item.streaming} elided={!!item.elided} />;
    case 'tool-call':
      return (
        <div className="flex flex-col gap-2 rounded-[var(--radius-card)] border border-line bg-surface px-3 py-2">
          <div className="flex flex-wrap items-center gap-2">
            {(() => {
              const KindIcon = TOOL_KIND_ICONS[item.toolKind] ?? Wrench;
              return <KindIcon className="size-4 shrink-0 text-ink-muted" aria-hidden="true" />;
            })()}
            <span className="font-semibold">{TOOL_KIND_LABELS[item.toolKind] ?? 'Tool'}</span>
            <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{item.locations[0] ?? item.title}</span>
            <Badge tone={statusTone(item.status)}>{TOOL_STATUS_LABELS[item.status]}</Badge>
          </div>
          {item.locations.length === 0 || item.title !== `${TOOL_KIND_LABELS[item.toolKind]} ${item.locations[0]}` ? <div className="text-ink-muted">{item.title}</div> : null}
          {item.elided ? <Loading /> : null}
          {item.content.map((c, i) => (
            <ToolContentView key={i} content={c} />
          ))}
          <SubagentLink sessionId={sessionId} toolCallId={item.toolCallId} />
          <TaskLink sessionId={sessionId} toolCallId={item.toolCallId} />
        </div>
      );
    case 'permission':
      // AP-13: a plan the agent asks to start work on is a review document; any other request is an approval card.
      return isPlanItem(item) ? <PlanReviewCard item={item} sessionId={sessionId} /> : <ApprovalCard item={item} sessionId={sessionId} />;
    case 'question':
      return <QuestionCard item={item} sessionId={sessionId} />;
    case 'turn':
      return (
        <div className="flex items-center gap-3 text-[12px] text-ink-muted" role="separator">
          <span className="h-px flex-1 bg-line" />
          Turn {item.index + 1}
          {item.stopReason ? ` · ${item.stopReason === 'end_turn' ? 'finished' : item.stopReason}` : ' · running'}
          <span className="h-px flex-1 bg-line" />
        </div>
      );
    case 'screenshot':
      return <ScreenshotItem url={item.url} file={item.file} />;
    case 'command':
      return <CommandItem item={item} sessionId={sessionId} />;
    case 'reasoning':
      return <ReasoningItem item={item} />;
    case 'loop':
      return <LoopItem item={item} sessionId={sessionId} />;
    case 'receipt':
      return <ReceiptItem item={item} sessionId={sessionId} />;
    case 'fence':
      return <FenceItem item={item} sessionId={sessionId} />;
    case 'stale':
      return <StaleItem item={item} sessionId={sessionId} />;
    case 'drift':
      return <DriftItem item={item} sessionId={sessionId} />;
    case 'context-compacted':
      return <CompactionItem item={item} sessionId={sessionId} />;
    case 'fresh-start':
      return <FreshStartDivider item={item} />;
    case 'quota':
      return <QuotaItem item={item} sessionId={sessionId} />;
    // CO-16
    case 'crosstalk-claim':
      return <ClaimItem item={item} />;
    case 'crosstalk-note':
      return <NoteItem item={item} />;
    case 'notice':
      // SR-11: an error notice offers "Mark as usage limit…" for a limit ADE did not recognise.
      if (item.level === 'error') return <ErrorNotice text={`Error: ${item.text}`} sessionId={sessionId} />;
      return (
        <div className={cx('rounded-[var(--radius)] border px-3 py-2 whitespace-pre-wrap', item.level === 'warning' ? 'border-attention-line text-attention' : 'border-line text-ink-muted')}>
          {item.level === 'warning' ? 'Warning: ' : ''}
          {item.text}
        </div>
      );
  }
});

export function QueuedMessages({ sessionId }: { sessionId: string }) {
  const queued = useStore((s) => s.queued[sessionId] ?? EMPTY);
  const held = useStore((s) => s.queueHeld[sessionId] ?? null);
  const state = useStore((s) => s.sessions[sessionId]?.state);
  // Nothing is running that would send it: the turn was cancelled, no slot is free, or it was left over.
  const resting = state === 'ready' || state === 'interrupted';
  // WA-14: it goes out by itself once the agent is there, so there is nothing to press.
  const connecting = useStore((s) => !!s.connecting[sessionId]);
  const words = connecting && held !== 'cancelled' ? 'Queued · sent when the agent is connected' : held === 'cancelled' && !resting ? 'Held · you cancelled the turn' : !resting ? 'Queued · sent when the turn ends' : held === 'slot' ? 'Queued · sent when an agent slot is free' : held === 'cancelled' ? 'Held · you cancelled the turn' : held === 'failed' ? 'Held · the turn before it failed' : 'Held · not sent yet';
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const before = useRef('');
  const [saving, setSaving] = useState(false);
  // The turn ended while the message was being edited: it went as it was, and what was typed goes to the message box.
  const gone = editing !== null && !queued.some((q) => q.id === editing);
  useEffect(() => {
    if (!gone || saving) return;
    setEditing(null);
    if (!draft.trim() || draft === before.current) return;
    useStore.getState().set({ composerDraft: { sessionId, text: draft } });
    useStore.getState().toast('The message was sent before you saved your change. Your text is in the message box.');
  }, [gone, saving, draft, sessionId]);
  if (!queued.length) return null;
  return (
    <div className="flex flex-col gap-2" aria-label="Queued messages">
      {queued.map((q) => (
        <div key={q.id} className="ml-auto flex max-w-[75%] flex-col gap-2 rounded-[var(--radius)] border border-dashed border-accent px-3 py-2">
          <span className="text-[12px] text-accent-soft">{words}</span>
          {editing === q.id ? (
            <>
              <label htmlFor={`q-${q.id}`} className="sr-only">
                Edit queued message
              </label>
              <textarea id={`q-${q.id}`} value={draft} onChange={(e) => setDraft(e.target.value)} rows={2} className="rounded-[var(--radius-small)] border border-line bg-bg p-2 text-ink" />
              <div className="flex gap-2">
                <Button icon={<Save className="size-4" aria-hidden="true" />}
                  size="dense"
                  variant="primary"
                  disabled={!draft.trim() || saving}
                  onClick={() => {
                    const content = editedQueuedContent(q.content, draft);
                    if (!content) return;
                    setSaving(true);
                    void attempt(() => host.call('sessions.editQueued', { sessionId, id: q.id, content }).then(() => true)).then((ok) => {
                      setSaving(false);
                      if (ok) setEditing(null); // otherwise it was sent already: the effect above keeps the text
                    });
                  }}
                >
                  Save
                </Button>
                <Button size="dense" variant="ghost" onClick={() => setEditing(null)}>
                  Cancel
                </Button>
              </div>
            </>
          ) : (
            <>
              <span className="whitespace-pre-wrap">{promptPreview(q.content)}</span>
              <div className="flex gap-2">
                <Button icon={<Pencil className="size-4" aria-hidden="true" />}
                  size="dense"
                  variant="ghost"
                  onClick={() => {
                    before.current = q.content.find((b) => b.type === 'text')?.text ?? '';
                    setDraft(before.current);
                    setEditing(q.id);
                  }}
                >
                  Edit
                </Button>
                <Button icon={<Trash2 className="size-4" aria-hidden="true" />} size="dense" variant="ghost" onClick={() => void attempt(() => host.call('sessions.unqueue', { sessionId, id: q.id }))}>
                  Remove
                </Button>
              </div>
            </>
          )}
        </div>
      ))}
      {resting && !connecting && held !== 'slot' ? (
        <Button className="ml-auto" size="dense" icon={<Send className="size-4" aria-hidden="true" />} onClick={() => void attempt(() => host.call('sessions.sendQueued', { sessionId }))}>
          {queued.length === 1 ? 'Send it now' : `Send ${queued.length} now, in order`}
        </Button>
      ) : null}
    </div>
  );
}

/** One icon per ACP permission option kind, next to the option's own words. */
function OptionIcon({ kind }: { kind: string }) {
  const Icon = kind === 'allow_always' ? CheckCheck : kind.startsWith('allow') ? Check : kind === 'reject_always' ? Ban : X;
  return <Icon className="size-4" aria-hidden="true" />;
}
