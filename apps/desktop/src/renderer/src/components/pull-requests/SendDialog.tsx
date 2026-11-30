import { SendHorizontal } from 'lucide-react';
import type { PrChecksPreview, PrCommentsPreview, PrRow } from '@ade/contracts';
import { checksPrompt, commentsPrompt } from '@ade/session-core';
import { Button, Waiting } from '@ade/ui';
import { useEffect, useState } from 'react';
import { host } from '../../lib/bridge.ts';
import { sendChecked } from '../../lib/guards.ts';
import { attribution } from '../../lib/pull-requests.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { inputClass, Modal } from '../Modal.tsx';

export type SendRequest = { kind: 'checks'; rows: PrRow[] } | { kind: 'comments'; row: PrRow };

const tickClass = 'mt-0.5 size-4 shrink-0 accent-[var(--accent)]';

/**
 * RV-19: Send to the agent. Shows exactly what will be sent, with a tick box per item and an editable prompt; the
 * text passes the secret warning (SM-14) before it goes. Several sessions' failing checks go after one confirmation.
 */
export function SendDialog({ request, onClose }: { request: SendRequest | null; onClose: () => void }) {
  if (!request) return null;
  if (request.kind === 'comments') return <CommentsDialog row={request.row} onClose={onClose} />;
  return request.rows.length === 1 ? <ChecksDialog row={request.rows[0]!} onClose={onClose} /> : <BatchChecksDialog rows={request.rows} onClose={onClose} />;
}

/** The prompt follows the ticks until the user edits it; then "Rebuild the prompt" brings it back. */
function usePrompt(auto: string) {
  const [override, setOverride] = useState<string | null>(null);
  return { prompt: override ?? auto, edited: override !== null, edit: (text: string) => setOverride(text), rebuild: () => setOverride(null) };
}

function PromptBox({ id, prompt, edited, edit, rebuild }: { id: string; prompt: string; edited: boolean; edit: (t: string) => void; rebuild: () => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <label htmlFor={id} className="font-semibold">
          Prompt
        </label>
        <span className="text-[12px] text-ink-muted">{edited ? 'Edited by you' : 'Built from the ticked items'}</span>
        {edited ? (
          <Button size="dense" variant="ghost" className="ml-auto" onClick={rebuild}>
            Rebuild the prompt
          </Button>
        ) : null}
      </div>
      <textarea id={id} value={prompt} onChange={(e) => edit(e.target.value)} rows={10} className={`${inputClass} min-h-40 font-mono text-[12px]`} />
    </div>
  );
}

function ChecksDialog({ row, onClose }: { row: PrRow; onClose: () => void }) {
  const toast = useStore((s) => s.toast);
  const [preview, setPreview] = useState<PrChecksPreview | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [sending, setSending] = useState(false);
  useEffect(() => {
    let live = true;
    host
      .call('pullRequests.checksPreview', { sessionId: row.sessionId })
      .then((p) => {
        if (!live) return;
        setPreview(p);
        setTicked(new Set(p.checks.filter((c) => c.ticked).map((c) => c.key)));
      })
      .catch((err: Error) => live && setFailed(err.message));
    return () => {
      live = false;
    };
  }, [row.sessionId]);
  const chosen = preview?.checks.filter((c) => ticked.has(c.key)) ?? [];
  const p = usePrompt(preview ? checksPrompt(preview.url, preview.base || 'the base', chosen) : '');
  const send = () =>
    sendChecked(p.prompt, async () => {
      if (!preview) return;
      setSending(true);
      const res = await attempt(() => host.call('pullRequests.sendChecks', { sessionId: row.sessionId, head: preview.head, names: chosen.map((c) => c.key), prompt: p.prompt }));
      setSending(false);
      if (!res) return;
      toast(`Sent ${res.count} failing check${res.count === 1 ? '' : 's'} to the agent (turn ${res.turn}).`);
      onClose();
    });
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      wide
      title="Send failing checks to the agent"
      description={`#${row.number ?? ''} ${row.title} · ${row.sessionTitle}`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" icon={<SendHorizontal className="size-4" aria-hidden="true" />} busy={sending} disabled={!chosen.length || !p.prompt.trim()} onClick={send}>
            Send to the agent
          </Button>
        </>
      }
    >
      {failed ? <p className="m-0 text-ink">{failed}</p> : null}
      {!preview && !failed ? <Waiting>Reading the checks and their logs</Waiting> : null}
      {preview ? (
        <div className="flex flex-col gap-3">
          {preview.checks.length ? (
            <ul aria-label="Failing checks" className="m-0 flex list-none flex-col gap-2 p-0">
              {preview.checks.map((c) => (
                <li key={c.key} className="rounded-[var(--radius)] border border-line p-2">
                  <label className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      className={tickClass}
                      checked={ticked.has(c.key)}
                      onChange={(e) => setTicked((t) => (e.target.checked ? new Set([...t, c.key]) : new Set([...t].filter((k) => k !== c.key))))}
                    />
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="font-semibold">
                        {c.name}
                        {c.workflow ? <span className="font-normal text-ink-muted"> · {c.workflow}</span> : null}
                      </span>
                      <span className="text-[12px] text-ink-muted">{attribution(c, preview.base)}</span>
                    </span>
                  </label>
                  <details className="mt-1 pl-6">
                    <summary className="cursor-pointer text-[12px] text-ink-muted">Log of the failed steps</summary>
                    <pre className="m-0 mt-1 max-h-48 overflow-auto rounded-[var(--radius)] bg-surface-sunken p-2 font-mono text-[11.5px] whitespace-pre-wrap">{c.log || 'No log was available.'}</pre>
                  </details>
                </li>
              ))}
            </ul>
          ) : (
            <p className="m-0 text-ink">No check fails on the current head.</p>
          )}
          <PromptBox id={`checks-prompt-${row.sessionId}`} {...p} />
        </div>
      ) : null}
    </Modal>
  );
}

