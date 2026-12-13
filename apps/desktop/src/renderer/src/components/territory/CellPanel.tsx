import { Button, cx } from '@ade/ui';
import type { TerritoryLayer, TerritoryView } from '@ade/contracts';
import { AGENT_LABELS, type AgentId } from '@ade/contracts';
import { bytesText, contestLabel, type Contest } from '@ade/session-core';
import { Eye, SquareArrowOutUpRight } from 'lucide-react';
import { peekTarget } from '../../lib/peek.ts';
import { useStore } from '../../lib/store.ts';
import { ownerRows, type Cell } from '../../lib/territory.ts';
import { openPeek } from '../peek/controller.ts';
import { SessionLabel } from '../SessionMark.tsx';
import { Tooltip } from '../Tooltip.tsx';

const TYPE_WORDS = { session: 'Session', 'plan-task': 'Plan task', landing: 'Landing' } as const;

/**
 * PL-15: the selected cell in words: each owner there and what it does (changing, reading, fenced, planned, landed),
 * with Peek and Open for sessions.
 */
export function CellPanel({ view, cell, contest, folder, layers }: { view: TerritoryView; cell: Cell | null; contest: Contest; folder: string; layers: ReadonlySet<TerritoryLayer> }) {
  if (!cell) return <p className="m-0 text-ink-muted">Select a cell to see who works there.</p>;
  const rows = ownerRows(cell.claims, view.owners);
  const label = contestLabel(contest);
  const title = cell.folder === null ? `Files directly in ${folder || 'the repository'}` : cell.key || 'Repository';
  const silentReaders = layers.has('read') ? view.owners.filter((o) => o.type === 'session' && o.readsReported === false) : [];
  const open = (sessionId: string) => {
    useStore.getState().selectSession(sessionId);
    useStore.getState().setTab('sessions');
  };
  return (
    <section aria-label="Selected cell" className="flex min-h-0 flex-col gap-3" data-testid="territory-panel">
      <div className="flex flex-col gap-1">
        <Tooltip label={title}><h2 className="m-0 truncate font-mono text-[13px] font-semibold">
          {title}
        </h2></Tooltip>
        <p className="m-0 text-[12px] text-ink-muted tabular-nums">
          {bytesText(cell.bytes)} · {cell.files === 1 ? '1 tracked file' : `${cell.files} tracked files`}
        </p>
        {label ? <p className="m-0 w-fit rounded-[var(--radius-small)] border border-attention-line bg-attention-tint px-2 py-0.5 text-[12px] font-semibold text-attention">{label}</p> : null}
      </div>
      {!rows.length ? (
        <p className="m-0 text-ink-muted">{view.liveSessions ? 'No sessions here among the layers shown.' : 'No agents at work.'}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {rows.map(({ owner, doing, paths }) => (
            <li key={owner.id} className="flex flex-col gap-1.5 rounded-[var(--radius)] border border-line bg-surface p-2.5" {...(owner.type === 'session' && owner.sessionId ? peekTarget(owner.sessionId) : {})}>
              <div className="flex min-w-0 items-center gap-2">
                {owner.sessionId ? <SessionLabel sessionId={owner.sessionId} fallback={owner.title} className="flex-1 font-semibold" /> : <span className="min-w-0 flex-1 truncate font-semibold">{owner.title}</span>}
                <span className="shrink-0 text-[11px] text-ink-muted">
                  {TYPE_WORDS[owner.type]}
                  {owner.agentId ? ` · ${AGENT_LABELS[owner.agentId as AgentId] ?? owner.agentId}` : ''}
                </span>
              </div>
              <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-[12px]">
                {doing.map((d) => (
                  <li key={d}>{d}</li>
                ))}
                {owner.type === 'session' && owner.readsReported === false && layers.has('read') ? <li className="text-ink-muted">Reads not reported</li> : null}
              </ul>
              {paths.length ? (
                <details className="text-[12px]">
                  <summary className="cursor-pointer text-ink-muted">{paths.length === 1 ? '1 path' : `${paths.length} paths`}</summary>
                  <ul className="m-0 mt-1 flex list-none flex-col gap-0.5 p-0 font-mono text-[12px]">
                    {paths.map((p) => (
                      <Tooltip key={p} label={p}><li className="truncate">
                        {p}
                      </li></Tooltip>
                    ))}
                  </ul>
                </details>
              ) : null}
              {owner.sessionId && owner.type !== 'plan-task' ? (
                <div className="flex gap-2">
                  {owner.type === 'session' ? (
                    <Button size="dense" icon={<Eye className="size-4" aria-hidden="true" />} onClick={(e) => openPeek(owner.sessionId, e.currentTarget)}>
                      Peek
                    </Button>
                  ) : null}
                  <Button size="dense" variant="ghost" icon={<SquareArrowOutUpRight className="size-4" aria-hidden="true" />} onClick={() => open(owner.sessionId!)}>
                    Open
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {silentReaders.length ? (
        <p className={cx('m-0 text-[12px] text-ink-muted')} data-testid="territory-reads-not-reported">
          Reads not reported: {silentReaders.map((o) => o.title).join(', ')}. {silentReaders.length === 1 ? 'Its agent does' : 'Their agents do'} not say which files {silentReaders.length === 1 ? 'it reads' : 'they read'}.
        </p>
      ) : null}
    </section>
  );
}
