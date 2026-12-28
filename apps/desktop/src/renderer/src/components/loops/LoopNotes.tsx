import type { Lesson, LoopNote, LoopRun } from '@ade/contracts';
import { lessonCandidates, ROUTE_HINTS, ROUTE_WORDS } from '@ade/session-core';
import { Badge, Button, cx, SectionLabel } from '@ade/ui';
import { GraduationCap, Plus, Trash2 } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { host } from '../../lib/bridge.ts';
import { agentLabel } from '../../lib/format.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { inputClass, Modal } from '../Modal.tsx';
import { Tooltip } from '../Tooltip.tsx';

const from = (n: LoopNote) => (n.by === 'user' ? 'Yours' : `${n.agentId ? agentLabel(n.agentId) : 'An agent'}, ${n.rounds.length === 1 ? 'round' : 'rounds'} ${n.rounds.join(', ')}`);

/**
 * PL-23: what the loop learned. Notes go into the prompts of later rounds and can be edited, muted or removed. The ones
 * with evidence are offered as lessons; a lesson is made only here, by the user, in their words.
 */
export function LoopNotes({ run }: { run: LoopRun }) {
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [open, setOpen] = useState<{ note: LoopNote; evidence: string | null } | null>(null);
  const [draft, setDraft] = useState('');
  const id = useId();
  const lessonIds = run.notes.map((n) => n.lessonId ?? '').join();
  useEffect(() => {
    void host.call('lessons.list', { workspaceId: run.workspaceId }).then(setLessons, () => undefined);
  }, [run.workspaceId, lessonIds]);
  const ended = run.status === 'done' || run.status === 'stopped';
  const candidates = useMemo(() => (run.status === 'running' ? [] : lessonCandidates(run, lessons.map((l) => l.text))), [run, lessons]);
  const evidence = new Map(candidates.map((c) => [c.note.id, c.evidence]));
  const rank = (n: LoopNote) => candidates.findIndex((c) => c.note.id === n.id) + (evidence.has(n.id) ? 0 : 100);
  const save = (notes: { id: string | null; text: string; carried: boolean }[]) => attempt(() => host.call('loops.notes', { runId: run.id, notes }));
  const change = (n: LoopNote, over: Partial<LoopNote>) => void save(run.notes.map((x) => (x.id === n.id ? { ...x, ...over } : x)));
  const add = () => {
    if (!draft.trim()) return;
    void save([...run.notes, { id: null, text: draft, carried: true }]).then((ok) => ok && setDraft(''));
  };

  return (
    <section aria-labelledby={`${id}-h`} className="flex flex-col gap-3" data-testid="loop-notes">
      <SectionLabel id={`${id}-h`}>What it learned</SectionLabel>
      {candidates.length ? <p className="m-0 text-[13px] text-ink-muted">{candidates.length === 1 ? 'One of these may be' : `${candidates.length} of these may be`} worth keeping for every session in this repository.</p> : null}
      {run.notes.length ? (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {[...run.notes].sort((a, b) => rank(a) - rank(b)).map((n) => (
            <li key={n.id} className={cx('flex flex-col gap-1.5', evidence.has(n.id) ? 'ade-item-in my-1 rounded-[var(--radius-card)] border border-accent/40 bg-accent-tint/40 p-2.5' : 'border-t border-line py-2 first:border-t-0')}>
              <div className="flex items-start gap-1">
                <NoteText note={n} locked={ended} onChange={(text) => change(n, { text })} />
                {n.lessonId ? (
                  <Badge tone="ok" className="shrink-0">
                    Lesson
                  </Badge>
                ) : evidence.has(n.id) ? null : (
                  <Tooltip label="Make it a lesson for this repository">
                    <Button size="icon" variant="ghost" aria-label={`Make a lesson of: ${n.text}`} icon={<GraduationCap className="size-4" aria-hidden="true" />} onClick={() => setOpen({ note: n, evidence: null })} />
                  </Tooltip>
                )}
                {!ended ? (
                  <Tooltip label="Remove the note">
                    <Button size="icon" variant="ghost" aria-label={`Remove the note: ${n.text}`} icon={<Trash2 className="size-4" aria-hidden="true" />} onClick={() => void save(run.notes.filter((x) => x.id !== n.id))} />
                  </Tooltip>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 text-[12px] text-ink-muted">
                <span>{evidence.has(n.id) ? `${n.agentId ? agentLabel(n.agentId) : 'An agent'}. ${evidence.get(n.id)}` : from(n)}</span>
                {!ended ? (
                  <label className="flex min-h-6 items-center gap-1.5">
                    <input type="checkbox" className="size-3.5 accent-[var(--accent)]" checked={n.carried} onChange={(e) => change(n, { carried: e.target.checked })} />
                    Tell later rounds
                  </label>
                ) : null}
              </div>
              {evidence.has(n.id) ? (
                <Button size="dense" variant="primary" className="self-start" icon={<GraduationCap className="size-4" aria-hidden="true" />} onClick={() => setOpen({ note: n, evidence: evidence.get(n.id)! })}>
                  Make it a lesson
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 text-[13px] text-ink-muted">{ended ? 'The agents noted nothing.' : 'Nothing yet. Agents note what a later round must know, and those notes go into its prompt.'}</p>
      )}
      {!ended ? (
        <form
          className="flex items-center gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <input aria-label="Add a note for later rounds" className={`${inputClass} min-h-9 flex-1`} placeholder="Add a note for later rounds" maxLength={300} value={draft} onChange={(e) => setDraft(e.target.value)} />
          <Tooltip label="Add the note">
            <Button type="submit" size="icon" variant="ghost" aria-label="Add the note" disabled={!draft.trim()} icon={<Plus className="size-4" aria-hidden="true" />} />
          </Tooltip>
        </form>
      ) : null}
      {open ? <LessonFromNote run={run} note={open.note} evidence={open.evidence} onClose={() => setOpen(null)} /> : null}
    </section>
  );
}

function NoteText({ note, locked, onChange }: { note: LoopNote; locked: boolean; onChange: (text: string) => void }) {
  const [text, setText] = useState(note.text);
  useEffect(() => setText(note.text), [note.text]);
  if (locked) return <p className="m-0 min-w-0 flex-1 text-[13px] break-words text-ink">{note.text}</p>;
  return (
    <textarea
      aria-label="Note"
      rows={2}
      maxLength={300}
      className="field-sizing-content min-w-0 flex-1 resize-none rounded-[var(--radius-small)] border border-transparent bg-transparent px-1 py-0.5 text-[13px] text-ink hover:border-line focus:border-line-control"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => (text.trim() && text.trim() !== note.text ? onChange(text.trim()) : setText(note.text))}
    />
  );
}

function LessonFromNote({ run, note, evidence, onClose }: { run: LoopRun; note: LoopNote; evidence: string | null; onClose: () => void }) {
  const [text, setText] = useState(note.text);
  const [route, setRoute] = useState<'first-prompt' | 'instruction-files'>('first-prompt');
  const [busy, setBusy] = useState(false);
  const id = useId();
  const save = () =>
    void attempt(async () => {
      setBusy(true);
      try {
        await host.call('loops.addLesson', { runId: run.id, noteId: note.id, text, route });
        useStore.getState().toast('Added to this repository’s lessons.');
        onClose();
      } finally {
        setBusy(false);
      }
    });
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title="Make it a lesson"
      description="A lesson goes to every agent that starts in this repository, not only in this loop. Check that it is true, and write it in your own words."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" busy={busy} disabled={!text.trim()} onClick={save}>
            Add lesson
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-t`} className="text-[12px] font-semibold text-ink-muted">
            Lesson
          </label>
          <textarea id={`${id}-t`} rows={3} maxLength={500} className={inputClass} value={text} onChange={(e) => setText(e.target.value)} />
          <p className="m-0 text-[12px] text-ink-muted">{evidence ?? (note.by === 'user' ? 'Your own note.' : `Said by ${from(note)}. Nothing shows yet that it is true.`)}</p>
        </div>
        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="mb-1 text-[12px] font-semibold text-ink-muted">How agents get it</legend>
          {(Object.keys(ROUTE_WORDS) as (keyof typeof ROUTE_WORDS)[]).map((r) => (
            <label key={r} className="flex items-start gap-2 text-[13px]">
              <input type="radio" name={`${id}-route`} className="mt-1 size-4 accent-[var(--accent)]" checked={route === r} onChange={() => setRoute(r)} />
              <span>
                {ROUTE_WORDS[r]}
                <span className="block text-[12px] text-ink-muted">{ROUTE_HINTS[r]}</span>
              </span>
            </label>
          ))}
        </fieldset>
      </div>
    </Modal>
  );
}