function CommentsDialog({ row, onClose }: { row: PrRow; onClose: () => void }) {
  const toast = useStore((s) => s.toast);
  const [preview, setPreview] = useState<PrCommentsPreview | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [sending, setSending] = useState(false);
  useEffect(() => {
    let live = true;
    host
      .call('pullRequests.commentsPreview', { sessionId: row.sessionId })
      .then((p) => {
        if (!live) return;
        setPreview(p);
        setTicked(new Set(p.comments.filter((c) => c.ticked).map((c) => c.id)));
      })
      .catch((err: Error) => live && setFailed(err.message));
    return () => {
      live = false;
    };
  }, [row.sessionId]);
  const chosen = preview?.comments.filter((c) => ticked.has(c.id)) ?? [];
  const p = usePrompt(preview ? commentsPrompt(preview.url, chosen) : '');
  const send = () =>
    sendChecked(p.prompt, async () => {
      setSending(true);
      const res = await attempt(() => host.call('pullRequests.sendComments', { sessionId: row.sessionId, ids: chosen.map((c) => c.id), prompt: p.prompt }));
      setSending(false);
      if (!res) return;
      toast(`Sent ${res.count} review comment${res.count === 1 ? '' : 's'} to the agent (turn ${res.turn}).`);
      onClose();
    });
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      wide
      title="Send review comments to the agent"
      description={`#${row.number ?? ''} ${row.title} · ${row.sessionTitle}. Only comments the agent has not had yet are listed; resolved threads are left out.`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" icon={<SendHorizontal className="size-4" aria-hidden="true" />} busy={sending} disabled={!chosen.length || !p.prompt.trim()} onClick={send}>
            Send to the agent
          </Button>
        </>
      }
    >
      {failed ? <p className="m-0 text-ink">{failed}</p> : null}
      {!preview && !failed ? <Waiting>Reading the review comments</Waiting> : null}
      {preview ? (
        <div className="flex flex-col gap-3">
          {preview.comments.length ? (
            <ul aria-label="Review comments" className="m-0 flex list-none flex-col gap-2 p-0">
              {preview.comments.map((c) => (
                <li key={c.id} className="rounded-[var(--radius)] border border-line p-2">
                  <label className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      className={tickClass}
                      checked={ticked.has(c.id)}
                      onChange={(e) => setTicked((t) => (e.target.checked ? new Set([...t, c.id]) : new Set([...t].filter((k) => k !== c.id))))}
                    />
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-[12px] text-ink-muted">
                        {c.author}
                        {c.bot ? ' (bot)' : ''}
                        {c.mine ? ' (you)' : ''} · {c.kind === 'review' ? 'Review' : c.kind === 'line' ? `${c.path ?? 'a file'}:${c.line ?? '?'}` : 'Comment'}
                        {c.outdated ? ' · Outdated' : ''}
                      </span>
                      <span className="whitespace-pre-wrap">{c.body}</span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          ) : (
            <p className="m-0 text-ink">There are no review comments the agent has not had.</p>
          )}
          <PromptBox id={`comments-prompt-${row.sessionId}`} {...p} />
        </div>
      ) : null}
    </Modal>
  );
}

/** "Send failing checks to their sessions (3)": each session's checks with tick boxes, sent after one confirmation. */
function BatchChecksDialog({ rows, onClose }: { rows: PrRow[]; onClose: () => void }) {
  const toast = useStore((s) => s.toast);
  const [previews, setPreviews] = useState<Record<string, PrChecksPreview | string>>({});
  const [ticked, setTicked] = useState<Record<string, Set<string>>>({});
  const [sending, setSending] = useState(false);
  useEffect(() => {
    let live = true;
    for (const r of rows) {
      host
        .call('pullRequests.checksPreview', { sessionId: r.sessionId })
        .then((p) => {
          if (!live) return;
          setPreviews((all) => ({ ...all, [r.sessionId]: p }));
          setTicked((all) => ({ ...all, [r.sessionId]: new Set(p.checks.filter((c) => c.ticked).map((c) => c.key)) }));
        })
        .catch((err: Error) => live && setPreviews((all) => ({ ...all, [r.sessionId]: err.message })));
    }
    return () => {
      live = false;
    };
  }, [rows]);
  const plan = rows.flatMap((r) => {
    const p = previews[r.sessionId];
    if (!p || typeof p === 'string') return [];
    const chosen = p.checks.filter((c) => ticked[r.sessionId]?.has(c.key));
    return chosen.length ? [{ row: r, preview: p, chosen, prompt: checksPrompt(p.url, p.base || 'the base', chosen) }] : [];
  });
  const loading = rows.some((r) => !previews[r.sessionId]);
  const send = () =>
    sendChecked(plan.map((x) => x.prompt).join('\n\n'), async () => {
      setSending(true);
      let sent = 0;
      for (const x of plan) {
        const res = await attempt(() => host.call('pullRequests.sendChecks', { sessionId: x.row.sessionId, head: x.preview.head, names: x.chosen.map((c) => c.key), prompt: x.prompt }));
        if (res) sent++;
      }
      setSending(false);
      toast(`Sent failing checks to ${sent} session${sent === 1 ? '' : 's'}.`);
      onClose();
    });
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      wide
      title={`Send failing checks to their sessions (${rows.length})`}
      description="Each session gets one prompt built from its ticked checks and their logs. To edit a prompt, use Send to the agent on that row."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" icon={<SendHorizontal className="size-4" aria-hidden="true" />} busy={sending} disabled={loading || !plan.length} onClick={send}>
            Send to {plan.length} session{plan.length === 1 ? '' : 's'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {rows.map((r) => {
          const p = previews[r.sessionId];
          return (
            <section key={r.sessionId} aria-label={r.sessionTitle} className="flex flex-col gap-1.5 rounded-[var(--radius)] border border-line p-2">
              <span className="font-semibold">
                #{r.number ?? ''} {r.title} <span className="font-normal text-ink-muted">· {r.sessionTitle}</span>
              </span>
              {!p ? <Waiting>Reading the checks</Waiting> : typeof p === 'string' ? <p className="m-0 text-ink">{p}</p> : null}
              {p && typeof p !== 'string'
                ? p.checks.map((c) => (
                    <label key={c.key} className="flex items-start gap-2 pl-1">
                      <input
                        type="checkbox"
                        className={tickClass}
                        checked={!!ticked[r.sessionId]?.has(c.key)}
                        onChange={(e) =>
                          setTicked((all) => {
                            const cur = new Set(all[r.sessionId] ?? []);
                            if (e.target.checked) cur.add(c.key);
                            else cur.delete(c.key);
                            return { ...all, [r.sessionId]: cur };
                          })
                        }
                      />
                      <span>
                        {c.name}
                        {c.workflow ? ` · ${c.workflow}` : ''} <span className="text-[12px] text-ink-muted">· {attribution(c, p.base)}</span>
                      </span>
                    </label>
                  ))
                : null}
            </section>
          );
        })}
      </div>
    </Modal>
  );
}
