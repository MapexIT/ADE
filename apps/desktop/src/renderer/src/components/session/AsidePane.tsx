import { Check, CircleStop, Copy, CornerDownRight, MessageCircleQuestion, Pin, PinOff, SendHorizontal, Trash2, X } from 'lucide-react';
import { Button, cx } from '@ade/ui';
import type { AsideView, Session } from '@ade/contracts';
import { ASIDE_LIMITS } from '@ade/contracts';
import { ASIDE_SENTENCE, asideContextLabel, asideDurationText, asideSandboxText, asideUsageText, asOfText, sendToAgentText } from '@ade/session-core';
import { useEffect, useState, type FormEvent } from 'react';
import { host } from '../../lib/bridge.ts';
import { copyText } from '../../lib/clipboard.ts';
import { useAsides, useAsideStore } from '../../lib/aside.ts';
import { useStore } from '../../lib/store.ts';
import { HeaderAction } from './HeaderAction.tsx';
import { Tooltip } from '../Tooltip.tsx';

const ended = (s: Session) => s.state === 'landed' || s.state === 'discarded';

/** SR-12: the "Asides (n)" toggle in the session header; it opens the Aside pane beside the timeline. */
export function AsidesToggle({ session }: { session: Session }) {
  const asides = useAsides(session.id);
  const open = useAsideStore((s) => s.pane === session.id);
  const toggle = useAsideStore((s) => s.togglePane);
  const running = asides.filter((a) => a.status === 'running').length;
  return (
    <HeaderAction
      pressed={open}
      onClick={() => toggle(session.id)}
      label={`Asides (${asides.length})${running ? ` · ${running} running` : ''}`}
      description="Side questions to this session's agent. The agent keeps working and does not see them."
      icon={<MessageCircleQuestion className="size-4" aria-hidden="true" />}
      badge={asides.length || null}
      data-testid="asides-toggle"
    />
  );
}

/**
 * SR-12: the ask box under the composer. It says first, in words a screen reader hears with the question field, that
 * the agent keeps working and does not see this.
 */
