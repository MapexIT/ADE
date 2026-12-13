import type { Landing, TryRun, TrySide } from '@ade/contracts';
import { Button, Waiting } from '@ade/ui';
import { X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { host } from '../../lib/bridge.ts';
import { displayName, elapsedText, useLandings } from '../../lib/landings.ts';
import { attempt } from '../../lib/store.ts';
import { Modal } from '../Modal.tsx';
import { Tooltip } from '../Tooltip.tsx';

const sideText = (s: TrySide | null) => (!s ? 'Did not run' : s.exitCode === 0 ? 'Passes' : s.exitCode === null ? 'Could not run' : `Fails${s.problems.length ? ` (${s.problems.length})` : ''}`);
const ROW_WORDS = { gone: 'Gone without it', still: 'Still there', new: 'New without it' } as const;

/** RV-22: the result of a Try without or "Which landing broke it?" run, in the detail under the actions. */
export function TryWithoutPanel({ workspaceId, run, landingId, nameOf }: { workspaceId: string; run: TryRun; landingId: string; nameOf: (id: string) => string | null }) {
  const [now, setNow] = useState(() => Date.now());
  const running = run.status === 'running';
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);
  const outcome = run.kind === 'culprit' ? run.outcomes.find((o) => o.landingIds.includes(landingId)) : run.outcomes[0];
  const title = run.kind === 'culprit' ? 'Which landing broke it?' : 'Try without';
  const unclean = outcome?.unclean ?? [];

  return (
    <section aria-label={title} className="ade-fade-in flex flex-col gap-2 border-b border-line px-4 py-3">
      <h3 className="m-0 flex items-center gap-2 text-[13px] font-semibold">
        {title}
        <span className="text-[12px] font-normal text-ink-muted">{run.sandboxed ? 'Sandboxed' : 'Not sandboxed'}</span>
      </h3>
      {running ? (
        <div className="flex flex-wrap items-center gap-3">
          <Waiting>
            {run.step}… {elapsedText(run.startedAt, now)}
          </Waiting>
          <Button size="dense" variant="ghost" icon={<X className="size-4" aria-hidden="true" />} onClick={() => void attempt(() => host.call('landings.cancel', { workspaceId }))}>
            Cancel
          </Button>
        </div>
      ) : null}
      {run.status === 'failed' ? <p className="m-0 font-semibold">The run stopped: {run.error}</p> : null}
      {run.kind === 'culprit' ? (
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-[12px]">
          {run.outcomes.map((o) => (
            <li key={o.landingIds.join(',')} className={o.landingIds.includes(landingId) ? 'font-semibold text-ink' : 'text-ink-muted'}>
              {nameOf(o.landingIds[0]!) ?? 'A landing'}: {o.verdict}
            </li>
          ))}
        </ul>
      ) : null}
      {unclean.length ? (
        <p className="m-0">
          Cannot be taken out cleanly: {unclean.map((u) => `${nameOf(u.landingId) ?? 'a landing'} (${u.files.join(', ')})`).join('; ')}
        </p>
      ) : null}
      {outcome && !unclean.length
        ? outcome.checks.map((c) => {
            const w = run.with.find((x) => x.configId === c.configId)?.side ?? null;
            return (
              <div key={c.configId} className="flex flex-col gap-0.5">
                <p className="m-0">
                  <span className="font-semibold">{c.name}</span> · With it: {sideText(w)} · Without it: {sideText(c.without)}
                </p>
                {c.rows.length ? (
                  <ul className="m-0 flex list-none flex-col gap-0.5 p-0 pl-3 text-[12px]">
                    {c.rows.map((r, i) => (
                      <li key={`${r.name}-${i}`} className="flex gap-2">
                        <Tooltip label={r.name}><span className="min-w-0 truncate font-mono">
                          {r.name}
                        </span></Tooltip>
                        <span className="shrink-0 text-ink-muted">{ROW_WORDS[r.verdict]}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {run.kind === 'try' ? <p className="m-0 text-[12px] text-ink-muted">{c.verdict}</p> : null}
              </div>
            );
          })
        : null}
      <p className="m-0 font-semibold" aria-live="polite" data-testid="try-verdict">
        {running ? '' : run.verdict}
      </p>
    </section>
  );
}

/** RV-22: choose the checks for Try without; the landings are the ticked ones (or the one selected). */
export function TryWithoutDialog({ workspaceId, open, landings, checks, onClose }: { workspaceId: string; open: boolean; landings: Landing[]; checks: { id: string; name: string }[]; onClose: () => void }) {
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (open) setChosen(new Set(checks.map((c) => c.id)));
  }, [open, checks]);
  const who = landings.length === 1 ? `${displayName(landings[0]!)}'s landing` : `${landings.length} landings`;
  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={`Try without ${who}?`}
      description="ADE copies your checkout as it is now into a temporary worktree outside the repository, runs workspace setup and each check, takes the landings out, runs each check again and removes the worktree. Your checkout is not touched."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!chosen.size || !landings.length}
            onClick={() =>
              void attempt(async () => {
                const run = await host.call('landings.tryWithout', { workspaceId, landingIds: landings.map((l) => l.id), configIds: [...chosen] });
                useLandings.setState((s) => ({ runs: { ...s.runs, [workspaceId]: run } }));
                onClose();
              })
            }
          >
            Run {chosen.size} {chosen.size === 1 ? 'check' : 'checks'}
          </Button>
        </>
      }
    >
      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="mb-2 text-[12px] font-semibold text-ink-muted">Checks</legend>
        {checks.map((c) => (
          <label key={c.id} className="flex items-center gap-2">
            <input
              type="checkbox"
              className="size-4 accent-[var(--accent)]"
              checked={chosen.has(c.id)}
              onChange={() =>
                setChosen((s) => {
                  const next = new Set(s);
                  if (next.has(c.id)) next.delete(c.id);
                  else next.add(c.id);
                  return next;
                })
              }
            />
            {c.name}
          </label>
        ))}
      </fieldset>
    </Modal>
  );
}
