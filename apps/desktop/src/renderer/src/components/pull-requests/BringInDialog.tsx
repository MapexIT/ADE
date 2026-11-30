import { Download, MessageSquareText } from 'lucide-react';
import type { PrRemoteCommits, PrRow } from '@ade/contracts';
import { Button, Waiting } from '@ade/ui';
import { useEffect, useState } from 'react';
import { host } from '../../lib/bridge.ts';
import { mergeRequest } from '../../lib/pull-requests.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { Modal } from '../Modal.tsx';

/** "renovate[bot]" reads "renovate (bot)". */
const authorWords = (author: string, bot: boolean) => (bot ? `${author.replace(/\[bot\]$/, '')} (bot)` : author);

/** Leaves "Ask the agent to merge" in the session's message box, for the user to edit and send. */
export function askAgentToMerge(row: PrRow, files: readonly string[] = []) {
  const s = useStore.getState();
  s.set({ composerDraft: { sessionId: row.sessionId, text: mergeRequest(row, files) } });
  s.selectSession(row.sessionId);
  s.setTab('sessions');
}

/**
 * RV-19: Bring into the worktree. Lists the commits on GitHub the worktree lacks and the files they change. Confirm
 * takes a checkpoint and fast-forwards the worktree; when uncommitted changes overlap those files, or both sides
 * moved, nothing is changed and the dialog says why.
 */
export function BringInDialog({ row, onClose }: { row: PrRow; onClose: () => void }) {
  const toast = useStore((s) => s.toast);
  const [info, setInfo] = useState<PrRemoteCommits | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const sessionId = row.sessionId;
  useEffect(() => {
    let live = true;
    host
      .call('pullRequests.remoteCommits', { sessionId })
      .then((r) => {
        if (!live) return;
        setInfo(r);
        setBlocked(r.blocked);
      })
      .catch((err: Error) => live && setFailed(err.message));
    return () => {
      live = false;
    };
  }, [sessionId]);
  const n = info?.commits.length ?? 0;
  const confirm = async () => {
    setBusy(true);
    const res = await attempt(() => host.call('pullRequests.bringIn', { sessionId: row.sessionId }));
    setBusy(false);
    if (!res) return;
    if (!res.ok) return setBlocked(res.blocked);
    toast(`Brought ${n} commit${n === 1 ? '' : 's'} into the worktree. Review marks the touched files as changed since review.`);
    onClose();
  };
  const stuck = !!info && (info.diverged || blocked.length > 0);
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      wide
      title={info?.diverged ? 'GitHub and the worktree have diverged' : 'Bring commits from GitHub into the worktree'}
      description={`#${row.number ?? ''} ${row.title} · ${row.branch}`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          {stuck ? (
            <Button
              variant="primary"
              icon={<MessageSquareText className="size-4" aria-hidden="true" />}
              onClick={() => {
                askAgentToMerge(row, info?.files ?? []);
                onClose();
              }}
            >
              Ask the agent to merge
            </Button>
          ) : (
            <Button variant="primary" icon={<Download className="size-4" aria-hidden="true" />} busy={busy} disabled={!n} onClick={() => void confirm()}>
              Bring in {n} commit{n === 1 ? '' : 's'}
            </Button>
          )}
        </>
      }
    >
      {failed ? <p className="m-0 text-ink">{failed}</p> : null}
      {!info && !failed ? <Waiting>Fetching the branch from GitHub</Waiting> : null}
      {info ? (
        <div className="flex flex-col gap-3">
          {info.diverged ? (
            <p className="m-0 text-ink">The worktree has commits GitHub does not have, and GitHub has commits the worktree does not have (a force push reads the same). ADE never fast-forwards over that; ask the agent to merge instead.</p>
          ) : blocked.length ? (
            <div role="alert" className="flex flex-col gap-1 rounded-[var(--radius)] border border-accent p-2">
              <span className="font-semibold">Nothing was changed: uncommitted changes in the worktree touch the same files.</span>
              <ul className="m-0 pl-5 font-mono text-[12px]">
                {blocked.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="m-0 text-ink-muted">ADE takes a checkpoint first, then fast-forwards the worktree. Uncommitted changes to other files stay as they are.</p>
          )}
          <section aria-label="Commits on GitHub" className="flex flex-col gap-1">
            <span className="font-semibold">
              {n} commit{n === 1 ? '' : 's'} on GitHub
            </span>
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {info.commits.map((c) => (
                <li key={c.sha} className="flex flex-wrap items-baseline gap-2">
                  <span className="font-mono text-[12px] text-ink-muted">{c.sha.slice(0, 7)}</span>
                  <span>{c.subject}</span>
                  <span className="text-[12px] text-ink-muted">
                    {authorWords(c.author, c.bot)} · {c.time ? new Date(c.time).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : ''}
                  </span>
                </li>
              ))}
            </ul>
          </section>
          <section aria-label="Files they change" className="flex flex-col gap-1">
            <span className="font-semibold">
              {info.files.length} file{info.files.length === 1 ? '' : 's'}
            </span>
            <ul className="m-0 max-h-40 overflow-auto pl-5 font-mono text-[12px]">
              {info.files.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          </section>
        </div>
      ) : null}
    </Modal>
  );
}
