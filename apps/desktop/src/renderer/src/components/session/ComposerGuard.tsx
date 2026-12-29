import { motion } from 'motion/react';
import { SendHorizontal } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Button } from '@ade/ui';
import type { Session } from '@ade/contracts';
import { sendGuard, type SendGuardReason } from '@ade/session-core';
import { transition } from '../../lib/motion.ts';
import { useSendGuardEnabled } from '../../lib/session-identity.ts';
import { useStore } from '../../lib/store.ts';
import { SessionLabel } from '../SessionMark.tsx';

/**
 * PL-11: the composer's wrong-target guards. `ComposerTarget` says which session the message goes to; `useSendGuard`
 * decides when to ask first (a switch less than 2 s ago, or a draft started in another session); `SendConfirm` is
 * the inline "Sending to" step that one more Enter confirms and Escape cancels.
 */

/** The newest session, created this recently and then shown, is the one the user just started; showing it is not a switch. */
const JUST_CREATED_MS = 10_000;

export type SendMode = 'send' | 'interrupt';

/** `startedIn`: the session a draft that was put back was started in. */
export function useSendGuard(session: Pick<Session, 'id' | 'createdAt'>, startedIn: string | null = null) {
  const enabled = useSendGuardEnabled();
  const shown = useRef(session.id);
  const switchedAt = useRef<number | null>(null);
  const draftFrom = useRef<string | null>(startedIn);
  const [pending, setPending] = useState<{ mode: SendMode; reason: SendGuardReason } | null>(null);

  useEffect(() => {
    if (shown.current === session.id) return;
    shown.current = session.id;
    const now = Date.now();
    const created = Date.parse(session.createdAt);
    const newest = Object.values(useStore.getState().sessions).every((s) => s.createdAt <= session.createdAt);
    switchedAt.current = newest && Number.isFinite(created) && now - created < JUST_CREATED_MS ? null : now;
    setPending(null);
  }, [session.id, session.createdAt]);

  /** Call with the draft before and after each edit: a draft belongs to the session it was started in. */
  const noteDraft = useCallback(
    (before: string, after: string) => {
      if (!after.trim()) draftFrom.current = null;
      else if (!before.trim()) draftFrom.current = session.id;
    },
    [session.id],
  );

  return {
    pending,
    noteDraft,
    /** The session the draft in the box was started in. */
    startedIn: () => draftFrom.current,
    /** True to send now; false when the confirmation step was opened instead. */
    check(mode: SendMode): boolean {
      const reason = sendGuard({ enabled, now: Date.now(), switchedAt: switchedAt.current, draftSessionId: draftFrom.current, sessionId: session.id });
      if (!reason) return true;
      setPending({ mode, reason });
      return false;
    },
    /** Confirms: the draft now belongs to this session. Returns the mode that was waiting. */
    confirm(): SendMode | null {
      const mode = pending?.mode ?? null;
      draftFrom.current = session.id;
      switchedAt.current = null;
      setPending(null);
      return mode;
    },
    cancel() {
      setPending(null);
    },
    /** After a send the box is empty, so no draft is left over. */
    sent() {
      draftFrom.current = null;
    },
  };
}

/** "To: [mark] name · agent", right above the message box. A `label` for the chat box; plain text for the board. */
export function ComposerTarget({ session, htmlFor }: { session: Session; htmlFor?: string }) {
  const body = (
    <>
      <span className="text-[11px] font-semibold tracking-[0.06em] text-ink-muted uppercase">To</span>
      <SessionLabel session={session} details className="text-[13px]" nameClassName="font-semibold text-ink" />
    </>
  );
  return htmlFor ? (
    <label htmlFor={htmlFor} className="flex min-w-0 items-center gap-2" data-testid="composer-target">
      {body}
    </label>
  ) : (
    <span className="flex min-w-0 items-center gap-2" data-testid="composer-target">
      {body}
    </span>
  );
}

export function SendConfirm({
  session,
  name,
  mode,
  reason,
  focus,
  onConfirm,
  onCancel,
}: {
  session: Session;
  name: string;
  mode: SendMode;
  reason: SendGuardReason;
  /** Move focus to the confirm button (the board, where Enter in the box means a new line). */
  focus: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focus) button.current?.focus();
  }, [focus]);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    }
  };
  return (
    <motion.div
      role="alertdialog"
      aria-label={`Sending to ${name}`}
      aria-describedby="send-confirm-why"
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={transition.base}
      onKeyDown={onKey}
      data-testid="send-confirm"
      className="flex flex-wrap items-center gap-2 rounded-[var(--radius)] border border-attention-line bg-attention-tint px-3 py-2"
    >
      <span className="font-semibold text-attention">Sending to</span>
      <SessionLabel session={session} details nameClassName="font-semibold text-ink" />
      <span id="send-confirm-why" className="basis-full text-[12px] text-ink-muted">
        {reason === 'just-switched' ? 'You switched session a moment ago.' : 'This message was started in another session.'} Press Enter to send, or Escape to cancel.
      </span>
      <div className="ml-auto flex gap-2">
        <Button size="dense" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button ref={button} size="dense" variant="primary" onClick={onConfirm} icon={<SendHorizontal className="size-4" aria-hidden="true" />} aria-label={`${mode === 'interrupt' ? 'Interrupt and send' : 'Confirm send'} to ${name}`}>
          {mode === 'interrupt' ? 'Interrupt and send' : 'Send'}
        </Button>
      </div>
    </motion.div>
  );
}
