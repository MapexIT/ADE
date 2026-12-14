import { Eye, RefreshCw, TestTube, Undo2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@ade/ui';
import { trialBannerText, type Session, type TrialFile, type TrialPreflight, type TrialSeenEdit, type TrialStopChoice } from '@ade/contracts';
import { host } from '../lib/bridge.ts';
import { attempt, currentWorkspace, useStore } from '../lib/store.ts';
import { fileWords, followTrial, turnWords, useTrial } from '../lib/trial.ts';
import { Modal } from './Modal.tsx';

const CHANGE_WORDS = { added: 'Added', modified: 'Changed', deleted: 'Deleted' } as const;

function FileList({ label, files }: { label: string; files: { path: string; note: string }[] }) {
  return (
    <ul aria-label={label} className="m-0 flex max-h-56 list-none flex-col gap-1 overflow-auto rounded-[var(--radius)] border border-line bg-bg p-2">
      {files.map((f) => (
        <li key={f.path} className="flex items-baseline gap-2">
          <span className="font-mono text-[12px] text-ink">{f.path}</span>
          <span className="text-[12px] text-ink-muted">{f.note}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * RV-26: on every page while the checkout shows a trial, under the top bar: what it shows, "Update to turn M" when
 * the session has a newer ended turn, and "Stop trying". Both are presses; nothing updates the checkout by itself.
 */
export function TrialBanner() {
  const workspaceId = useStore((s) => s.workspaceId);
  const remote = useStore((s) => !!currentWorkspace(s)?.remote);
  const trial = useTrial((s) => (workspaceId ? s.trials[workspaceId] : null) ?? null);
  const [busy, setBusy] = useState<'update' | 'stop' | null>(null);
  const [edited, setEdited] = useState<{ files: TrialFile[]; more: number; seen: TrialSeenEdit[]; refused: string | null } | null>(null);
  useEffect(() => followTrial(), []);
  useEffect(() => {
    if (workspaceId && !remote) void useTrial.getState().load(workspaceId).catch(() => undefined);
  }, [workspaceId, remote]);
  if (!trial || !workspaceId) return null;

  const stop = async (choice: TrialStopChoice | null) => {
    setBusy('stop');
    try {
      // Throw away sends the list the user saw; the host discards exactly those edits or answers with a fresh list.
      const res = await attempt(() => host.call('trial.stop', choice === 'throw-away' ? { workspaceId, choice, seen: edited?.seen ?? [] } : { workspaceId, choice }));
      if (!res) return;
      if (!res.stopped) return setEdited({ files: res.edited, more: res.moreEdited, seen: res.seen, refused: res.refused });
      setEdited(null);
      useStore
        .getState()
        .toast(
          res.outcome === 'kept-in-session'
            ? 'Stopped trying. Your edits are in the session; your checkout is back as it was.'
            : res.outcome === 'kept-in-checkout'
              ? 'Stopped trying. Your edits stayed in your checkout; the rest is back as it was.'
              : 'Stopped trying. Your checkout is back as it was.',
        );
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <div role="region" aria-label="Trial in your checkout" className="flex flex-wrap items-center gap-3 border-b border-accent bg-accent-tint px-4 py-2">
        <TestTube className="size-4 shrink-0 text-accent-soft" aria-hidden="true" />
        <span className="min-w-0 flex-1" data-testid="trial-banner-text">
          <span className="font-semibold">{trialBannerText(trial)}</span>
          {trial.leftOver ? (
            <span className="text-ink-muted">
              {' '}
              ({trial.sessionName} at {turnWords(trial.turnNumber)}). Stop puts your checkout back as it was before.
            </span>
          ) : (
            <span className="text-ink-muted"> · {fileWords(trial.files.length)}, not committed</span>
          )}
        </span>
        {trial.newerTurn !== null && !trial.leftOver ? (
          <Button
            size="dense"
            busy={busy === 'update'}
            disabled={busy !== null}
            icon={<RefreshCw className="size-4" aria-hidden="true" />}
            onClick={() => {
              setBusy('update');
              void attempt(() => host.call('trial.update', { workspaceId })).finally(() => setBusy(null));
            }}
          >
            Update to turn {trial.newerTurn}
          </Button>
        ) : null}
        <Button size="dense" variant="primary" busy={busy === 'stop'} disabled={busy !== null} icon={<Undo2 className="size-4" aria-hidden="true" />} onClick={() => void stop(null)}>
          Stop trying
        </Button>
      </div>
      <StopDialog open={!!edited} files={edited?.files ?? []} more={edited?.more ?? 0} refused={edited?.refused ?? null} canKeepInSession={trial.sessionTakesEdits} busy={busy === 'stop'} onChoose={(c) => void stop(c)} onClose={() => setEdited(null)} />
    </>
  );
}

/** Stop with edits made in the checkout during the trial: three choices; Throw away needs a second press. */
function StopDialog({
  open,
  files,
  more,
  refused,
  canKeepInSession,
  busy,
  onChoose,
  onClose,
}: {
  open: boolean;
  files: TrialFile[];
  more: number;
  /** Why Throw away was refused (a file changed after the list was made); the list is then the fresh one. */
  refused: string | null;
  canKeepInSession: boolean;
  busy: boolean;
  onChoose: (choice: TrialStopChoice) => void;
  onClose: () => void;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);
  useEffect(() => {
    if (!open) setArmed(false);
  }, [open]);
  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && !busy && onClose()}
      title="Files changed in your checkout during the trial"
      description="Choose what happens to them. Every other file goes back to how it was before the trial."
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Keep trying
          </Button>
          <Button variant={armed ? 'attention' : 'danger'} disabled={busy} aria-live="polite" onClick={() => {
              // Disarmed on the press, so a refusal (a file changed after the list was made) asks for two presses again.
              if (armed) {
                setArmed(false);
                onChoose('throw-away');
              } else setArmed(true);
            }}>
            {armed ? 'Throw away my edits' : 'Throw away'}
          </Button>
          <Button disabled={busy} onClick={() => onChoose('keep-in-checkout')}>
            Keep in checkout
          </Button>
          <Button variant="primary" busy={busy} disabled={busy || !canKeepInSession} onClick={() => onChoose('keep-in-session')}>
            Keep as my edits in the session
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-ink">
        {refused ? (
          <p role="alert" className="m-0 font-semibold text-attention">
            {refused}
          </p>
        ) : null}
        <FileList label="Changed during the trial" files={files.map((f) => ({ path: f.path, note: CHANGE_WORDS[f.change] }))} />
        {more ? <p className="m-0 text-ink-muted">And {fileWords(more)} more.</p> : null}
        <p className="m-0 text-[12px] text-ink-muted">
          {canKeepInSession ? 'Keep as my edits in the session writes them into the session’s worktree, as your edits.' : 'The session cannot take edits now: it has ended or a turn is running.'}{' '}
          {armed ? 'Press Throw away my edits within 4 seconds to confirm.' : 'Throw away needs two presses.'}
        </p>
      </div>
    </Modal>
  );
}

/**
 * RV-26: "Try in checkout" in Review, for the session's latest state or the turn picked in Review. Disabled with
 * the reason in words; a press opens the preflight, and only its confirm writes to the checkout.
 */
export function TryInCheckoutButton({ session, turnIndex }: { session: Session; turnIndex: number | null }) {
  const trial = useTrial((s) => s.trials[session.workspaceId] ?? null);
  const [reason, setReason] = useState<string | null>(null);
  const [pre, setPre] = useState<TrialPreflight | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void host
      .call('trial.offer', { sessionId: session.id, turnIndex })
      .then((o) => live && setReason(o.reason))
      .catch((err: Error) => live && setReason(err.message));
    return () => {
      live = false;
    };
  }, [session.id, session.state, turnIndex, trial?.id, trial?.turnNumber]);

  const open = () => {
    setBusy(true);
    void attempt(() => host.call('trial.preflight', { sessionId: session.id, turnIndex }))
      .then((p) => p && setPre(p))
      .finally(() => setBusy(false));
  };
  const confirm = () => {
    setBusy(true);
    void attempt(() => host.call('trial.start', { sessionId: session.id, turnIndex }))
      .then((v) => {
        if (!v) return;
        setPre(null);
        useStore.getState().toast('Your checkout shows the session now. Stop trying puts it back.');
      })
      .finally(() => setBusy(false));
  };
  const blocked = pre?.blocked ?? (pre?.conflicts.length ? `${fileWords(pre.conflicts.length)} conflict with your checkout’s own changes. Nothing will be written.` : null);
  return (
    <>
      <Button icon={<Eye className="size-4" aria-hidden="true" />} busy={busy && !pre} disabled={!!reason || busy} aria-describedby={reason ? 'trial-reason' : undefined} onClick={open}>
        Try in checkout
      </Button>
      {reason ? (
        <span id="trial-reason" data-testid="trial-reason" className="basis-full text-right text-[12px] text-ink-muted">
          Try in checkout: {reason}
        </span>
      ) : null}
      <Modal
        open={!!pre}
        onOpenChange={(o) => !o && !busy && setPre(null)}
        title={pre ? `Try ${pre.sessionName} at ${turnWords(pre.turnNumber)} in your checkout?` : 'Try in checkout'}
        description="The changes are written into your checkout as uncommitted changes only. HEAD, the branch and staged files stay as they are, and nothing is committed. ADE keeps a snapshot first; Stop trying puts it back exactly."
        footer={
          <>
            <Button onClick={() => setPre(null)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="primary" busy={busy} disabled={busy || !!blocked} onClick={confirm}>
              Try in checkout
            </Button>
          </>
        }
      >
        {pre ? (
          <div className="flex flex-col gap-3 text-ink">
            {blocked ? (
              <p role="alert" className="m-0 font-semibold text-attention">
                {blocked}
              </p>
            ) : null}
            {pre.conflicts.length ? (
              <>
                <p className="m-0 font-semibold">Conflicts with your checkout ({pre.conflicts.length + pre.moreConflicts})</p>
                <FileList label="Conflicts" files={pre.conflicts.map((c) => ({ path: c.path, note: c.reason }))} />
              </>
            ) : null}
            {pre.files.length ? (
              <>
                <p className="m-0 font-semibold">Files to write ({pre.files.length + pre.moreFiles})</p>
                <FileList label="Files to write" files={pre.files.map((f) => ({ path: f.path, note: CHANGE_WORDS[f.change] }))} />
              </>
            ) : null}
          </div>
        ) : null}
      </Modal>
    </>
  );
}
