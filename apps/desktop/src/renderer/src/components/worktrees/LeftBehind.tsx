import type { WorktreeLeftover } from '@ade/contracts';
import { bytesText, worktreeAgo } from '@ade/session-core';
import { Button } from '@ade/ui';
import { ChevronRight, FolderX, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { host } from '../../lib/bridge.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { ArmedConfirm } from './ArmedConfirm.tsx';
import { Tooltip } from '../Tooltip.tsx';
import { PageEmblem } from '../ambient/PageEmblem.tsx';

const KIND_TEXT: Record<WorktreeLeftover['kind'], string> = {
  'folder-without-session': 'Folder without a session',
  'session-without-folder': 'Folder is gone',
  'prunable-record': 'Git record of a folder that is gone',
  temporary: 'Temporary worktree',
  'agent-worktree': 'Claude Code worktree',
};

/**
 * CN-11 Left behind: folders in ADE's worktree directory that no session owns, sessions whose folder is gone, Git
 * worktree records that can be pruned, ADE's own temporary worktrees, and Claude Code's worktrees in `.claude/worktrees` of
 * the repository and of the folder it is in. Closed (and says so) when empty.
 */
export function LeftBehind({ workspaceId, items }: { workspaceId: string; items: WorktreeLeftover[] }) {
  const toast = useStore((s) => s.toast);
  const [removing, setRemoving] = useState<WorktreeLeftover | null>(null);
  const prunable = items.filter((i) => i.kind === 'prunable-record').length;
  const now = Date.now();
  return (
    <details className="group border-t border-line">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 font-semibold outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent">
        <ChevronRight className="size-4 transition-transform duration-[var(--motion)] group-open:rotate-90" aria-hidden="true" />
        Left behind
        <span className="font-normal text-ink-muted">{items.length ? `${items.length} ${items.length === 1 ? 'item' : 'items'}` : 'Nothing left behind'}</span>
        <PageEmblem tab="worktrees" className="ml-auto" />
      </summary>
      {items.length ? (
        <div className="flex flex-col gap-2 px-4 pb-4">
          {prunable ? (
            <div className="flex items-center gap-2">
              <Button size="dense" onClick={() => void attempt(() => host.call('worktrees.prune', { workspaceId })).then((r) => r && toast(`${r.pruned} Git ${r.pruned === 1 ? 'record' : 'records'} pruned.`))}>
                Prune records ({prunable})
              </Button>
              <span className="text-[12px] text-ink-muted">Removes only Git's records of worktree folders that no longer exist (git worktree prune).</span>
            </div>
          ) : null}
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {items.map((i) => (
              <li key={`${i.kind}:${i.path}`} className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1 rounded-[var(--radius-small)] border border-line bg-surface-sunken/50 px-3 py-1.5">
                <FolderX className="size-4 shrink-0 text-ink-muted" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[12px] text-ink-muted">
                    {i.label && i.kind === 'temporary' ? `${KIND_TEXT[i.kind]} (${i.label})` : KIND_TEXT[i.kind]}
                    {i.label && (i.kind === 'session-without-folder' || i.kind === 'agent-worktree') ? ` · ${i.label}` : ''}
                  </span>
                  <Tooltip label={i.path}><span className="block truncate font-mono text-[12px]">
                    {i.path}
                  </span></Tooltip>
                </span>
                <span className="text-[12px] text-ink-muted">
                  {[
                    i.bytes !== null ? bytesText(i.bytes) : null,
                    i.ageMs !== null ? `last used ${worktreeAgo(i.ageMs)}` : null,
                    i.kind === 'agent-worktree' ? (i.changes === null || i.changes === undefined ? 'changes unknown' : i.changes ? `${i.changes} uncommitted ${i.changes === 1 ? 'file' : 'files'}` : 'nothing uncommitted') : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                {i.inUse ? (
                  <span className="text-[12px] font-semibold">In use</span>
                ) : i.kind === 'folder-without-session' || i.kind === 'temporary' || (i.kind === 'agent-worktree' && i.changes === 0) ? (
                  <Button size="dense" variant="ghost" icon={<Trash2 className="size-4" aria-hidden="true" />} onClick={() => setRemoving(i)} aria-label={`Remove folder ${i.path}`}>
                    Remove folder
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
          <p className="m-0 text-[12px] text-ink-muted">Checked at {new Date(now).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}. Nothing here is removed without a press.</p>
        </div>
      ) : null}
      <ArmedConfirm
        open={!!removing}
        title="Remove this folder?"
        confirmLabel="Remove folder"
        twoStep={removing?.kind === 'folder-without-session' || removing?.kind === 'agent-worktree'}
        onClose={() => setRemoving(null)}
        onConfirm={async () => {
          const target = removing;
          if (!target) return;
          const ok = await attempt(() => host.call('worktrees.removeLeftover', { workspaceId, path: target.path }));
          if (ok) setRemoving(null);
        }}
      >
        <p className="m-0 break-all font-mono text-[12px]">{removing?.path}</p>
        <p className="m-0">
          {removing?.kind === 'temporary'
            ? 'This is a temporary worktree ADE made for a check or a run. Nothing in it is your work.'
            : removing?.kind === 'agent-worktree'
              ? 'Claude Code made this worktree. Git removes it and nothing uncommitted is in it; its branch and commits stay.'
              : 'No session owns this folder. Everything in it is deleted, including any work that exists only here.'}
          {removing?.bytes !== null && removing?.bytes !== undefined ? ` ${bytesText(removing.bytes)} is freed.` : ''}
        </p>
      </ArmedConfirm>
    </details>
  );
}
