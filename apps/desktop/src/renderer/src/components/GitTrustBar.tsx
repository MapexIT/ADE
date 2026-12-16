import { useEffect, useState } from 'react';
import { PowerOff, ShieldAlert, ShieldCheck } from 'lucide-react';
import { Badge, Button } from '@ade/ui';
import type { GitTrustItem } from '@ade/contracts';
import { host } from '../lib/bridge.ts';
import { attempt, useStore } from '../lib/store.ts';
import { Modal } from './Modal.tsx';

/**
 * CN-13: shown while a Git setting or hook that can run a program was added to the repository and waits for the user.
 * ADE runs no Git there until then, because an agent may have added it to get code run outside its sandbox.
 */
export function GitTrustBar() {
  const workspaceId = useStore((s) => s.workspaceId);
  const connected = useStore((s) => s.connection.host);
  const [items, setItems] = useState<GitTrustItem[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setItems([]);
    if (!workspaceId || !connected) return;
    let current = true;
    const load = () => void host.call('git.untrusted', { workspaceId }).then((list) => current && setItems(list), () => undefined);
    load();
    const off = host.on('gitTrust.changed', load);
    return () => {
      current = false;
      off();
    };
  }, [workspaceId, connected]);

  if (!items.length || !workspaceId) return null;
  const answer = async (ids: string[], how: 'trust' | 'turn-off') => {
    setBusy(true);
    const left = await attempt(() => host.call('git.answerUntrusted', { workspaceId, ids, how }));
    setBusy(false);
    if (!left) return;
    setItems(left);
    if (!left.length) setOpen(false);
  };
  const count = `${items.length} Git ${items.length === 1 ? 'setting or hook that' : 'settings or hooks that'}`;
  return (
    <>
      <div role="alert" className="ade-fade-in flex flex-wrap items-center gap-3 border-b border-attention-line bg-attention-tint px-4 py-2" data-testid="git-trust-bar">
        <ShieldAlert className="size-4 shrink-0 text-attention" aria-hidden="true" />
        <span className="min-w-0 flex-1 text-ink">{count} can run programs {items.length === 1 ? 'was' : 'were'} added to this repository. ADE holds back Git until you have looked.</span>
        <Button size="dense" variant="attention" onClick={() => setOpen(true)}>
          Look at {items.length === 1 ? 'it' : 'them'}
        </Button>
      </div>
      <Modal
        open={open}
        onOpenChange={setOpen}
        title="Git settings and hooks that run programs"
        description="Git starts these by itself, outside any sandbox. Trust the ones you or your tools added (husky, Git LFS). If an agent added one you do not know, turn it off."
        footer={
          <Button busy={busy} onClick={() => void answer(items.map((i) => i.id), 'trust')} icon={<ShieldCheck className="size-4" aria-hidden="true" />}>
            Trust {items.length === 1 ? 'it' : `all ${items.length}`}
          </Button>
        }
      >
        <ul className="m-0 flex list-none flex-col gap-2 p-0" aria-label="Waiting for you">
          {items.map((i) => (
            <li key={`${i.id} ${i.file}`} className="flex flex-wrap items-center gap-2 rounded-[var(--radius)] border border-line bg-surface px-3 py-2">
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex items-center gap-2 font-semibold">
                  <Badge>{i.kind === 'hook' ? 'Hook' : 'Setting'}</Badge>
                  <span className="min-w-0 break-all font-mono text-[12.5px]">{i.name}</span>
                </span>
                {i.runs ? <pre className="m-0 max-h-24 overflow-auto whitespace-pre-wrap break-all font-mono text-[12px] text-ink">{i.runs}</pre> : null}
                <span className="break-all font-mono text-[11px] text-ink-muted">{i.file}</span>
                {i.canTurnOff ? null : <span className="text-[12px] text-ink-muted">A file of the project. To undo it, change the file in its session.</span>}
              </div>
              <Button size="dense" variant="ghost" disabled={busy} onClick={() => void answer([i.id], 'trust')} icon={<ShieldCheck className="size-4" aria-hidden="true" />}>
                Trust
              </Button>
              {i.canTurnOff ? (
                <Button size="dense" variant="ghost" disabled={busy} onClick={() => void answer([i.id], 'turn-off')} icon={<PowerOff className="size-4" aria-hidden="true" />}>
                  Turn off
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      </Modal>
    </>
  );
}
