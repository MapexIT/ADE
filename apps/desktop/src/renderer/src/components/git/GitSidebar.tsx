import type { GitBranch } from '@ade/contracts';
import { STATE_LABELS } from '@ade/session-core';
import { Badge, Button, cx } from '@ade/ui';
import { Archive, ChevronRight, Cloud, FolderTree, GitBranch as BranchIcon, Package, Plus, Tag } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { basename } from '../../lib/format.ts';
import { relativeTime } from '../../lib/git-graph.ts';
import { mergedBranches, openForm, plural, splitRemoteBranch, useGitPage } from '../../lib/git-page.ts';
import { Tooltip } from '../Tooltip.tsx';
import { branchEntries, remoteEntries, stashEntries, tagEntries, worktreeEntries } from './actions.ts';
import { addRemoteForm, newBranchForm, stashForm, tagForm, worktreeForm } from './forms.ts';
import { MenuButton, openMenu, type MenuEntry } from './GitMenu.tsx';

const MAX_ROWS = 300;

/** Every branch, remote, tag, stash, worktree and submodule, each with a menu of what can be done with it. */
export function GitSidebar({ jump }: { jump(hash: string): void }) {
  const state = useGitPage((s) => s.state);
  const graph = useGitPage((s) => s.graph);
  const selected = useGitPage((s) => s.selected);
  const [filter, setFilter] = useState('');
  const q = filter.trim().toLowerCase();
  const match = (name: string) => !q || name.toLowerCase().includes(q);
  const { run, workIn, show } = useGitPage.getState();
  const branches = graph?.branches ?? [];
  const local = branches.filter((b) => b.kind === 'local');
  const remote = branches.filter((b) => b.kind === 'remote');
  const remotes = state?.remotes ?? [];
  const names = remotes.map((r) => r.name);
  const merged = mergedBranches(graph, state?.branch ?? null).length;
  const root = state?.worktrees.find((w) => w.main)?.path ?? '';

  return (
    <nav aria-label="Repository" className="flex min-h-0 min-w-0 flex-col gap-2 overflow-hidden">
      <input type="search" aria-label="Filter branches, tags, stashes and worktrees" placeholder="Filter" value={filter} onChange={(e) => setFilter(e.target.value)} className="min-h-9 w-full rounded-[var(--radius)] border border-line-control bg-surface-sunken px-3 text-[12px] placeholder:text-ink-muted focus:border-accent focus:outline-none" />
      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto pr-1">
        <Section title="Branches" count={local.length} add="New branch" onAdd={() => openForm(newBranchForm(null, state?.branch ?? null))} menu={[{ label: 'Clean up merged branches…', ...(merged ? { hint: `${plural(merged, 'branch', 'branches')} can go` } : { disabled: 'None to clean up' }), onSelect: () => useGitPage.getState().setTool({ kind: 'clean-up' }) }]}>
          {local.filter((b) => match(b.name)).map((b) => (
            <BranchRow key={b.name} b={b} here={b.name === state?.branch} onOpen={() => jump(b.head)} onSwitch={() => !state?.blocked && b.name !== state?.branch && !b.worktree && void run({ kind: 'switch', branch: b.name }, `Switching to ${b.name}`)} />
          ))}
        </Section>
        <Section title="Remotes" count={remotes.length} add="Add a remote" onAdd={() => openForm(addRemoteForm(!remotes.length))} empty="No remote. Add one to push and pull.">
          {remotes.map((r) => {
            const own = remote.filter((b) => splitRemoteBranch(b.name, names).remote === r.name && match(b.name));
            return (
              <li key={r.name}>
                <Row icon={<Cloud className="size-3.5" aria-hidden="true" />} label={r.name} tip={r.fetchUrl} menu={() => remoteEntries(r)} note={own.length ? String(own.length) : undefined} />
                <ul className="m-0 list-none p-0 pl-4" aria-label={`Branches on ${r.name}`}>
                  {own.slice(0, MAX_ROWS).map((b) => (
                    <li key={b.name}>
                      <Row icon={<BranchIcon className="size-3.5" aria-hidden="true" />} label={b.name.slice(r.name.length + 1)} name={b.name} tip={b.name} menu={() => branchEntries(b)} onOpen={() => jump(b.head)} />
                    </li>
                  ))}
                </ul>
              </li>
            );
          })}
        </Section>
        <Section title="Stashes" count={state?.stashes.length ?? 0} add="Stash changes" addDisabled={!state?.files.length || !!state.blocked || !!state.operation} onAdd={() => openForm(stashForm([]))} empty="Nothing set aside.">
          {(state?.stashes ?? []).filter((s) => match(s.message)).map((s) => (
            <li key={s.sha}>
              <Row icon={<Archive className="size-3.5" aria-hidden="true" />} label={s.message} tip={`${s.message}\n${relativeTime(s.time)}`} active={selected === s.sha} menu={() => stashEntries(s)} onOpen={() => show(s.sha)} />
            </li>
          ))}
        </Section>
        <Section title="Worktrees" count={state?.worktrees.length ?? 0} add="New worktree" onAdd={() => openForm(worktreeForm(root, { branch: null, from: null }))} menu={[
          { label: 'Forget missing worktrees', hint: 'Those whose folder is gone', disabled: !state?.worktrees.some((w) => w.missing) && 'None is missing', onSelect: () => void run({ kind: 'worktree-prune' }) },
          { label: 'Repair links', hint: 'After a folder was moved by hand', onSelect: () => void run({ kind: 'worktree-repair' }) },
        ]}>
          {(state?.worktrees ?? []).filter((w) => match(`${w.path} ${w.branch ?? ''} ${w.session?.title ?? ''}`)).map((w) => (
            <li key={w.path}>
              <Row
                icon={<FolderTree className="size-3.5" aria-hidden="true" />}
                label={w.main ? 'Your checkout' : (w.session?.title ?? basename(w.path))}
                tip={[w.path, w.branch, w.session ? `Session: ${STATE_LABELS[w.session.state]}` : ''].filter(Boolean).join('\n')}
                active={w.path === state?.worktree}
                note={w.missing ? 'missing' : w.locked !== null ? 'locked' : w.path === state?.worktree ? 'here' : undefined}
                menu={() => worktreeEntries(w)}
                onOpen={() => !w.missing && w.path !== state?.worktree && workIn(w.main ? null : w.path)}
              />
            </li>
          ))}
        </Section>
        <Section title="Tags" closed count={state?.tags.length ?? 0} add="New tag" onAdd={() => openForm(tagForm('HEAD'))} empty="No tags.">
          {(state?.tags ?? []).filter((t) => match(t.name)).map((t) => (
            <li key={t.name}>
              <Row icon={<Tag className="size-3.5" aria-hidden="true" />} label={t.name} tip={t.annotated ? `${t.name} (with a message)` : t.name} menu={() => tagEntries(t)} onOpen={() => jump(t.hash)} />
            </li>
          ))}
        </Section>
        {state?.submodules.length ? (
          <Section title="Submodules" closed count={state.submodules.length} menu={[
            { label: 'Update all', hint: 'Gets the versions this commit names', disabled: state.blocked, onSelect: () => void run({ kind: 'submodule-update' }, 'Updating submodules') },
            { label: 'Sync addresses', onSelect: () => void run({ kind: 'submodule-sync' }) },
          ]}>
            {state.submodules.filter((m) => match(m.path)).map((m) => (
              <li key={m.path}>
                <Row icon={<Package className="size-3.5" aria-hidden="true" />} label={m.path} tip={`${m.path}\n${m.hash.slice(0, 7)}`} note={{ ok: undefined, 'not-initialised': 'not fetched', different: 'other version', conflict: 'conflict' }[m.state]} />
              </li>
            ))}
          </Section>
        ) : null}
      </div>
    </nav>
  );
}

