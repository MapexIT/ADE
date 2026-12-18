import { shortcut } from '../../lib/shortcuts.ts';
import { ChevronDown, ChevronRight, FileCheck2, GitCompareArrows, MessageSquarePlus, MessageSquareText, Send, Trash2 } from 'lucide-react';
import { Badge, Button, cx } from '@ade/ui';
import type { PermissionOption, Session } from '@ade/contracts';
import { NO_PLAN_COMMENTS } from '@ade/contracts';
import {
  ADDRESSED_LABELS,
  commentCountText,
  earlierComments,
  inDocumentOrder,
  isAnchored,
  latestApproved,
  planReviewHeading,
  planVersionOf,
  previousVersion,
  rejectOptionOf,
  selectionAnchor,
  wordDiff,
  type PlanReviewFold,
  type PlanVersion,
} from '@ade/session-core';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { host } from '../../lib/bridge.ts';
import { agentLabel } from '../../lib/format.ts';
import { confirmFullAccess } from '../../lib/full-access.ts';
import { decidedByText, planLines, textOffset, useSessionDrafts, usePlanDrafts, type DraftComment, type LineKind, type PermissionItem } from '../../lib/plan-review.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { Modal } from '../Modal.tsx';
import { SessionLabel } from '../SessionMark.tsx';
import { Tooltip } from '../Tooltip.tsx';

const LINE_CLASS: Record<LineKind, string> = {
  h1: 'text-[16px] font-semibold text-ink',
  h2: 'text-[16px] font-semibold text-ink',
  h3: 'font-semibold text-ink',
  list: 'text-ink',
  quote: 'text-ink-muted',
  code: 'font-mono text-[12px] text-ink',
  text: 'text-ink',
};

const PLAN_BOX = 'm-0 max-h-[50vh] overflow-auto rounded-[var(--radius-small)] border border-line bg-bg px-3 py-2.5 leading-6 whitespace-pre-wrap break-words';

/** The plan's Markdown as written, lines styled by kind, with commented text marked. Selecting maps to offsets. */
function PlanText({
  text,
  marks = [],
  bodyRef,
  label,
  onSelectionEnd,
}: {
  text: string;
  marks?: { id: string; start: number; end: number }[];
  bodyRef?: React.RefObject<HTMLDivElement | null>;
  label: string;
  onSelectionEnd?: () => void;
}) {
  const lines = useMemo(() => planLines(text, marks), [text, marks]);
  return (
    <div ref={bodyRef} role="document" aria-label={label} className={PLAN_BOX} onMouseUp={onSelectionEnd} onKeyUp={onSelectionEnd} data-testid="plan-text">
      {lines.map((line, i) => (
        <span key={line.start} className={cx(LINE_CLASS[line.kind], line.kind === 'code' && 'bg-surface-sunken')}>
          {line.segments.map((s) =>
            s.commentId ? (
              <mark key={s.start} className="rounded-[2px] bg-accent-tint text-ink underline decoration-accent decoration-2 underline-offset-2">
                {s.text}
              </mark>
            ) : (
              <span key={s.start}>{s.text}</span>
            ),
          )}
          {i < lines.length - 1 ? '\n' : null}
        </span>
      ))}
    </div>
  );
}

/** A word-level diff of two versions: added text underlined in violet, removed text struck through. */
function PlanDiff({ from, to, fromVersion }: { from: string; to: string; fromVersion: number }) {
  const parts = useMemo(() => wordDiff(from, to), [from, to]);
  const changed = parts.some((p) => p.op !== 'same');
  return (
    <div className="flex flex-col gap-1.5">
      <p className="m-0 text-[12px] text-ink-muted">
        {changed ? `Changes since version ${fromVersion}: added text is underlined, removed text is struck through.` : `No text changed since version ${fromVersion}.`}
      </p>
      <div role="document" aria-label={`Changes since version ${fromVersion}`} className={PLAN_BOX} data-testid="plan-diff">
        {parts.map((p, i) =>
          p.op === 'same' ? (
            <span key={i}>{p.text}</span>
          ) : p.op === 'add' ? (
            <ins key={i} className="bg-accent-tint text-accent-soft underline decoration-accent decoration-2 underline-offset-2">
              <span className="sr-only">Added: </span>
              {p.text}
            </ins>
          ) : (
            <del key={i} className="text-ink-muted line-through decoration-ink-muted">
              <span className="sr-only">Removed: </span>
              {p.text}
            </del>
          ),
        )}
      </div>
    </div>
  );
}

