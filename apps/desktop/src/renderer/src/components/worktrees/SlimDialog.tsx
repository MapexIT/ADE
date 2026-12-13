import type { SlimPreview, WorktreeRow } from '@ade/contracts';
import { bytesText } from '@ade/session-core';
import { Button, Waiting } from '@ade/ui';
import { useEffect, useState } from 'react';
import { host } from '../../lib/bridge.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { sessionTerminals } from '../../lib/worktrees.ts';
import { Modal } from '../Modal.tsx';
import { Tooltip } from '../Tooltip.tsx';

/**
 * CN-11 Slim: a preview of the ignored folders of one or more idle worktrees, then one confirmation. Exactly the
 * listed folders are deleted; loose ignored files, tracked and untracked files, the branch and the session stay.
 */
export function SlimDialog({ workspaceId, rows, onClose }: { workspaceId: string; rows: WorktreeRow[]; onClose: () => void }) {
  const toast = useStore((s) => s.toast);
  const [previews, setPreviews] = useState<SlimPreview[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const open = rows.length > 0;
  const key = rows.map((r) => r.sessionId).join(',');

  useEffect(() => {
    if (!open) return;
    let live = true;
    setPreviews(null);
    setError(null);
    host
      .call('worktrees.slimPreview', { workspaceId, sessionIds: rows.flatMap((r) => (r.sessionId ? [r.sessionId] : [])), terminals: sessionTerminals() })
      .then((p) => live && setPreviews(p))
      .catch((err: Error) => live && setError(err.message));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, key, workspaceId]);

  const total = previews?.reduce((n, p) => n + p.totalBytes, 0) ?? 0;
  const items = previews?.filter((p) => p.folders.length) ?? [];
  const title = (sessionId: string) => rows.find((r) => r.sessionId === sessionId)?.title ?? sessionId;

  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && !busy && onClose()}
      title={rows.length > 1 ? `Slim ${rows.length} worktrees?` : `Slim ${rows[0]?.title ?? 'this worktree'}?`}
      description="Deletes the folders Git ignores (dependencies, build output). Every tracked and untracked file, the branch and the session stay."
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Keep it
          </Button>
          <Button
            variant="primary"
            busy={busy}
            disabled={!items.length}
            onClick={async () => {
              setBusy(true);
              const res = await attempt(() => host.call('worktrees.slim', { workspaceId, terminals: sessionTerminals(), items: items.map((p) => ({ sessionId: p.sessionId, folders: p.folders.map((f) => f.path) })) }));
              setBusy(false);
              if (!res) return;
              for (const r of res.refused) toast(r, 'danger');
              toast(`${bytesText(res.freedBytes)} freed. Setup runs before the next prompt.`);
              onClose();
            }}
          >
            {items.length ? `Delete ${bytesText(total)}` : 'Nothing to slim'}
          </Button>
        </>
      }
    >
      {error ? (
        <p className="m-0 font-semibold text-danger">{error}</p>
      ) : !previews ? (
        <Waiting>Finding the ignored folders and their sizes</Waiting>
      ) : (
        <div className="flex flex-col gap-4">
          {previews.map((p) => (
            <section key={p.sessionId} aria-label={title(p.sessionId)} className="flex flex-col gap-1.5">
              {rows.length > 1 ? <h3 className="m-0 text-[13px] font-semibold">{title(p.sessionId)}</h3> : null}
              {p.folders.length ? (
                <ul className="m-0 flex list-none flex-col gap-1 p-0">
                  {p.folders.map((f) => (
                    <li key={f.path} className="flex items-baseline justify-between gap-3 font-mono text-[12px]">
                      <Tooltip label={f.path}><span className="min-w-0 truncate">
                        {f.path}
                      </span></Tooltip>
                      <span className="shrink-0 text-ink-muted tabular-nums">{bytesText(f.bytes)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="m-0 text-ink-muted">No ignored folder of 1 MB or more.</p>
              )}
            </section>
          ))}
          <p className="m-0 font-semibold">Total: {bytesText(total)}</p>
          <p className="m-0 text-ink-muted">Deleted folders come back only if your setup or build recreates them. Setup runs before the session's next prompt. Loose ignored files, such as a copied .env, are never deleted.</p>
        </div>
      )}
    </Modal>
  );
}
