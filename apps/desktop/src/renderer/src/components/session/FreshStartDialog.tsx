import { NotebookPen, RotateCcw } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { Button, cx } from '@ade/ui';
import { BriefSection } from '@ade/contracts';
import { BRIEF_SECTION_LABELS, estimateTokens, sizeText } from '@ade/session-core';
import { host } from '../../lib/bridge.ts';
import { canFreshStart, useContextView } from '../../lib/context.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { Modal, inputClass } from '../Modal.tsx';

const ALL = BriefSection.options;

/**
 * WA-13: Fresh start. Shows the brief ADE built from stored events (no model call), part by part with tick boxes and
 * its estimated size, editable. Confirming ends the agent conversation and starts a new one with the same agent,
 * mode and model in the same worktree, sending the brief as an ordinary message. Nothing is sent before Start fresh,
 * except the hand-over note turn when the user asks for it.
 */
export function FreshStartDialog() {
  const sessionId = useStore((s) => s.freshStartSessionId);
  const session = useStore((s) => (sessionId ? s.sessions[sessionId] : null));
  const set = useStore((s) => s.set);
  const close = () => set({ freshStartSessionId: null });
  return (
    <Modal
      open={!!session}
      onOpenChange={(o) => !o && close()}
      title="Fresh start"
      wide
      description="Ends this agent conversation and starts a new one with the same agent, mode and model in the same worktree. The brief below is sent as your first message. Checkpoints, the diff, the fence and review progress stay as they are, and the earlier conversation stays in the timeline."
    >
      {session && sessionId ? <FreshStartForm key={sessionId} sessionId={sessionId} onDone={close} /> : null}
    </Modal>
  );
}

function FreshStartForm({ sessionId, onDone }: { sessionId: string; onDone: () => void }) {
  const id = useId();
  const session = useStore((s) => s.sessions[sessionId]);
  const view = useContextView(sessionId);
  const [sections, setSections] = useState<BriefSection[]>([...ALL]);
  const [available, setAvailable] = useState<BriefSection[] | null>(null);
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(true);
  const [asking, setAsking] = useState(false);
  const [starting, setStarting] = useState(false);
  const key = sections.join(',');

  // The brief follows the ticks; it is rebuilt from the session's events each time.
  useEffect(() => {
    let live = true;
    setLoading(true);
    void host
      .call('context.briefPreview', { sessionId, sections: key ? (key.split(',') as BriefSection[]) : [] })
      .then((p) => {
        if (!live) return;
        setText(p.text);
        setAvailable(p.available);
      })
      .catch(() => undefined)
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [sessionId, key]);

  const full = note ? `${text}\n\nA hand-over note you wrote at the end of the previous conversation:\n${note}` : text;
  const ready = !!session && canFreshStart(session);
  const toggle = (s: BriefSection, on: boolean) => setSections((cur) => ALL.filter((x) => (x === s ? on : cur.includes(x))));

  const askNote = async () => {
    setAsking(true);
    const out = await attempt(() => host.call('context.handoverNote', { sessionId }));
    setAsking(false);
    if (out?.text.trim()) setNote(out.text.trim().split(/\r?\n/).map((l) => `> ${l}`.trimEnd()).join('\n'));
  };

  const start = async () => {
    setStarting(true);
    const ok = await attempt(() => host.call('context.freshStart', { sessionId, text: full, sections }));
    setStarting(false);
    if (ok) onDone();
  };

  return (
    <div className="flex flex-col gap-4">
      <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
        <legend className="mb-1.5 text-[12px] font-semibold text-ink-muted">What the brief says</legend>
        <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
          {ALL.map((s) => {
            const empty = available !== null && !available.includes(s);
            return (
              <label key={s} className={cx('flex min-h-9 items-center gap-2 text-[13px]', empty ? 'text-ink-muted' : 'text-ink')}>
                <input type="checkbox" checked={sections.includes(s)} onChange={(e) => toggle(s, e.target.checked)} className="size-4 accent-[var(--accent)]" />
                {BRIEF_SECTION_LABELS[s]}
                {empty ? <span className="text-[12px]">(nothing yet)</span> : null}
              </label>
            );
          })}
        </div>
        <span className="text-[12px] text-ink-muted">Changing the ticks rebuilds the text below. Changed files are listed with their line counts, not pasted: the agent reads them in the worktree.</span>
      </fieldset>
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <label htmlFor={`${id}-brief`} className="text-[12px] font-semibold text-ink-muted">
            Brief
          </label>
          <span id={`${id}-size`} aria-live="polite" className="text-[12px] text-ink-muted">
            {loading ? 'Building the brief…' : sizeText(estimateTokens(full), view.size)}
          </span>
        </div>
        <textarea
          id={`${id}-brief`}
          rows={12}
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-describedby={`${id}-size`}
          spellCheck={false}
          className={cx(inputClass, 'w-full py-2 font-mono text-[12px]')}
        />
      </div>
      {note ? (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-note`} className="text-[12px] font-semibold text-ink-muted">
            Hand-over note from the agent (added after the brief)
          </label>
          <textarea id={`${id}-note`} rows={5} value={note} onChange={(e) => setNote(e.target.value)} className={cx(inputClass, 'w-full py-2 font-mono text-[12px]')} />
        </div>
      ) : null}
      <div className="flex flex-col gap-1">
        <div>
          <Button size="dense" variant="ghost" busy={asking} disabled={!ready || asking || starting} onClick={() => void askNote()} icon={<NotebookPen className="size-4" aria-hidden="true" />}>
            Ask the agent for a hand-over note first
          </Button>
        </div>
        <span className="text-[12px] text-ink-muted">Runs one visible turn in this conversation and adds the reply here. Optional.</span>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-3">
        {!ready ? <span className="mr-auto text-[12px] text-ink-muted">Available when the session is Ready.</span> : null}
        <Button onClick={onDone}>Cancel</Button>
        <Button variant="primary" busy={starting} disabled={!ready || starting || asking || loading || !full.trim()} onClick={() => void start()} icon={<RotateCcw className="size-4" aria-hidden="true" />}>
          Start fresh
        </Button>
      </div>
    </div>
  );
}