function Quote({ quote, version }: { quote: string; version?: string }) {
  if (!quote) return <span className="text-[12px] text-ink-muted">On the plan as a whole{version ? ` · ${version}` : ''}</span>;
  return (
    <blockquote className="m-0 line-clamp-3 border-l-2 border-accent pl-2 text-[12px] whitespace-pre-wrap text-ink-muted">
      {version ? <span className="font-semibold">{version}: </span> : null}
      {quote}
    </blockquote>
  );
}

const shortQuote = (q: string) => (q ? `“${q.length > 40 ? `${q.slice(0, 40)}…` : q}”` : 'the plan as a whole');

/** AP-13: a plan the agent asks to start work on, as a document to comment on, or as it was decided. */
export function PlanReviewCard({ item, sessionId }: { item: PermissionItem; sessionId: string }) {
  const fold = useStore((s) => s.views[sessionId]?.planReviews);
  const version = fold ? planVersionOf(fold, item.requestId) : null;
  if (!fold || !version) return null;
  return item.decision === null ? <PendingPlan item={item} sessionId={sessionId} version={version} fold={fold} /> : <DecidedPlan item={item} version={version} />;
}

function DecidedPlan({ item, version }: { item: PermissionItem; version: PlanVersion }) {
  const [open, setOpen] = useState(false);
  const option = item.options.find((o) => o.optionId === version.optionId);
  const outcome =
    version.state === 'approved'
      ? `Approved: ${option?.name ?? 'yes'}`
      : version.state === 'commented'
        ? `${commentCountText(version.comments.length)} sent`
        : version.state === 'withdrawn'
          ? 'Withdrawn'
          : `Declined${option ? `: ${option.name}` : ''}`;
  const id = `plan-${item.requestId}`;
  return (
    <section aria-label={`Plan, version ${version.version}`} className="flex flex-col gap-2 rounded-[var(--radius)] border border-line bg-surface px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <FileCheck2 className="size-4 text-ink-muted" aria-hidden="true" />
        <span className="font-semibold">Plan · version {version.version}</span>
        <Badge tone={version.state === 'approved' ? 'accent' : 'neutral'}>{outcome}</Badge>
        <span className="text-ink-muted">{decidedByText(version.decidedBy)}</span>
        <Button size="dense" variant="ghost" className="ml-auto" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)} icon={open ? <ChevronDown className="size-4" aria-hidden="true" /> : <ChevronRight className="size-4" aria-hidden="true" />}>
          {open ? 'Hide plan' : 'Show plan'}
        </Button>
      </div>
      {open ? (
        <div id={id} className="flex flex-col gap-2">
          <PlanText text={version.text} label={`Plan, version ${version.version}`} marks={version.comments.map((c, i) => ({ id: String(i), start: c.start, end: c.end }))} />
          {version.comments.length ? (
            <ol className="m-0 flex list-none flex-col gap-2 p-0" aria-label="Comments sent">
              {version.comments.map((c, i) => (
                <li key={i} className="flex flex-col gap-1">
                  <Quote quote={c.quote} />
                  <span className="whitespace-pre-wrap">{c.text}</span>
                </li>
              ))}
            </ol>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function PendingPlan({ item, sessionId, version, fold }: { item: PermissionItem; sessionId: string; version: PlanVersion; fold: PlanReviewFold }) {
  const session = useStore((s) => s.sessions[sessionId]);
  const drafts = useSessionDrafts(sessionId);
  const draftFor = usePlanDrafts((s) => s.bySession[sessionId]?.requestId ?? null);
  const { add, edit, remove, clear, carry } = usePlanDrafts.getState();
  const previous = previousVersion(fold, version);
  const earlier = useMemo(() => earlierComments(fold, version), [fold, version]);
  const reject = rejectOptionOf(item.options);
  const [showDiff, setShowDiff] = useState(false);
  const [selection, setSelection] = useState<{ quote: string; start: number; end: number; top: number; left: number } | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  // Drafts kept from an earlier proposal (a cancelled turn, or comments not sent) move to this version.
  useEffect(() => {
    if (draftFor && draftFor !== item.requestId) carry(sessionId, item.requestId, planVersionOf(fold, draftFor)?.text ?? null, version.text);
  }, [draftFor, item.requestId, sessionId, fold, version.text, carry]);

  const current = useMemo(() => (draftFor === item.requestId ? drafts : []), [draftFor, item.requestId, drafts]);
  const ordered = useMemo(() => inDocumentOrder(current), [current]);
  const marks = useMemo(() => current.filter((c) => c.end > c.start).map((c) => ({ id: c.id, start: c.start, end: c.end })), [current]);
  const blank = current.some((c) => !c.text.trim());
  const canSend = !!reject && current.length > 0 && !blank && !busy;

  const readSelection = () => {
    const body = bodyRef.current;
    const sel = window.getSelection();
    if (!body || !wrapRef.current || !sel || sel.isCollapsed || !sel.anchorNode || !sel.focusNode || !body.contains(sel.anchorNode) || !body.contains(sel.focusNode)) return setSelection(null);
    const anchor = selectionAnchor(version.text, textOffset(body, sel.anchorNode, sel.anchorOffset), textOffset(body, sel.focusNode, sel.focusOffset));
    if (!anchor) return setSelection(null);
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    const box = wrapRef.current.getBoundingClientRect();
    setSelection({ ...anchor, top: rect.bottom - box.top + 4, left: Math.max(0, Math.min(rect.left - box.left, box.width - 140)) });
  };

  const addComment = (anchor: { quote: string; start: number; end: number }) => {
    const id = add(sessionId, item.requestId, { ...anchor, text: '' });
    setFocusId(id);
    setSelection(null);
    window.getSelection()?.removeAllRanges();
  };

  const answer = (o: PermissionOption) =>
    confirmFullAccess(sessionId, item, o, (fullAccess) => {
      setBusy(true);
      void attempt(() => host.call('sessions.answerPermission', { sessionId, requestId: item.requestId, optionId: o.optionId, ...(fullAccess ? { fullAccess } : {}) })).then((ok) => {
        setBusy(false);
        // Approving (or declining without a note) ends this proposal; drafts on it would not apply to a new plan.
        if (ok && o.kind.startsWith('allow')) clear(sessionId);
      });
    });

  const send = () => {
    if (!canSend) return;
    setBusy(true);
    const comments = current.map(({ quote, start, end, text }) => ({ quote, start, end, text: text.trim() }));
    void attempt(() => host.call('sessions.sendPlanComments', { sessionId, requestId: item.requestId, comments })).then((ok) => {
      setBusy(false);
      if (ok) clear(sessionId);
    });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      send();
    }
  };

  const heading = planReviewHeading(version.version);
  const firstAllow = item.options.findIndex((o) => o.kind.startsWith('allow'));
  return (
    <section
      aria-label={heading}
      className="flex flex-col gap-2.5 rounded-[var(--radius)] border-2 border-attention-line bg-attention-tint p-3"
      onKeyDown={onKeyDown}
      data-testid="plan-review"
    >
      <SessionLabel sessionId={sessionId} fallback="Session" className="text-[12px] text-ink-muted" nameClassName="font-semibold text-ink" />
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="m-0 text-[13px] font-semibold text-attention">{heading}</h3>
        <span className="text-ink-muted">
          {session ? agentLabel(session.agentId) : 'The agent'} asks to start work: {item.title}
        </span>
        {previous ? (
          <Button
            size="dense"
            variant="ghost"
            className={cx('ml-auto', showDiff && '!border-accent !text-accent-soft')}
            aria-pressed={showDiff}
            onClick={() => setShowDiff((d) => !d)}
            icon={<GitCompareArrows className="size-4" aria-hidden="true" />}
          >
            Changes since version {previous.version}
          </Button>
        ) : null}
      </div>

      {showDiff && previous ? (
        <PlanDiff from={previous.text} to={version.text} fromVersion={previous.version} />
      ) : (
        <div ref={wrapRef} className="relative flex flex-col gap-1">
          <p className="m-0 text-[12px] text-ink-muted">Select text in the plan to comment on it.</p>
          <PlanText text={version.text} marks={marks} bodyRef={bodyRef} label={`Plan, version ${version.version}`} onSelectionEnd={readSelection} />
          {selection ? (
            <Button
              size="dense"
              variant="primary"
              className="absolute z-10"
              style={{ top: selection.top, left: selection.left }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => addComment(selection)}
              icon={<MessageSquarePlus className="size-4" aria-hidden="true" />}
            >
              Comment
            </Button>
          ) : null}
        </div>
      )}

      {earlier.length ? (
        <div className="flex flex-col gap-1.5">
          <h4 className="m-0 text-[12px] font-semibold text-ink-muted">Your comments on earlier versions</h4>
          <ul className="m-0 flex list-none flex-col gap-2 p-0" aria-label="Your comments on earlier versions">
            {earlier.map((e, i) => (
              <li key={i} className="flex flex-col gap-1 rounded-[var(--radius-small)] border border-line bg-surface px-2.5 py-2">
                <div className="flex items-center gap-2">
                  <Badge tone={e.status === 'changed' ? 'accent' : 'neutral'}>{ADDRESSED_LABELS[e.status]}</Badge>
                </div>
                <Quote quote={e.comment.quote} version={`Version ${e.version}`} />
                <span className="whitespace-pre-wrap">{e.comment.text}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <h4 className="m-0 text-[12px] font-semibold text-ink-muted">{current.length ? `Your comments · ${commentCountText(current.length)}` : 'No comments yet'}</h4>
          <Button size="dense" variant="ghost" className="ml-auto" onClick={() => addComment({ quote: '', start: 0, end: 0 })} icon={<MessageSquareText className="size-4" aria-hidden="true" />}>
            Comment on the whole plan
          </Button>
        </div>
        {ordered.length ? (
          <ol className="m-0 flex list-none flex-col gap-2 p-0" aria-label="Your comments">
            {ordered.map((c) => (
              <DraftRow key={c.id} comment={c} text={version.text} version={version.version} autoFocus={focusId === c.id} onEdit={(t) => edit(sessionId, c.id, t)} onRemove={() => remove(sessionId, c.id)} />
            ))}
          </ol>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Tooltip label="Send comments" shortcut={shortcut('plan-review.send').label}><Button variant={current.length ? 'primary' : 'secondary'} disabled={!canSend} busy={busy && current.length > 0} onClick={send} aria-keyshortcuts={shortcut('plan-review.send').aria} icon={<Send className="size-4" aria-hidden="true" />}>
          Send comments
        </Button></Tooltip>
        {item.options.map((o, i) => (
          <Button key={o.optionId} variant={!current.length && i === firstAllow ? 'primary' : 'secondary'} disabled={busy} onClick={() => answer(o)}>
            {o.name}
          </Button>
        ))}
      </div>
      <p className="m-0 text-[12px] text-ink-muted" aria-live="polite">
        {!reject
          ? `${NO_PLAN_COMMENTS}.`
          : blank
            ? 'Write each comment before sending, or remove it.'
            : current.length
              ? `Send comments declines this version with one note listing every comment (Ctrl Enter). Approving discards the ${commentCountText(current.length)}.`
              : 'Send comments declines this version with one note listing every comment.'}
      </p>
    </section>
  );
}

function DraftRow({ comment, text, version, autoFocus, onEdit, onRemove }: { comment: DraftComment; text: string; version: number; autoFocus: boolean; onEdit: (t: string) => void; onRemove: () => void }) {
  const id = `plan-comment-${comment.id}`;
  const lost = comment.quote !== '' && !isAnchored(comment, text);
  return (
    <li className="flex flex-col gap-1 rounded-[var(--radius-small)] border border-line bg-surface px-2.5 py-2">
      <Quote quote={comment.quote} />
      {lost ? <span className="text-[12px] text-ink-muted">This text is not in version {version}; the quote is sent as it was.</span> : null}
      <label htmlFor={id} className="sr-only">
        Comment on {shortQuote(comment.quote)}
      </label>
      <div className="flex items-start gap-2">
        <textarea
          id={id}
          rows={2}
          autoFocus={autoFocus}
          value={comment.text}
          placeholder="Your comment"
          onChange={(e) => onEdit(e.target.value)}
          className="min-w-0 flex-1 rounded-[var(--radius)] border border-line-control bg-bg p-2 text-ink focus:border-accent focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
        />
        <Tooltip label="Remove comment"><Button size="icon" variant="ghost" aria-label={`Remove comment on ${shortQuote(comment.quote)}`} onClick={onRemove} icon={<Trash2 className="size-4" aria-hidden="true" />} /></Tooltip>
      </div>
    </li>
  );
}

/** AP-13: the session header's way back to the plan the user approved last, read-only. */
export function ApprovedPlanChip({ session }: { session: Session }) {
  const fold = useStore((s) => s.views[session.id]?.planReviews);
  const [open, setOpen] = useState(false);
  const approved = fold ? latestApproved(fold) : null;
  if (!approved) return null;
  const option = approved.options.find((o) => o.optionId === approved.optionId);
  const when = approved.decidedAt ? new Date(approved.decidedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : null;
  return (
    <>
      <Button size="dense" variant="ghost" className="rounded-full border-line px-2 text-[12px]" onClick={() => setOpen(true)} icon={<FileCheck2 className="size-3.5" aria-hidden="true" />}>
        Approved plan
        <span className="text-ink-muted">· version {approved.version}</span>
      </Button>
      <Modal
        open={open}
        onOpenChange={setOpen}
        wide
        title="Approved plan"
        description={`Version ${approved.version} · ${option ? `“${option.name}”` : 'approved'} · ${decidedByText(approved.decidedBy)}${when ? ` · ${when}` : ''}. Read-only.`}
      >
        <PlanText text={approved.text} label={`Approved plan, version ${approved.version}`} />
      </Modal>
    </>
  );
}