function Section({ title, count, add, addDisabled, onAdd, menu, empty, closed, children }: { title: string; count: number; add?: string; addDisabled?: boolean; onAdd?(): void; menu?: MenuEntry[]; empty?: string; closed?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(!closed);
  return (
    <section aria-label={title} className="shrink-0">
      <div className="flex items-center">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-h-8 min-w-0 flex-1 items-center gap-1 rounded-[var(--radius-small)] px-1 text-left text-[12px] font-semibold text-ink-muted hover:text-ink">
          <ChevronRight className={cx('size-3.5 transition-transform duration-[var(--motion)]', open && 'rotate-90')} aria-hidden="true" />
          {title} <span className="font-normal tabular-nums">{count}</span>
        </button>
        {add ? (
          <Tooltip label={add}>
            <Button size="icon" variant="ghost" aria-label={add} disabled={!!addDisabled} className="!size-7 !min-h-7 !min-w-7" onClick={onAdd}>
              <Plus className="size-4" aria-hidden="true" />
            </Button>
          </Tooltip>
        ) : null}
        {menu ? <MenuButton label={`${title} actions`} entries={() => menu} /> : null}
      </div>
      {open ? (
        <ul aria-label={title} className="m-0 flex list-none flex-col p-0">
          {count ? children : empty ? <li className="px-2 py-1 text-[12px] text-ink-muted">{empty}</li> : null}
        </ul>
      ) : null}
    </section>
  );
}

function BranchRow({ b, here, onOpen, onSwitch }: { b: GitBranch; here: boolean; onOpen(): void; onSwitch(): void }) {
  const counts = [b.ahead ? `${b.ahead} ahead` : '', b.behind ? `${b.behind} behind` : ''].filter(Boolean).join(', ');
  const tip = [b.name, b.session ? `Session: ${b.session.title}, ${STATE_LABELS[b.session.state]}` : '', counts ? `${counts} of your checkout` : '', b.upstream ? `Follows ${b.upstream}` : '', here || b.worktree ? '' : 'Double-click to switch to it'].filter(Boolean).join('\n');
  return (
    <li>
      <Row icon={<BranchIcon className={cx('size-3.5', here && 'text-accent-soft')} aria-hidden="true" />} label={b.name} tip={tip} strong={here} menu={() => branchEntries(b)} onOpen={onOpen} onDouble={onSwitch} badge={here ? 'current' : b.session ? 'session' : undefined} note={here ? undefined : [b.ahead ? `+${b.ahead}` : '', b.behind ? `−${b.behind}` : ''].filter(Boolean).join(' ') || undefined} />
    </li>
  );
}

function Row({ icon, label, name = label, tip, note, badge, active, strong, menu, onOpen, onDouble }: { icon: ReactNode; label: string; name?: string; tip: string; note?: string | undefined; badge?: string | undefined; active?: boolean; strong?: boolean; menu?(): MenuEntry[]; onOpen?(): void; onDouble?(): void }) {
  const inside = (
    <>
      <span className="shrink-0 text-ink-muted">{icon}</span>
      <span className={cx('min-w-0 flex-1 truncate', strong && 'font-semibold')}>{label}</span>
      {badge ? <Badge tone={badge === 'current' ? 'accent' : 'neutral'} className="!px-1 !text-[11px] !leading-4">{badge}</Badge> : null}
      {note ? <span className="shrink-0 text-[11px] text-ink-muted tabular-nums">{note}</span> : null}
    </>
  );
  const cls = 'flex min-h-7 min-w-0 flex-1 items-center gap-2 rounded-[var(--radius-small)] px-1.5 text-left text-[12px]';
  return (
    <div className={cx('group flex items-center rounded-[var(--radius-small)] hover:bg-surface-raised', active && 'bg-accent-tint')} onContextMenu={menu ? (e) => openMenu(e, `Actions for ${name}`, menu()) : undefined}>
      <Tooltip label={tip} side="right">
        {onOpen ? (
          <button type="button" aria-current={active ? 'true' : undefined} onClick={onOpen} onDoubleClick={onDouble} className={cls}>
            {inside}
          </button>
        ) : (
          <span className={cls}>{inside}</span>
        )}
      </Tooltip>
      {menu ? <MenuButton label={`Actions for ${name}`} entries={menu} className="opacity-60 group-hover:opacity-100 focus-visible:opacity-100" /> : null}
    </div>
  );
}
