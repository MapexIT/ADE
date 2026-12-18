import { ArrowRightLeft, BellOff, Hourglass, Play, TimerReset } from 'lucide-react';
import { useId, useState } from 'react';
import { Button, cx } from '@ade/ui';
import { QUOTA_LIMITS, type AgentId, type QuotaSessionView } from '@ade/contracts';
import { maybeTitle, canWait, clockText, quotaSentence, resumesText, type TimelineItem } from '@ade/session-core';
import { host } from '../../lib/bridge.ts';
import { agentLabel } from '../../lib/format.ts';
import { fromLocalInput, openMarkQuota, openSwitchAgent, suggestedAt, toLocalInput, useAgentQuota, useNow } from '../../lib/quota.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { inputClass } from '../Modal.tsx';

export const DEFAULT_RESUME_MESSAGE = 'Continue where you stopped.';

/**
 * SR-11: a turn ended on a usage limit. Takes the place of the turn's error notice: the agent's own sentence, the
 * reset time it gave ("according to the agent"), and three answers: Resume at, Continue with another agent, Not a
 * limit. Nothing is sent unless the user arms a resume or presses Resume now.
 */
export function QuotaItem({ item, sessionId }: { item: Extract<TimelineItem, { kind: 'quota' }>; sessionId: string }) {
  const live = useStore((s) => s.views[sessionId]?.quota);
  const now = useNow();
  if (item.outcome === 'not-a-limit') return <ErrorNotice text={`Error: ${item.errorText ?? item.quote}`} sessionId={sessionId} note="You marked this as not a usage limit." />;
  const current = live?.reached?.seq === item.seq ? live : null;
  const label = agentLabel(item.agentId as AgentId);
  const sentence = quotaSentence(label, { kind: item.quotaKind, resetAt: item.resetAt, localAssumed: item.localAssumed }, now);
  return (
    <section role="region" aria-label="Usage limit" className="flex flex-col gap-2.5 rounded-[var(--radius)] border border-attention-line bg-attention-tint p-3">
      <div className="flex items-start gap-2 font-semibold text-attention">
        <Hourglass className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 break-words">
          {item.confidence === 'message' ? 'This looks like a usage limit. ' : item.confidence === 'manual' ? 'Marked by you as a usage limit. ' : ''}
          {sentence}
        </span>
      </div>
      <blockquote className="m-0 border-l-2 border-attention-line pl-3 break-words text-ink-muted">
        <span className="sr-only">The agent said: </span>
        {item.quote}
      </blockquote>
      {current ? <QuotaActions item={item} sessionId={sessionId} current={current} /> : <div className="text-ink-muted">{item.outcome === 'handed-off' ? 'Handed to another agent.' : 'This limit is over: a later turn ended without one.'}</div>}
    </section>
  );
}

function QuotaActions({
  item,
  sessionId,
  current,
}: {
  item: Extract<TimelineItem, { kind: 'quota' }>;
  sessionId: string;
  current: QuotaSessionView;
}) {
  const [arming, setArming] = useState(false);
  const now = useNow();
  const session = useStore((s) => s.sessions[sessionId]);
  const agentWide = useAgentQuota(session?.agentId);
  const others = agentWide ? agentWide.sessions.filter((id) => id !== sessionId) : [];
  const wait = canWait(item.quotaKind);
  const suggested = suggestedAt({ kind: item.quotaKind, resetAt: item.resetAt }, now);
  const label = agentLabel(item.agentId as AgentId);

  if (current.armed) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-ink">
          {resumesText(current.armed.at, now)}, sending “{current.armed.message.length > 80 ? `${current.armed.message.slice(0, 80)}…` : current.armed.message}”
          {current.armed.retriesLeft ? `, up to ${current.armed.retriesLeft} more ${current.armed.retriesLeft === 1 ? 'try' : 'tries'} if it fails again` : ''}.
        </span>
        <Button size="dense" onClick={() => void attempt(() => host.call('quota.cancel', { sessionId }))}>
          Cancel resume
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2.5">
      {current.missed ? <div className="font-semibold text-ink">The resume time passed while ADE was closed. Nothing was sent.</div> : null}
      {current.attempts > 0 && !current.missed ? <div className="text-ink-muted">The resume was sent and the agent stopped on a limit again.</div> : null}
      {arming ? (
        <ArmForm sessionId={sessionId} suggested={suggested} onDone={() => setArming(false)} />
      ) : (
        <div className="flex flex-wrap gap-2">
          {current.missed ? (
            <Button variant="primary" size="dense" icon={<Play className="size-4" aria-hidden="true" />} onClick={() => void attempt(() => host.call('quota.resumeNow', { sessionId, message: DEFAULT_RESUME_MESSAGE }))}>
              Resume now
            </Button>
          ) : null}
          {wait ? (
            <Button variant={current.missed ? 'secondary' : 'primary'} size="dense" icon={<TimerReset className="size-4" aria-hidden="true" />} onClick={() => setArming(true)}>
              Resume at {clockText(suggested)}
            </Button>
          ) : null}
          <Button variant={wait ? 'secondary' : 'primary'} size="dense" icon={<ArrowRightLeft className="size-4" aria-hidden="true" />} onClick={() => openSwitchAgent(sessionId)}>
            Continue with another agent…
          </Button>
          <Button variant="ghost" size="dense" icon={<BellOff className="size-4" aria-hidden="true" />} onClick={() => void attempt(() => host.call('quota.dismiss', { sessionId }))}>
            Not a limit
          </Button>
        </div>
      )}
      {wait && others.length && agentWide ? <ArmAll agentId={agentWide.agentId} label={label} sessions={[sessionId, ...others]} at={suggested} /> : null}
    </div>
  );
}

