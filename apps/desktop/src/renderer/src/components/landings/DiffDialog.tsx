import type { Landing, LandingPatch } from '@ade/contracts';
import { Button, cx, Waiting } from '@ade/ui';
import { useEffect, useState } from 'react';
import { host } from '../../lib/bridge.ts';
import { languageOf } from '../../lib/format.ts';
import { EDITOR_OPTIONS } from '../../lib/monaco.ts';
import { Modal } from '../Modal.tsx';
import { SafeDiffEditor } from '../SafeDiffEditor.tsx';
import { Tooltip } from '../Tooltip.tsx';

/** RV-22 Open diff: each landed file as it was in the checkout before and right after it landed, read-only. */
export function DiffDialog({ workspaceId, landing, onClose }: { workspaceId: string; landing: Landing | null; onClose: () => void }) {
  const [path, setPath] = useState<string | null>(null);
  const [diff, setDiff] = useState<LandingPatch['diff']>(null);
  const [error, setError] = useState<string | null>(null);
  const current = path ?? landing?.files[0]?.path ?? null;

  useEffect(() => {
    if (!landing) setPath(null);
  }, [landing]);

  useEffect(() => {
    if (!landing || !current) return;
    let live = true;
    setDiff(null);
    setError(null);
    host
      .call('landings.patch', { workspaceId, landingId: landing.id, path: current })
      .then((p) => live && setDiff(p.diff))
      .catch((err: Error) => live && setError(err.message));
    return () => {
      live = false;
    };
  }, [landing, current, workspaceId]);

  return (
    <Modal open={!!landing} onOpenChange={(o) => !o && onClose()} title={landing ? `Diff of ${landing.title}` : 'Diff'} description="Each file before and right after it landed. Read-only." wide footer={<Button onClick={onClose}>Close</Button>}>
      <div className="flex h-[60vh] min-h-0 gap-3">
        <ul className="m-0 flex w-56 shrink-0 list-none flex-col gap-0.5 overflow-auto p-0" aria-label="Landed files">
          {landing?.files.map((f) => (
            <li key={f.path}>
              <Tooltip label={f.path}><button
                type="button"
                aria-current={f.path === current ? 'true' : undefined}
                onClick={() => setPath(f.path)}
                className={cx('w-full truncate rounded-[var(--radius-small)] px-2 py-1 text-left font-mono text-[12px] hover:bg-surface-raised', f.path === current && 'bg-accent-tint')}
              >
                {f.path}
              </button></Tooltip>
            </li>
          ))}
        </ul>
        <div className="min-w-0 flex-1">
          {error ? (
            <p className="m-0 font-semibold">{error}</p>
          ) : !diff ? (
            <Waiting>Loading the diff</Waiting>
          ) : diff.binary ? (
            <p className="m-0 text-ink-muted">A binary file; its contents are not shown.</p>
          ) : (
            <SafeDiffEditor height="100%" theme="ade-dark" original={diff.oldText} modified={diff.newText} language={languageOf(diff.path)} options={{ ...EDITOR_OPTIONS, readOnly: true, originalEditable: false }} />
          )}
        </div>
      </div>
    </Modal>
  );
}
