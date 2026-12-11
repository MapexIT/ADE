import { Check, ChevronRight, FileCode2, FlaskConical, ListChecks, MessageSquarePlus, Pencil, Play, SendHorizontal } from 'lucide-react';
import { Badge, Button, cx } from '@ade/ui';
import type { AcceptanceCriterion, AcceptanceView, CoverageResult, Session } from '@ade/contracts';
import { ACCEPTANCE_WORDS, acceptanceChipText, acceptanceStatusWord, citedCodeNote, isShown } from '@ade/session-core';
import { useState, type Ref } from 'react';
import { host } from '../lib/bridge.ts';
import { askForEvidence, statusTone, tellAgentAboutCriteria } from '../lib/acceptance.ts';
import { attempt, useStore } from '../lib/store.ts';

/** RV-24: typing or editing criteria, one per line. Shared by Review and the header chip. */
export function AcceptanceEditor({ session, view, onView, onDone }: { session: Session; view: AcceptanceView | null; onView: (v: AcceptanceView) => void; onDone: () => void }) {
  const [text, setText] = useState(() => (view?.criteria ?? []).map((c) => c.text).join('\n'));
  const [busy, setBusy] = useState(false);
  const id = `acceptance-edit-${session.id}`;
  const save = async () => {
    setBusy(true);
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 30);
    const v = await attempt(() => host.call('acceptance.set', { sessionId: session.id, criteria: lines }));
    setBusy(false);
    if (!v) return;
    onView(v);
    onDone();
  };
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[12.5px] font-semibold">
        Acceptance criteria, one per line (at most 30)
      </label>
      <textarea
        id={id}
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={5}
        className="min-h-24 rounded-[var(--radius-small)] border border-line bg-surface-sunken p-2 text-[12.5px] text-ink focus-visible:outline-2 focus-visible:outline-accent"
      />
      <div className="flex gap-1.5">
        <Button size="dense" variant="primary" busy={busy} onClick={() => void save()}>
          Save criteria
        </Button>
        <Button size="dense" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function CriterionRow({ session, c, onView, onOpen, coverage }: { session: Session; c: AcceptanceCriterion; onView: (v: AcceptanceView) => void; onOpen?: (path: string, line: number) => void; coverage?: CoverageResult | null }) {
  // RV-25: cited code that the coverage run never ran gets a note.
  const untested = citedCodeNote(c.citation, coverage ?? null);
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState('');
  const tick = async (on: boolean) => {
    const v = await attempt(() => host.call('acceptance.check', { sessionId: session.id, number: c.number, on, note: on ? note.trim() || null : null }));
    if (v) {
      onView(v);
      setNoting(false);
      setNote('');
    }
  };
  const noteId = `acceptance-note-${session.id}-${c.number}`;
  const word = acceptanceStatusWord(c.status);
  return (
    <li aria-label={`Criterion ${c.number}: ${word}`} className={cx('flex flex-col gap-1 rounded-[var(--radius-small)] border p-2 text-[12.5px]', isShown(c) ? 'border-accent/60' : 'border-line')}>
      <div className="flex items-start gap-2">
        <span className="font-mono text-ink-muted">{c.number}.</span>
        <span className="min-w-0 flex-1 break-words text-ink">{c.text}</span>
        <Badge tone={statusTone(c.status)} className={isShown(c) ? undefined : 'font-semibold text-ink'}>
          {isShown(c) ? <Check aria-hidden="true" className="size-3.5" /> : null}
          {word}
        </Badge>
      </div>
      <p className="m-0 break-words text-[12px] text-ink-muted">{c.status === 'checked' && c.underlying ? `${c.detail} ADE found: ${acceptanceStatusWord(c.underlying)}.` : c.detail}</p>
      {untested ? (
        <p className="m-0 rounded-[var(--radius-small)] border border-dashed border-accent px-2 py-1 text-[12px] break-words text-accent-soft" data-testid="cited-untested">
          Not run by tests: {untested}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-1.5">
        {c.target && onOpen ? (
          <Button size="dense" variant="ghost" icon={c.citation?.kind === 'test' ? <FlaskConical className="size-4" aria-hidden="true" /> : <FileCode2 className="size-4" aria-hidden="true" />} onClick={() => onOpen(c.target!.path, c.target!.line)}>
            {c.citation?.kind === 'test' ? 'Open the test' : 'Open the code'}
          </Button>
        ) : null}
        {c.status === 'checked' ? (
          <Button size="dense" variant="ghost" onClick={() => void tick(false)}>
            Remove my tick
          </Button>
        ) : noting ? null : (
          <Button size="dense" variant="ghost" icon={<ListChecks className="size-4" aria-hidden="true" />} onClick={() => setNoting(true)}>
            Checked by me
          </Button>
        )}
      </div>
      {noting ? (
        <div className="flex flex-col gap-1">
          <label htmlFor={noteId} className="text-[12px]">
            Note (optional)
          </label>
          <input
            id={noteId}
            value={note}
            maxLength={500}
            onChange={(e) => setNote(e.target.value)}
            className="min-h-8 rounded-[var(--radius-small)] border border-line bg-surface-sunken px-2 text-[12.5px] text-ink focus-visible:outline-2 focus-visible:outline-accent"
          />
          <div className="flex gap-1.5">
            <Button size="dense" variant="primary" onClick={() => void tick(true)}>
              Tick as checked
            </Button>
            <Button size="dense" onClick={() => setNoting(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
    </li>
  );
}

/** RV-24: the criteria, their states and the actions, without the section frame. Used by Review and the chip. */
export function AcceptanceBody({ session, view, onView, onOpen, coverage }: { session: Session; view: AcceptanceView | null; onView: (v: AcceptanceView) => void; onOpen?: (path: string, line: number) => void; coverage?: CoverageResult | null }) {
  const [editing, setEditing] = useState(false);
  const [running, setRunning] = useState(false);
  const [notes, setNotes] = useState<string[]>([]);
  const live = session.state !== 'landed' && session.state !== 'discarded';
  const criteria = view?.criteria ?? [];
  const runCited = async () => {
    setRunning(true);
    const res = await attempt(() => host.call('acceptance.runCited', { sessionId: session.id }));
    setRunning(false);
    if (!res) return;
    onView(res.view);
    setNotes(res.notes);
    useStore.getState().toast(res.notes.join(' '));
  };
  if (editing) return <AcceptanceEditor session={session} view={view} onView={onView} onDone={() => setEditing(false)} />;
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 text-[12px] text-ink-muted">{ACCEPTANCE_WORDS.honest}</p>
      {!criteria.length ? <p className="m-0 text-[12.5px]">No criteria yet. Type them, or start a session from a work item whose description has an &quot;Acceptance criteria&quot; section.</p> : null}
      {view?.evidence === 'missing' ? (
        <div className="flex flex-wrap items-center gap-2 rounded-[var(--radius-small)] border border-accent/60 p-2 text-[12.5px]">
          <span className="font-semibold">{ACCEPTANCE_WORDS.noBlock}</span>
          <span className="text-ink-muted">in the agent&apos;s last reply.</span>
          {live ? (
            <Button size="dense" icon={<MessageSquarePlus className="size-4" aria-hidden="true" />} onClick={() => askForEvidence(session.id, view)}>
              Ask again
            </Button>
          ) : null}
        </div>
      ) : null}
      {criteria.length ? (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {criteria.map((c) => (
            <CriterionRow key={c.number} session={session} c={c} onView={onView} coverage={coverage ?? null} {...(onOpen ? { onOpen } : {})} />
          ))}
        </ul>
      ) : null}
      {notes.map((n) => (
        <p key={n} className="m-0 text-[12px] text-ink-muted">
          {n}
        </p>
      ))}
      <div className="flex flex-wrap gap-1.5">
        {live && criteria.length ? (
          <Button size="dense" icon={<MessageSquarePlus className="size-4" aria-hidden="true" />} onClick={() => askForEvidence(session.id, view!)}>
            Ask for proof
          </Button>
        ) : null}
        {live && view?.citedTests ? (
          <Button size="dense" icon={<Play className="size-4" aria-hidden="true" />} busy={running} onClick={() => void runCited()}>
            Run cited tests
          </Button>
        ) : null}
        {live && view && view.evidence !== 'none' && criteria.some((c) => !isShown(c)) ? (
          <Button size="dense" icon={<SendHorizontal className="size-4" aria-hidden="true" />} onClick={() => tellAgentAboutCriteria(session.id, view)}>
            Tell the agent
          </Button>
        ) : null}
        {live ? (
          <Button size="dense" variant="ghost" icon={<Pencil className="size-4" aria-hidden="true" />} onClick={() => setEditing(true)}>
            {criteria.length ? 'Edit criteria' : 'Add criteria'}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * RV-24: the Acceptance evidence section above the changed files. Open and focused by the Acceptance button and
 * the A key (one registry entry); closed by default only when there are no criteria.
 */
export function ReviewAcceptance({
  session,
  view,
  onView,
  open,
  onOpenChange,
  headingRef,
  onOpen,
  coverage,
}: {
  session: Session;
  view: AcceptanceView | null;
  onView: (v: AcceptanceView) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  headingRef: Ref<HTMLButtonElement>;
  onOpen: (path: string, line: number) => void;
  /** RV-25: the newest coverage result, for a note on cited code that never ran. */
  coverage?: CoverageResult | null;
}) {
  return (
    <section aria-label={ACCEPTANCE_WORDS.section} className="flex flex-col gap-2 rounded-[var(--radius)] border border-line bg-surface-raised/40 p-2.5">
      <button
        ref={headingRef}
        type="button"
        aria-expanded={open}
        aria-controls="acceptance-body"
        onClick={() => onOpenChange(!open)}
        className="flex min-h-9 items-center gap-1.5 rounded-[var(--radius-small)] text-left font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        <ChevronRight aria-hidden="true" className={cx('size-4 shrink-0 transition-transform duration-150 ease-out motion-reduce:transition-none', open && 'rotate-90')} />
        <span className="min-w-0">
          {ACCEPTANCE_WORDS.section} · {acceptanceChipText(view)}
        </span>
      </button>
      {open ? (
        <div id="acceptance-body">
          <AcceptanceBody session={session} view={view} onView={onView} onOpen={onOpen} coverage={coverage ?? null} />
        </div>
      ) : null}
    </section>
  );
}
