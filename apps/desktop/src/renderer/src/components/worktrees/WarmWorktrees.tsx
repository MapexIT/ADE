import type { WarmView } from '@ade/contracts';
import { bytesText, worktreeAgo } from '@ade/session-core';
import { Button } from '@ade/ui';
import { Flame, Trash2 } from 'lucide-react';
import { host } from '../../lib/bridge.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { inputClass } from '../Modal.tsx';
import { Tooltip } from '../Tooltip.tsx';

const COUNTS = [0, 1, 2, 3] as const;

/**
 * CN-14 Warm worktrees: how many spare worktrees this workspace keeps, each with its size, age and whether its setup
 * still matches the checkout. Spares are not sessions. Off for remote workspaces in this version, and it says so.
 */
export function WarmWorktrees({ workspaceId, warm }: { workspaceId: string; warm: WarmView | null | undefined }) {
  const toast = useStore((s) => s.toast);
  if (!warm) return null;
  const now = Date.now();
  const setCount = (count: number) => void attempt(() => host.call('worktrees.warm.set', { workspaceId, count }));
  const remove = (id: string) =>
    void attempt(() => host.call('worktrees.warm.remove', { workspaceId, id })).then((ok) => {
      if (ok) toast('Spare worktree removed.');
    });
  return (
    <section aria-labelledby="warm-worktrees-heading" className="flex flex-col gap-2 border-t border-line px-4 py-3" data-testid="warm-worktrees">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 id="warm-worktrees-heading" className="m-0 flex items-center gap-2 text-[13px] font-semibold">
          <Flame className="size-4 text-accent" aria-hidden="true" />
          Warm worktrees
        </h2>
        <label className="flex items-center gap-2 text-[12px] text-ink-muted">
          Spare worktrees
          <select
            value={warm.count}
            disabled={!warm.available}
            onChange={(e) => setCount(Number(e.target.value))}
            className={`${inputClass} min-h-9`}
            aria-describedby="warm-worktrees-hint"
            data-testid="warm-count"
          >
            {COUNTS.map((n) => (
              <option key={n} value={n}>
                {n === 0 ? 'None' : n}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p id="warm-worktrees-hint" className="m-0 text-[12px] text-ink-muted">
        A spare has the workspace setup done, so a session or a check starts without waiting for it. Spares are made only while no agent is starting or working and the computer is not on battery. Files on the copy list, such as .env, are copied when a spare is used, never kept in one. Spares are not sessions.
      </p>
      {warm.note ? (
        <p className="m-0 text-[12px] text-ink" aria-live="polite" data-testid="warm-note">
          {warm.note}
        </p>
      ) : null}
      {warm.spares.length ? (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {warm.spares.map((s) => (
            <li key={s.id} className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1 rounded-[var(--radius-small)] border border-line bg-surface-sunken/50 px-3 py-1.5" data-testid="warm-spare">
              <span className="min-w-0 flex-1">
                <span className={`block text-[12px] ${s.stale ? 'font-semibold text-ink' : 'text-ink-muted'}`}>{s.stateText}</span>
                <Tooltip label={s.path}>
                  <span className="block truncate font-mono text-[12px]">{s.path}</span>
                </Tooltip>
              </span>
              <span className="text-[12px] text-ink-muted">
                {[s.bytes !== null ? bytesText(s.bytes) : s.state === 'preparing' ? null : 'Size not measured', `made ${worktreeAgo(Math.max(0, now - Date.parse(s.createdAt)))}`, `at ${s.commit.slice(0, 8)}`].filter(Boolean).join(' · ')}
              </span>
              <Button size="dense" variant="ghost" icon={<Trash2 className="size-4" aria-hidden="true" />} onClick={() => remove(s.id)} aria-label={`Remove spare worktree ${s.path}`}>
                {s.state === 'preparing' ? 'Stop and remove' : 'Remove'}
              </Button>
            </li>
          ))}
        </ul>
      ) : warm.available && warm.count === 0 ? null : (
        <p className="m-0 text-[12px] text-ink-muted">No spare worktree yet.</p>
      )}
    </section>
  );
}
