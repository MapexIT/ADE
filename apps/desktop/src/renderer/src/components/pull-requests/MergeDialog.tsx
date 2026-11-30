import { GitMerge } from 'lucide-react';
import type { PrMergeMethod, PrMergePreview, PrRow } from '@ade/contracts';
import { Button, Waiting } from '@ade/ui';
import { useEffect, useState } from 'react';
import { host } from '../../lib/bridge.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { Modal } from '../Modal.tsx';

const METHOD_WORDS: Record<PrMergeMethod, { label: string; hint: string }> = {
  squash: { label: 'Squash and merge', hint: 'One commit on the base with all the changes' },
  merge: { label: 'Create a merge commit', hint: 'Every commit, joined by a merge commit' },
  rebase: { label: 'Rebase and merge', hint: 'Every commit, replayed on top of the base' },
};

/**
 * RV-19: Merge. Shows the methods the repository allows and what the user may not have seen yet. ADE never blocks the
 * merge; GitHub's own rules decide. It merges only the head the dialog showed, and the merge is in the audit log.
 */
export function MergeDialog({ row, onClose }: { row: PrRow; onClose: () => void }) {
  const toast = useStore((s) => s.toast);
  const [preview, setPreview] = useState<PrMergePreview | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [method, setMethod] = useState<PrMergeMethod | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    host
      .call('pullRequests.mergePreview', { sessionId: row.sessionId })
      .then((p) => {
        if (!live) return;
        setPreview(p);
        setMethod(p.methods[0] ?? null);
      })
      .catch((err: Error) => live && setFailed(err.message));
    return () => {
      live = false;
    };
  }, [row.sessionId]);
  const merge = async () => {
    if (!preview || !method) return;
    setBusy(true);
    const ok = await attempt(() => host.call('pullRequests.merge', { sessionId: row.sessionId, method, head: preview.head }));
    setBusy(false);
    if (!ok) return;
    toast('Asked GitHub to merge the pull request.');
    onClose();
  };
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title="Merge the pull request"
      description={`#${row.number ?? ''} ${preview?.title ?? row.title} · ${row.branch} into ${row.base}`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" icon={<GitMerge className="size-4" aria-hidden="true" />} busy={busy} disabled={!preview || !method} onClick={() => void merge()}>
            {method ? METHOD_WORDS[method].label : 'Merge'}
          </Button>
        </>
      }
    >
      {failed ? <p className="m-0 text-ink">{failed}</p> : null}
      {!preview && !failed ? <Waiting>Asking GitHub how this repository merges</Waiting> : null}
      {preview ? (
        <div className="flex flex-col gap-3">
          {preview.warnings.length ? (
            <section aria-label="Before you merge" className="flex flex-col gap-1 rounded-[var(--radius)] border border-accent p-2">
              <span className="font-semibold">Before you merge</span>
              <ul className="m-0 pl-5">
                {preview.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
              <span className="text-[12px] text-ink-muted">ADE does not block the merge; GitHub&apos;s rules decide.</span>
            </section>
          ) : (
            <p className="m-0 text-ink-muted">Nothing unseen: no new commits on GitHub, no unpushed changes, no open receipt items and no unseen sensitive changes.</p>
          )}
          {preview.methods.length ? (
            <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
              <legend className="mb-1 font-semibold">Merge method</legend>
              {preview.methods.map((m) => (
                <label key={m} className="flex items-start gap-2">
                  <input type="radio" name="merge-method" className="mt-0.5 size-4 accent-[var(--accent)]" checked={method === m} onChange={() => setMethod(m)} />
                  <span className="flex flex-col">
                    <span>{METHOD_WORDS[m].label}</span>
                    <span className="text-[12px] text-ink-muted">{METHOD_WORDS[m].hint}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          ) : (
            <p className="m-0 text-ink">This repository allows no merge method ADE knows.</p>
          )}
        </div>
      ) : null}
    </Modal>
  );
}
