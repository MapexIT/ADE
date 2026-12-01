import { ArrowRightLeft, Hourglass } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { Button, cx } from '@ade/ui';
import { QUOTA_LIMITS, QuotaKind, type AgentId, type SwitchPreview } from '@ade/contracts';
import { agentQuotaText, QUOTA_KIND_WORDS } from '@ade/session-core';
import { host } from '../../lib/bridge.ts';
import { agentLabel } from '../../lib/format.ts';
import { fromLocalInput, toLocalInput, useNow } from '../../lib/quota.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { Field, Modal, inputClass } from '../Modal.tsx';
import { preferredAgent } from '../../lib/default-agent.ts';

/**
 * SR-11: Continue with another agent. Lists the other agents with their own limit state, and shows the brief built
 * from stored events (WA-13's sections, with the cut-off turn and its files first), editable. Confirming uses the
 * existing hand-off (SR-07) in the same worktree; nothing is sent before Hand off.
 */
export function SwitchAgentDialog() {
  const sessionId = useStore((s) => s.quotaSwitchSessionId);
  const session = useStore((s) => (sessionId ? s.sessions[sessionId] : null));
  const set = useStore((s) => s.set);
  const close = () => set({ quotaSwitchSessionId: null });
  return (
    <Modal
      open={!!session}
      onOpenChange={(o) => !o && close()}
      title="Continue with another agent"
      wide
      description="The same worktree and branch continue with another agent. It gets the brief below, the previous agent's last message and the diff so far; the timeline keeps both."
    >
      {session && sessionId ? <SwitchForm key={sessionId} sessionId={sessionId} onDone={close} /> : null}
    </Modal>
  );
}

function SwitchForm({ sessionId, onDone }: { sessionId: string; onDone: () => void }) {
  const id = useId();
  const upsert = useStore((s) => s.upsertSession);
  const now = useNow();
  const [preview, setPreview] = useState<SwitchPreview | null>(null);
  const [text, setText] = useState('');
  const [agentId, setAgentId] = useState<AgentId | ''>('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    void host
      .call('quota.switchPreview', { sessionId })
      .then((p) => {
        if (!live) return;
        setPreview(p);
        setText(p.text);
        setAgentId(
          preferredAgent(p.agents.filter((a) => a.ready && !a.quota), (a) => a.agentId)?.agentId ??
            preferredAgent(p.agents.filter((a) => a.ready), (a) => a.agentId)?.agentId ??
            '',
        );
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [sessionId]);

  const go = async () => {
    if (!agentId) return;
    setBusy(true);
    const updated = await attempt(() => host.call('sessions.handOff', { sessionId, agentId, ...(text.trim() ? { note: text.trim() } : {}) }));
    setBusy(false);
    if (updated) {
      upsert(updated);
      onDone();
    }
  };

  if (!preview) return <p className="m-0 text-ink-muted">Building the brief…</p>;
  const ready = preview.agents.filter((a) => a.ready);
  return (
    <div className="flex flex-col gap-4">
      <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
        <legend className="mb-1.5 text-[12px] font-semibold text-ink-muted">Agent</legend>
        {preview.agents.length === 0 ? <p className="m-0 text-ink-muted">No other agent is installed.</p> : null}
        {preview.agents.map((a) => (
          <label key={a.agentId} className={cx('flex min-h-10 items-center gap-2 text-[13px]', a.ready ? 'text-ink' : 'text-ink-muted')}>
            <input type="radio" name={`${id}-agent`} value={a.agentId} disabled={!a.ready} checked={agentId === a.agentId} onChange={() => setAgentId(a.agentId)} className="size-4 accent-[var(--accent)]" />
            <span className="font-semibold">{agentLabel(a.agentId)}</span>
            <span className="text-[12px] text-ink-muted">
              {!a.ready ? a.reason : a.quota ? (
                <>
                  <Hourglass className="mr-1 inline size-3.5" aria-hidden="true" />
                  {agentQuotaText(a.quota, now)}
                </>
              ) : (
                'No limit reported'
              )}
            </span>
          </label>
        ))}
      </fieldset>
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <label htmlFor={`${id}-brief`} className="text-[12px] font-semibold text-ink-muted">
            Brief for the new agent
          </label>
          <span id={`${id}-size`} aria-live="polite" className="text-[12px] text-ink-muted">
            {text.length.toLocaleString('en-GB')} of {QUOTA_LIMITS.brief.toLocaleString('en-GB')} characters
          </span>
        </div>
        <textarea
          id={`${id}-brief`}
          rows={14}
          maxLength={QUOTA_LIMITS.brief}
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-describedby={`${id}-size`}
          spellCheck={false}
          className={cx(inputClass, 'w-full py-2 font-mono text-[12px]')}
        />
        <span className="text-[12px] text-ink-muted">
          {preview.cutOffFiles.length ? `The cut-off turn changed ${preview.cutOffFiles.length} ${preview.cutOffFiles.length === 1 ? 'file' : 'files'}; they are listed first.` : 'The cut-off turn changed no files.'}
        </span>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-3">
        {ready.length === 0 ? <span className="mr-auto text-[12px] text-ink-muted">No other agent is ready.</span> : null}
        <Button onClick={onDone}>Cancel</Button>
        <Button variant="primary" busy={busy} disabled={!agentId || busy} onClick={() => void go()} icon={<ArrowRightLeft className="size-4" aria-hidden="true" />}>
          {busy ? 'Handing off…' : `Hand off${agentId ? ` to ${agentLabel(agentId)}` : ''}`}
        </Button>
      </div>
    </div>
  );
}

/** SR-11: "Mark as usage limit…" for a message ADE did not recognise: the kind and, optionally, when it resets. */
export function MarkQuotaDialog() {
  const sessionId = useStore((s) => s.quotaMarkSessionId);
  const set = useStore((s) => s.set);
  const close = () => set({ quotaMarkSessionId: null });
  const [kind, setKind] = useState<QuotaKind>('usage');
  const [at, setAt] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!sessionId) return;
    setKind('usage');
    setAt(toLocalInput(new Date(Date.now() + 60 * 60_000)));
  }, [sessionId]);

  const mark = async () => {
    if (!sessionId) return;
    setBusy(true);
    const ok = await attempt(() => host.call('quota.mark', { sessionId, kind, resetAt: kind === 'credit' ? null : fromLocalInput(at) }));
    setBusy(false);
    if (ok) close();
  };

  return (
    <Modal
      open={!!sessionId}
      onOpenChange={(o) => !o && close()}
      title="Mark as usage limit"
      description="For a limit ADE did not recognise in the agent's words. The session then offers Resume at and Continue with another agent."
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" busy={busy} disabled={busy} onClick={() => void mark()} icon={<Hourglass className="size-4" aria-hidden="true" />}>
            Mark as limit
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label="What the agent reported" htmlFor="quota-mark-kind">
          <select id="quota-mark-kind" value={kind} onChange={(e) => setKind(e.target.value as QuotaKind)} className={inputClass}>
            {QuotaKind.options.map((k) => (
              <option key={k} value={k}>
                {QUOTA_KIND_WORDS[k]}
              </option>
            ))}
          </select>
        </Field>
        {kind !== 'credit' ? (
          <Field label="When it resets (your local time, leave empty if unknown)" htmlFor="quota-mark-at">
            <input id="quota-mark-at" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} className={cx(inputClass, 'w-fit')} />
          </Field>
        ) : (
          <p className="m-0 text-ink-muted">Waiting does not help when the agent is out of credit; only Continue with another agent is offered.</p>
        )}
      </div>
    </Modal>
  );
}
