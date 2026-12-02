import type { Landing, TakeBackPreview } from '@ade/contracts';
import { Button, Waiting } from '@ade/ui';
import { useEffect, useState } from 'react';
import { host } from '../../lib/bridge.ts';
import { displayName, useLandings } from '../../lib/landings.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { Modal } from '../Modal.tsx';

const CHANGED_NOTE = 'Take back by hand, or tick to try a three-way merge; this may leave conflict markers in the file. Nothing is staged.';
const AGAIN_NOTE = 'Changed since it was taken back. Tick to try a three-way merge; this may leave conflict markers in the file. Nothing is staged.';

/**
 * RV-22 Take back and Land again: every file of the landing with its verdict (Clean ticked, Changed since unticked,
 * Already taken back disabled), then one confirmation. Nothing is committed; other landings and the user's own
 * edits to other lines stay.
 */
export function TakeBackDialog({ workspaceId, landing, direction, onClose }: { workspaceId: string; landing: Landing; direction: 'back' | 'again' | null; onClose: () => void }) {
  const toast = useStore((s) => s.toast);
  const [preview, setPreview] = useState<TakeBackPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const open = direction !== null;

  useEffect(() => {
    if (!direction) return;
    let live = true;
    setPreview(null);
    setError(null);
    host
      .call('landings.takeBackPreview', { workspaceId, landingId: landing.id, direction })
      .then((p) => {
        if (!live) return;
        setPreview(p);
        setTicked(new Set(p.files.filter((f) => f.verdict === 'clean').map((f) => f.path)));
      })
      .catch((err: Error) => live && setError(err.message));
    return () => {
      live = false;
    };
  }, [direction, workspaceId, landing.id]);

  const name = displayName(landing);
  const back = direction !== 'again';
  const n = ticked.size;
  const files = `${n} ${n === 1 ? 'file' : 'files'}`;
  const toggle = (path: string) =>
    setTicked((t) => {
      const next = new Set(t);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const confirm = async () => {
    setBusy(true);
    const res = await attempt(() => host.call(back ? 'landings.takeBack' : 'landings.landAgain', { workspaceId, landingId: landing.id, paths: [...ticked] }));
    setBusy(false);
    if (!res) return;
    const failed = res.files.filter((f) => f.how === 'failed');
    const conflicts = res.files.filter((f) => f.how === 'conflict');
    for (const f of failed) toast(`${f.path}: ${f.message ?? 'Left as it was.'}`, 'danger');
    for (const f of conflicts) toast(`${f.path}: ${f.message ?? 'Conflict markers left in the file.'}`);
    const done = res.files.length - failed.length;
    toast(back ? `Took back ${done} ${done === 1 ? 'file' : 'files'}. Nothing was committed.` : `Landed ${done} ${done === 1 ? 'file' : 'files'} again. Nothing was committed.`);
    await useLandings.getState().load(workspaceId).catch(() => undefined);
    onClose();
  };

  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && !busy && onClose()}
      title={back ? `Take back ${name}'s landing?` : `Land ${name}'s landing again?`}
      description={
        back
          ? 'These changes are removed from your checkout as uncommitted changes. Nothing is committed. Other landings and your own edits to other lines stay.'
          : 'These changes go back into your checkout as uncommitted changes. Nothing is committed. Other landings and your own edits to other lines stay.'
      }
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" busy={busy} disabled={!n || !!preview?.blocked} onClick={() => void confirm()}>
            {back ? `Take back ${files}` : `Land ${files} again`}
          </Button>
        </>
      }
    >
      {error ? (
        <p className="m-0 font-semibold">{error}</p>
      ) : !preview ? (
        <Waiting>Comparing each file with how it landed</Waiting>
      ) : (
        <div className="flex flex-col gap-3">
          {preview.blocked ? <p className="m-0 font-semibold">{preview.blocked}</p> : null}
          <p className="m-0 text-ink-muted">A snapshot of your checkout is kept first.</p>
          <ul className="m-0 flex list-none flex-col gap-2 p-0" aria-label="Files">
            {preview.files.map((f) => {
              const id = `takeback-${f.path}`;
              const already = f.verdict === 'already';
              return (
                <li key={f.path} className="flex items-start gap-2">
                  <input id={id} type="checkbox" className="mt-0.5 size-4 shrink-0 accent-[var(--accent)]" checked={!already && ticked.has(f.path)} disabled={already} onChange={() => toggle(f.path)} />
                  <label htmlFor={id} className="flex min-w-0 flex-col gap-0.5">
                    <span className="font-mono text-[12px] break-all">{f.path}</span>
                    <span className="text-[12px] text-ink-muted">
                      {f.verdict === 'clean' ? 'Clean' : already ? (back ? 'Already taken back' : 'Already landed') : `Changed since. ${back ? CHANGED_NOTE : AGAIN_NOTE}`}
                    </span>
                    {back && f.committed && !already ? <span className="text-[12px] text-ink-muted">Committed in {f.committed.slice(0, 7)}; your commit stays, the reversal is uncommitted.</span> : null}
                  </label>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Modal>
  );
}