/** The resume form: the time (reset plus the margin) and the message, both editable, and up to 3 more tries. */
function ArmForm({ sessionId, suggested, onDone }: { sessionId: string; suggested: Date; onDone: () => void }) {
  const id = useId();
  const [at, setAt] = useState(() => toLocalInput(suggested));
  const [message, setMessage] = useState(DEFAULT_RESUME_MESSAGE);
  const [retry, setRetry] = useState(false);
  const [busy, setBusy] = useState(false);
  const iso = fromLocalInput(at);
  const arm = async () => {
    if (!iso) return;
    setBusy(true);
    const ok = await attempt(() => host.call('quota.arm', { sessionId, at: iso, message: message.trim(), retries: retry ? 3 : 0 }));
    setBusy(false);
    if (ok) onDone();
  };
  return (
    <form
      className="flex flex-col gap-2.5 rounded-[var(--radius)] border border-line bg-surface p-3"
      onSubmit={(e) => {
        e.preventDefault();
        void arm();
      }}
    >
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-at`} className="text-[12px] font-semibold text-ink-muted">
          Resume at (your local time)
        </label>
        <input id={`${id}-at`} type="datetime-local" step={1} value={at} onChange={(e) => setAt(e.target.value)} className={cx(inputClass, 'w-fit')} />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-message`} className="text-[12px] font-semibold text-ink-muted">
          Message to send
        </label>
        <textarea id={`${id}-message`} rows={2} maxLength={QUOTA_LIMITS.message} value={message} onChange={(e) => setMessage(e.target.value)} className={cx(inputClass, 'py-2')} />
      </div>
      <label className="flex min-h-9 items-center gap-2 text-[13px] text-ink">
        <input type="checkbox" checked={retry} onChange={(e) => setRetry(e.target.checked)} className="size-4 accent-[var(--accent)]" />
        If it fails again, try up to 3 times
      </label>
      <span className="text-[12px] text-ink-muted">ADE sends the message as an ordinary prompt at that time, also with the window closed. If ADE is not running then, nothing is sent.</span>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" size="dense" busy={busy} disabled={!iso || !message.trim() || busy}>
          Arm
        </Button>
        <Button size="dense" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** "Resume all 3 sessions of Claude Code at 15:02", after one confirmation that lists them. */
function ArmAll({ agentId, label, sessions, at }: { agentId: AgentId; label: string; sessions: string[]; at: Date }) {
  const titles = useStore((s) => sessions.map((id) => maybeTitle(s.sessions[id]) ?? id).join(', '));
  const confirm = useStore((s) => s.ask);
  return (
    <div>
      <Button
        size="dense"
        icon={<TimerReset className="size-4" aria-hidden="true" />}
        onClick={() =>
          confirm({
            title: `Resume all ${sessions.length} sessions of ${label}?`,
            body: `Each of these sessions will be sent “${DEFAULT_RESUME_MESSAGE}” at ${clockText(at)}: ${titles}. Sessions that already have a resume armed keep theirs.`,
            confirmLabel: `Arm ${sessions.length} resumes`,
            onConfirm: async () => void (await attempt(() => host.call('quota.armAll', { agentId, at: at.toISOString() }))),
          })
        }
      >
        Resume all {sessions.length} sessions of {label} at {clockText(at)}
      </Button>
    </div>
  );
}

/** A turn's plain error notice, with "Mark as usage limit…" for a limit ADE did not recognise. */
export function ErrorNotice({ text, sessionId, note }: { text: string; sessionId: string; note?: string }) {
  const stopped = useStore((s) => !!s.views[sessionId]?.quota.reached);
  return (
    <div className="flex flex-col gap-1.5 rounded-[var(--radius)] border border-danger-line bg-danger-tint px-3 py-2 whitespace-pre-wrap text-danger">
      <span>{text}</span>
      {note ? <span className="text-[12px] text-ink-muted">{note}</span> : null}
      {!stopped ? (
        <div>
          <Button size="dense" variant="ghost" icon={<Hourglass className="size-4" aria-hidden="true" />} onClick={() => openMarkQuota(sessionId)}>
            Mark as usage limit…
          </Button>
        </div>
      ) : null}
    </div>
  );
}
