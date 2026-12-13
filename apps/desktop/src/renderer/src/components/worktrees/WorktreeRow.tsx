import { SessionLabel } from '../SessionMark.tsx';
import type { LossVerdict, WorktreeRow as Row } from '@ade/contracts';
import { AGENT_LABELS } from '@ade/contracts';
import { lossVerdictText } from '@ade/session-core';
import { Button, cx, Spinner } from '@ade/ui';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { Archive, Bot, CircleCheck, CircleDashed, Cloud, EllipsisVertical, FolderGit2, Scissors, SquareTerminal, Trash2, Eye, MessagesSquare } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { peekTarget } from '../../lib/peek.ts';
import { barShares, idleText, processesText, sizeState, sizeText, stateText } from '../../lib/worktrees.ts';
import { Tooltip } from '../Tooltip.tsx';

export interface RowActions {
  select(row: Row): void;
  tick(row: Row): void;
  slim(row: Row): void;
  remove(row: Row): void;
  openSession(row: Row): void;
  openTerminal(row: Row): void;
  peek(row: Row): void;
}

export function VerdictText({ verdict, checkout }: { verdict: LossVerdict; checkout: boolean }) {
  if (checkout) return <span className="text-ink-muted">Never removed</span>;
  const Icon = verdict.kind === 'nothing' ? CircleCheck : verdict.kind === 'elsewhere' ? Cloud : verdict.kind === 'only-here' ? Archive : CircleDashed;
  return (
    <span className={cx('inline-flex items-start gap-1.5', verdict.kind === 'only-here' ? 'font-semibold text-ink' : 'text-ink-muted')}>
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 break-words">{lossVerdictText(verdict)}</span>
    </span>
  );
}

/** The size bar: violet is your work, white at 30% can be rebuilt. It grows to its width in 160 ms when a measurement lands. */
export function SizeBar({ row, largest }: { row: Row; largest: number }) {
  const reduce = useReducedMotion();
  const share = barShares(row, largest);
  if (!row.size || row.size.unavailable) return null;
  const t = { duration: reduce ? 0 : 0.16, ease: [0.2, 0.8, 0.2, 1] as const };
  return (
    <span aria-hidden="true" className="relative flex h-1 w-full overflow-hidden rounded-full bg-surface-raised">
      <motion.span key={`w${row.size.measuredAt}`} className="h-full origin-left bg-accent" style={{ width: `${share.work * 100}%` }} initial={{ scaleX: reduce ? 1 : 0 }} animate={{ scaleX: 1 }} transition={t} />
      <motion.span key={`r${row.size.measuredAt}`} className="h-full origin-left bg-ink/30" style={{ width: `${share.rebuildable * 100}%` }} initial={{ scaleX: reduce ? 1 : 0 }} animate={{ scaleX: 1 }} transition={t} />
    </span>
  );
}