export function AsideBox({ session }: { session: Session }) {
  const box = useAsideStore((s) => (s.box?.sessionId === session.id ? s.box : null));
  const close = useAsideStore((s) => s.closeBox);
  const openPane = useAsideStore((s) => s.togglePane);
  const asides = useAsides(session.id);
  const [question, setQuestion] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  if (!box) return null;
  const earlier = box.followUpOf ? asides.find((a) => a.id === box.followUpOf) : undefined;
  const sentence = `aside-sentence-${session.id}`;

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!question.trim() || asking) return;
    setAsking(true);
    setError(null);
    try {
      await host.call('aside.ask', { sessionId: session.id, question: question.trim(), followUpOf: box.followUpOf });
      setQuestion('');
      close();
      openPane(session.id, true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setAsking(false);
    }
  };

  return (
    <form
      id={`aside-box-${session.id}`}
      aria-label="Ask aside"
      onSubmit={(e) => void submit(e)}
      className="ade-item-in flex flex-col gap-2 border-t border-accent/25 bg-surface-sunken/60 px-4 py-3 first:border-t-0"
      data-testid="aside-box"
    >
      <p id={sentence} className="m-0 text-[13px] font-semibold text-ink">
        {ASIDE_SENTENCE}
      </p>
      {earlier ? <p className="m-0 text-[12px] text-ink-muted">A follow-up to: {earlier.question}</p> : null}
      <label htmlFor={`aside-question-${session.id}`} className="text-[12px] text-ink-muted">
        Your side question
      </label>
      <textarea
        id={`aside-question-${session.id}`}
        rows={2}
        value={question}
        maxLength={ASIDE_LIMITS.question}
        aria-describedby={sentence}
        onChange={(e) => setQuestion(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            void submit();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            close();
          }
        }}
        placeholder="What is it doing, and why?"
        className="w-full resize-y rounded-[var(--radius)] border border-line-control bg-bg p-2.5 text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
      />
      {error ? (
        <p role="alert" className="m-0 text-[13px] font-semibold text-ink">
          Could not ask aside: {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[12px] text-ink-muted">Answered once by this session's agent, read-only, in a temporary copy of its files, with every permission request refused.</span>
        <div className="ml-auto flex gap-2">
          <Button size="dense" variant="ghost" type="button" onClick={close} icon={<X className="size-4" aria-hidden="true" />}>
            Close
          </Button>
          <Button size="dense" variant="primary" type="submit" disabled={!question.trim() || asking} icon={<MessageCircleQuestion className="size-4" aria-hidden="true" />}>
            {asking ? 'Asking' : 'Ask aside'}
          </Button>
        </div>
      </div>
    </form>
  );
}

/** SR-12: the Aside pane beside the timeline. Answers stream here, never into the timeline. */
export function AsidePane({ session }: { session: Session }) {
  const open = useAsideStore((s) => s.pane === session.id);
  const toggle = useAsideStore((s) => s.togglePane);
  const asides = useAsides(session.id);
  if (!open) return null;
  return (
    <section aria-label="Asides" className="ade-pane-in flex min-h-0 w-[380px] shrink-0 flex-col border-l border-line bg-surface-sunken" data-testid="aside-pane">
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <MessageCircleQuestion className="size-4 text-accent" aria-hidden="true" />
        <h2 className="m-0 text-[13px] font-semibold">Asides</h2>
        <span className="text-[12px] text-ink-muted">The agent keeps working and does not see these</span>
        <Button size="dense" variant="ghost" className="ml-auto" onClick={() => toggle(session.id)} icon={<X className="size-4" aria-hidden="true" />}>
          Close
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3">
        {asides.length ? asides.map((a) => <AsideCard key={a.id} aside={a} session={session} />) : <p className="m-0 text-ink-muted">No asides yet. Ask aside from beside Send, or with Ctrl Shift A.</p>}
      </div>
    </section>
  );
}

const STATUS_WORDS: Record<AsideView['status'], string> = { running: 'Answering', answered: 'Answered', failed: 'Failed', cancelled: 'Cancelled' };

function AsideCard({ aside: a, session }: { aside: AsideView; session: Session }) {
  const openBox = useAsideStore((s) => s.openBox);
  const [copied, setCopied] = useState(false);
  const [showSent, setShowSent] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  const running = a.status === 'running';
  const call = (p: Promise<unknown>) => void p.catch((err: Error) => useStore.getState().toast(err.message, 'danger'));
  const sendBlocked = ended(session) ? 'This session has ended, so there is no message box to fill' : running ? 'Wait for the answer' : !a.answer.trim() ? 'There is no answer to send' : null;
  return (
    <article
      aria-label={`Aside: ${a.question}`}
      className={cx('ade-item-in flex flex-col gap-2 rounded-[var(--radius)] border border-line bg-surface p-3', a.pinned && 'border-l-[3px] border-l-accent')}
      data-testid="aside-card"
    >
      <div className="flex items-start gap-2">
        {a.followUpOf ? <CornerDownRight className="mt-0.5 size-4 shrink-0 text-ink-muted" aria-label="Follow-up" /> : null}
        <h3 className="m-0 min-w-0 flex-1 text-[13px] font-semibold break-words whitespace-pre-wrap">{a.question}</h3>
        {a.pinned ? <span className="text-[12px] font-semibold text-accent-soft">Pinned</span> : null}
      </div>
      <p className="m-0 text-[12px] text-ink-muted">
        Asked {asOfText(a.asOf, a.askedAt)} · {asideContextLabel(a.mode, a.contextBytes)} · {asideSandboxText(a.sandbox)}
      </p>
      <p className="m-0 text-[12px] text-ink-muted" aria-live="polite">
        <span className="font-semibold text-ink">{STATUS_WORDS[a.status]}</span>
        {running ? null : ` · ${asideDurationText(a.durationMs)} · ${asideUsageText(a)} · counted as aside use`}
        {a.refused ? ` · ${a.refused} permission ${a.refused === 1 ? 'request' : 'requests'} refused` : ''}
      </p>
      {a.reason && a.status !== 'answered' ? <p className="m-0 text-[13px] text-ink">{a.reason}</p> : null}
      <div className="max-h-80 overflow-auto whitespace-pre-wrap select-text" aria-live={running ? 'polite' : undefined} data-testid="aside-answer">
        {a.answer || (running ? 'Waiting for the first words of the answer.' : '')}
      </div>
      <div>
        <Button size="dense" variant="ghost" aria-expanded={showSent} onClick={() => setShowSent((x) => !x)}>
          {showSent ? 'Hide what was sent' : 'Show what was sent'}
        </Button>
        {showSent ? (
          a.context !== null ? (
            <pre aria-label="What was sent with the question" className="mt-1 max-h-64 overflow-auto rounded-[var(--radius-small)] border border-line bg-bg p-2 text-[12px] whitespace-pre-wrap select-text" data-testid="aside-sent">
              {a.context}
            </pre>
          ) : (
            <p className="m-0 mt-1 text-[12px] text-ink-muted">The agent answered from a copy of its own conversation (ACP session fork). ADE sent only the question.</p>
          )
        ) : null}
      </div>
      <div className="flex flex-wrap gap-1.5">
        <Tooltip label={running ? 'Wait for the answer' : undefined}><Button size="dense" variant="ghost" disabled={running} onClick={() => openBox(session.id, a.id)} icon={<MessageCircleQuestion className="size-4" aria-hidden="true" />}>
          Ask a follow-up
        </Button></Tooltip>
        <Button size="dense" variant="ghost" disabled={!a.answer} onClick={() => void copyText(`${a.question}\n\n${a.answer}`, 'Aside copied.').then((ok) => ok && setCopied(true))} icon={copied ? <Check className="size-4" aria-hidden="true" /> : <Copy className="size-4" aria-hidden="true" />}>
          {copied ? 'Copied' : 'Copy'}
        </Button>
        <Button size="dense" variant="ghost" aria-pressed={a.pinned} onClick={() => call(host.call('aside.pin', { sessionId: session.id, asideId: a.id, on: !a.pinned }))} icon={a.pinned ? <PinOff className="size-4" aria-hidden="true" /> : <Pin className="size-4" aria-hidden="true" />}>
          {a.pinned ? 'Unpin' : 'Pin'}
        </Button>
        <Tooltip label={sendBlocked ?? 'Fills the message box with the question and answer to edit. Sends nothing.'}><Button
          size="dense"
          variant="ghost"
          disabled={!!sendBlocked}
          onClick={() => useStore.getState().set({ composerDraft: { sessionId: session.id, text: sendToAgentText(a) } })}
          icon={<SendHorizontal className="size-4" aria-hidden="true" />}
        >
          Send to the agent
        </Button></Tooltip>
        {running ? (
          <Button size="dense" variant="ghost" onClick={() => call(host.call('aside.cancel', { sessionId: session.id, asideId: a.id }))} icon={<CircleStop className="size-4" aria-hidden="true" />}>
            Cancel
          </Button>
        ) : null}
        <Button size="dense" variant="ghost" onClick={() => call(host.call('aside.delete', { sessionId: session.id, asideId: a.id }))} icon={<Trash2 className="size-4" aria-hidden="true" />}>
          Delete
        </Button>
      </div>
    </article>
  );
}
