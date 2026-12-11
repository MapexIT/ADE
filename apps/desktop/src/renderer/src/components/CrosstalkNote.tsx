import { Pencil, Send, Trash2, X } from 'lucide-react';
import { useId, useState } from 'react';
import { Button } from '@ade/ui';
import { CROSSTALK_LIMITS, type PendingNote } from '@ade/contracts';
import { host } from '../lib/bridge.ts';
import { attempt, useStore } from '../lib/store.ts';
import { inputClass } from './Modal.tsx';

/**
 * CO-16: a note one session's agent left for another, in Needs you. Nothing reaches the target until the user
 * presses Deliver (perhaps after Edit); Drop forgets it. The text was redacted for secrets when it was left.
 */
export function NoteActions({ note }: { note: PendingNote }) {
  const toast = useStore((s) => s.toast);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(note.text);
  const [busy, setBusy] = useState(false);
  const boxId = useId();

  const deliver = async (text?: string) => {
    setBusy(true);
    const res = await attempt(() => host.call('crosstalk.deliver', { noteId: note.noteId, ...(text !== undefined ? { text } : {}) }));
    setBusy(false);
    if (res) toast(res.queued ? `Queued for ${note.toName}. It is sent when its turn ends.` : `Delivered to ${note.toName}.`);
  };
  const drop = async () => {
    setBusy(true);
    const ok = await attempt(() => host.call('crosstalk.drop', { noteId: note.noteId }));
    setBusy(false);
    if (ok) toast('Note dropped. Nothing was delivered.');
  };

  return (
    // Its own keys stay its own: A and R answer approvals in the list around it.
    <div className="flex flex-col gap-2 pt-2 pl-7" onKeyDown={(e) => e.stopPropagation()}>
      {editing ? (
        <>
          <label htmlFor={boxId} className="sr-only">
            Edit the note for {note.toName}
          </label>
          <textarea id={boxId} value={draft} maxLength={CROSSTALK_LIMITS.note} rows={4} onChange={(e) => setDraft(e.target.value)} className={inputClass} />
        </>
      ) : (
        <blockquote className="m-0 border-l-2 border-line pl-3 whitespace-pre-wrap break-words text-ink-muted">{note.text}</blockquote>
      )}
      <p className="m-0 text-[12px] text-ink-muted">Written by an agent. It reaches {note.toName} only if you deliver it.</p>
      <div className="flex flex-wrap gap-2">
        {editing ? (
          <>
            <Button size="dense" variant="primary" busy={busy} disabled={!draft.trim()} icon={<Send className="size-4" aria-hidden="true" />} onClick={() => void deliver(draft)}>
              Deliver edited note
            </Button>
            <Button
              size="dense"
              variant="ghost"
              icon={<X className="size-4" aria-hidden="true" />}
              onClick={() => {
                setDraft(note.text);
                setEditing(false);
              }}
            >
              Cancel
            </Button>
          </>
        ) : (
          <>
            <Button size="dense" variant="primary" busy={busy} icon={<Send className="size-4" aria-hidden="true" />} aria-label={`Deliver the note to ${note.toName}`} onClick={() => void deliver()}>
              Deliver
            </Button>
            <Button size="dense" variant="ghost" icon={<Pencil className="size-4" aria-hidden="true" />} aria-label={`Edit the note for ${note.toName}`} onClick={() => setEditing(true)}>
              Edit
            </Button>
            <Button size="dense" variant="ghost" disabled={busy} icon={<Trash2 className="size-4" aria-hidden="true" />} aria-label={`Drop the note for ${note.toName}`} onClick={() => void drop()}>
              Drop
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
