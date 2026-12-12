import { cx } from '@ade/ui';
import type { TerritoryView } from '@ade/contracts';
import { bytesText, contestLabel } from '@ade/session-core';
import { cellPhrases, INTENSITY_WORDS, type Cell } from '../../lib/territory.ts';
import { SessionLabel } from '../SessionMark.tsx';
import type { CellInfo } from './TreemapView.tsx';

/**
 * PL-15: the same cells as the map, as a table: one row per cell in the map's order, with the same words. Folder
 * names that have folders under them are buttons that open them, as a click on the map does.
 */
export function TerritoryTable({
  view,
  infos,
  folder,
  selected,
  onSelect,
  onOpen,
}: {
  view: Pick<TerritoryView, 'owners'>;
  infos: CellInfo[];
  folder: string;
  selected: string | null;
  onSelect(key: string): void;
  onOpen(cell: Cell): void;
}) {
  const sessionOf = (ownerId: string) => view.owners.find((o) => o.id === ownerId);
  return (
    <div className="h-full min-h-0 overflow-auto">
      <table className="w-full border-collapse text-left text-[13px]" aria-label={`Territory table of ${folder || 'the repository'}`} data-testid="territory-table">
        <thead className="sticky top-0 z-[1] bg-surface text-[12px] text-ink-muted">
          <tr>
            <th scope="col" className="border-b border-line px-3 py-2 font-semibold">Folder</th>
            <th scope="col" className="border-b border-line px-3 py-2 font-semibold">Size</th>
            <th scope="col" className="border-b border-line px-3 py-2 font-semibold">Sessions changing</th>
            <th scope="col" className="border-b border-line px-3 py-2 font-semibold">What happens here</th>
            <th scope="col" className="border-b border-line px-3 py-2 font-semibold">State</th>
          </tr>
        </thead>
        <tbody>
          {infos.map(({ cell, contest, level }) => {
            const changers = cell.claims.filter((c) => c.kind === 'changed');
            const phrases = cellPhrases(cell.claims);
            return (
              <tr
                key={cell.key}
                data-testid="territory-row"
                data-cell={cell.key}
                aria-selected={cell.key === selected}
                onClick={() => onSelect(cell.key)}
                className={cx('border-b border-line align-top', cell.key === selected ? 'bg-accent-tint' : 'hover:bg-surface-raised')}
              >
                <th scope="row" className="px-3 py-2 font-semibold">
                  {cell.drillable ? (
                    <button type="button" className="rounded-[var(--radius-small)] text-left text-ink underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-accent" onClick={(e) => (e.stopPropagation(), onOpen(cell))}>
                      {cell.name}
                    </button>
                  ) : (
                    <button type="button" className={cx('rounded-[var(--radius-small)] text-left focus-visible:outline-2 focus-visible:outline-accent', cell.folder === null && 'italic text-ink-muted')} onClick={(e) => (e.stopPropagation(), onSelect(cell.key))}>
                      {cell.name}
                    </button>
                  )}
                </th>
                <td className="px-3 py-2 whitespace-nowrap text-ink-muted tabular-nums">
                  {bytesText(cell.bytes)} · {cell.files === 1 ? '1 file' : `${cell.files} files`}
                </td>
                <td className="px-3 py-2">
                  {changers.length ? (
                    <ul className="m-0 flex list-none flex-col gap-1 p-0">
                      {changers.map((c) => (
                        <li key={c.ownerId} className="flex min-w-0 items-center gap-2">
                          <SessionLabel sessionId={sessionOf(c.ownerId)?.sessionId ?? c.ownerId} fallback={sessionOf(c.ownerId)?.title} />
                          <span className="shrink-0 font-mono text-[12px] text-ink-muted">
                            +{c.added} −{c.removed}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <span className="text-ink-muted">None</span>
                  )}
                </td>
                <td className="px-3 py-2">{phrases.length ? phrases.join(' · ') : <span className="text-ink-muted">No sessions here</span>}</td>
                <td className="px-3 py-2">
                  <span className={cx(contestLabel(contest) && 'font-semibold text-attention')}>{contestLabel(contest) || INTENSITY_WORDS[level]}</span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