export function WorktreeTableRow({
  row,
  selected,
  ticked,
  largest,
  measuring,
  processesAvailable,
  portsAvailable,
  now,
  actions,
}: {
  row: Row;
  selected: boolean;
  ticked: boolean;
  largest: number;
  measuring: string[];
  processesAvailable: boolean;
  portsAvailable: boolean;
  now: number;
  actions: RowActions;
}) {
  const reduce = useReducedMotion();
  const checkout = !row.sessionId;
  const idle = idleText(row, now);
  const size = sizeText(row);
  const state = sizeState(row, measuring, now);
  return (
    <motion.tr
      layout={reduce ? false : 'position'}
      exit={reduce ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, transition: { duration: 0.14, ease: [0.2, 0.8, 0.2, 1] } }}
      className={cx('border-b border-line align-top', selected ? 'bg-accent-tint' : 'hover:bg-surface-raised/50')}
      onClick={() => actions.select(row)}
      data-worktree={row.path}
    >
      <td className="py-2 pl-4">
        {checkout ? null : (
          <input
            type="checkbox"
            checked={ticked}
            onChange={() => actions.tick(row)}
            onClick={(e) => e.stopPropagation()}
            aria-label={`Select ${row.title}`}
            className="mt-1 size-4 accent-[var(--accent)]"
          />
        )}
      </td>
      <th scope="row" className="min-w-0 py-2 pr-3 text-left font-normal">
        <button
          type="button"
          aria-pressed={selected}
          onClick={(e) => {
            e.stopPropagation();
            actions.select(row);
          }}
          {...(row.sessionId ? peekTarget(row.sessionId) : {})}
          className="flex w-full min-w-0 flex-col items-start gap-0.5 rounded-[var(--radius-small)] text-left outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent"
        >
          <span className="flex w-full min-w-0 items-center gap-1.5 font-semibold">
            {checkout ? <FolderGit2 className="size-4 shrink-0 text-accent-soft" aria-hidden="true" /> : <Bot className="size-4 shrink-0 text-accent-soft" aria-hidden="true" />}
            {row.sessionId ? (
              <SessionLabel sessionId={row.sessionId} fallback={row.title} />
            ) : (
              <Tooltip label={row.title}><span className="min-w-0 truncate">
                {row.title}
              </span></Tooltip>
            )}
          </span>
          <span className="w-full break-words text-[12px] text-ink-muted">
            {checkout ? 'Read-only here' : [row.agentId ? AGENT_LABELS[row.agentId] : null, row.branch, stateText(row, now), idle, row.needsSetup ? 'Setup runs before the next prompt' : null].filter(Boolean).join(' · ')}
          </span>
        </button>
        <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px]">
        <span className={cx(row.processes.length ? 'text-ink' : 'text-ink-muted')}>{processesText(row, processesAvailable)}</span>
        {row.ports.length ? (
          <span className="flex flex-wrap gap-1">
            {row.ports.map((p) => (
              <span key={p} className="rounded-[var(--radius-small)] border border-line px-1.5 font-mono text-[11px]" aria-label={`Port ${p}`}>
                {p}
              </span>
            ))}
          </span>
        ) : !portsAvailable ? (
          <span className="text-ink-muted">Ports not available</span>
        ) : null}
        </span>
      </th>
      <td className="py-2 pr-3">
        <span className="flex flex-col gap-1">
          <span className="flex items-center gap-1.5 text-[12px]">
            {state === 'Measuring' ? <Spinner className="text-accent" /> : null}
            <span className={cx(size ? 'text-ink' : 'text-ink-muted')}>{size ?? state}</span>
          </span>
          <SizeBar row={row} largest={largest} />
          {size ? <span className="text-[11px] text-ink-muted">{state}</span> : null}
        </span>
      </td>
      <td className="py-2 pr-3 text-[12px]">
        <VerdictText verdict={row.verdict} checkout={checkout} />
      </td>
      <td className="py-2 pr-3">
        {checkout ? null : (
          <span className="flex items-center justify-end gap-0.5" onClick={(e) => e.stopPropagation()}>
            <Tooltip label="Slim" description={row.canSlim ? 'Delete the ignored folders; keep your work, the branch and the session' : `Not now: ${row.slimReason ?? ''}`}>
              <span>
                <Button size="icon" variant="ghost" disabled={!row.canSlim} onClick={() => actions.slim(row)} aria-label={`Slim ${row.title}`}>
                  <Scissors className="size-4" aria-hidden="true" />
                </Button>
              </span>
            </Tooltip>
            <Tooltip label="Remove" description="Remove the worktree; you see what would be lost first">
              <Button size="icon" variant="ghost" onClick={() => actions.remove(row)} aria-label={`Remove ${row.title}`}>
                <Trash2 className="size-4" aria-hidden="true" />
              </Button>
            </Tooltip>
            <Menu.Root>
              <Tooltip label="More actions" description="Open in Sessions, open a terminal here, peek">
                <Menu.Trigger asChild>
                  <Button size="icon" variant="ghost" aria-label={`More for ${row.title}`}>
                    <EllipsisVertical className="size-4" aria-hidden="true" />
                  </Button>
                </Menu.Trigger>
              </Tooltip>
              <Menu.Portal>
                <Menu.Content align="end" sideOffset={4} className="ade-pop z-50 min-w-52 rounded-[var(--radius)] border border-line bg-[var(--surface-glass)] p-1 shadow-[var(--shadow-pop)] backdrop-blur-xl">
                  <Menu.Item onSelect={() => actions.openSession(row)} className="flex min-h-9 cursor-pointer items-center gap-2 rounded-[var(--radius-small)] px-3 outline-none data-[highlighted]:bg-accent-tint">
                    <MessagesSquare className="size-4" aria-hidden="true" /> Open in Sessions
                  </Menu.Item>
                  <Menu.Item onSelect={() => actions.openTerminal(row)} className="flex min-h-9 cursor-pointer items-center gap-2 rounded-[var(--radius-small)] px-3 outline-none data-[highlighted]:bg-accent-tint">
                    <SquareTerminal className="size-4" aria-hidden="true" /> Open terminal here
                  </Menu.Item>
                  <Menu.Item onSelect={() => actions.peek(row)} className="flex min-h-9 cursor-pointer items-center gap-2 rounded-[var(--radius-small)] px-3 outline-none data-[highlighted]:bg-accent-tint">
                    <Eye className="size-4" aria-hidden="true" /> Peek
                  </Menu.Item>
                </Menu.Content>
              </Menu.Portal>
            </Menu.Root>
          </span>
        )}
      </td>
    </motion.tr>
  );
}
