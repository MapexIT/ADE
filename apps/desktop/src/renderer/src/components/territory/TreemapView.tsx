import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { cx } from '@ade/ui';
import type { TerritoryView } from '@ade/contracts';
import { contestLabel, isContested, type Contest } from '@ade/session-core';
import { cellSummary, linesText, type Cell } from '../../lib/territory.ts';
import { squarify } from '../../lib/treemap.ts';
import { SessionMarkOf } from '../SessionMark.tsx';
import { Tooltip } from '../Tooltip.tsx';

export interface CellInfo {
  cell: Cell;
  contest: Contest;
  level: 0 | 1 | 2 | 3 | 4;
}

/** Violet only: the busier a cell, the more violet is mixed into the surface (every level is also said in words). */
export const SHADES = [
  'var(--surface)',
  'color-mix(in srgb, var(--accent) 9%, var(--surface))',
  'color-mix(in srgb, var(--accent) 17%, var(--surface))',
  'color-mix(in srgb, var(--accent) 27%, var(--surface))',
  'color-mix(in srgb, var(--accent) 38%, var(--surface))',
] as const;

const HATCH = 'repeating-linear-gradient(135deg, color-mix(in srgb, var(--accent-soft) 26%, transparent) 0 2px, transparent 2px 9px)';

/**
 * PL-15: one level of the map as a squarified treemap. The cells are the rows of an ARIA tree grid (one tab stop, Up
 * and Down move, Right or Enter opens a folder, Left goes up, Home and End), so the map works without a mouse.
 */
export function TreemapView({
  view,
  infos,
  folder,
  depth,
  selected,
  onSelect,
  onOpen,
  onUp,
}: {
  view: Pick<TerritoryView, 'owners'>;
  infos: CellInfo[];
  folder: string;
  depth: number;
  selected: string | null;
  onSelect(key: string): void;
  onOpen(cell: Cell): void;
  onUp(): void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => el.isConnected && setSize((cur) => (cur.w === el.clientWidth && cur.h === el.clientHeight ? cur : { w: el.clientWidth, h: el.clientHeight }));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const rects = useMemo(() => {
    const byKey = new Map(squarify(infos.map((i) => ({ key: i.cell.key, value: i.cell.bytes })), size.w, size.h).map((r) => [r.key, r]));
    return byKey;
  }, [infos, size.w, size.h]);

  const focusKey = selected && infos.some((i) => i.cell.key === selected) ? selected : (infos[0]?.cell.key ?? null);
  const focusCell = (key: string) => {
    onSelect(key);
    box.current?.querySelector<HTMLElement>(`[data-cell="${CSS.escape(key)}"]`)?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>, index: number) => {
    const info = infos[index];
    if (!info) return;
    const move = (to: number) => {
      const next = infos[Math.max(0, Math.min(infos.length - 1, to))];
      if (next) focusCell(next.cell.key);
    };
    switch (e.key) {
      case 'ArrowDown':
        move(index + 1);
        break;
      case 'ArrowUp':
        move(index - 1);
        break;
      case 'Home':
        move(0);
        break;
      case 'End':
        move(infos.length - 1);
        break;
      case 'ArrowRight':
      case 'Enter':
        if (info.cell.drillable) onOpen(info.cell);
        else if (e.key === 'Enter') onSelect(info.cell.key);
        break;
      case 'ArrowLeft':
      case 'Backspace':
        if (folder !== '') onUp();
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  return (
    <div
      ref={box}
      role="treegrid"
      aria-label={`Territory map of ${folder || 'the repository'}`}
      aria-describedby="territory-map-keys"
      className="ade-fade-in relative h-full min-h-0 w-full overflow-hidden"
    >
      {infos.map((info, index) => {
        const r = rects.get(info.cell.key);
        if (!r) return null;
        const { cell, contest, level } = info;
        const fenced = cell.claims.some((c) => c.kind === 'fenced');
        const planned = cell.claims.some((c) => c.kind === 'planned');
        const contested = isContested(contest);
        const changers = cell.claims.filter((c) => c.kind === 'changed');
        const roomy = r.w >= 96 && r.h >= 52;
        const tiny = r.w < 44 || r.h < 26;
        const summary = cellSummary(cell, contest, level);
        const isSelected = cell.key === selected;
        return (
          <Tooltip key={cell.key} label={summary}><div
            role="row"
            aria-level={depth + 1}
            aria-posinset={index + 1}
            aria-setsize={infos.length}
            aria-expanded={cell.drillable ? false : undefined}
            aria-selected={isSelected}
            aria-label={summary}
            data-cell={cell.key}
            data-testid="territory-cell"
            tabIndex={cell.key === focusKey ? 0 : -1}
            onKeyDown={(e) => onKeyDown(e, index)}
            onClick={() => (cell.drillable ? onOpen(cell) : onSelect(cell.key))}
            onFocus={() => {
              if (!isSelected) onSelect(cell.key);
            }}
            className={cx(
              'absolute cursor-pointer overflow-hidden rounded-[var(--radius-small)] border text-left outline-none',
              'transition-[background-color,border-color,box-shadow] duration-[var(--motion)] ease-[var(--ease)]',
              'focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset',
              isSelected ? 'border-accent' : 'border-line hover:border-line-strong',
            )}
            style={{ left: r.x + 1, top: r.y + 1, width: Math.max(0, r.w - 2), height: Math.max(0, r.h - 2), background: SHADES[level] }}
          >
            {contested ? <span aria-hidden="true" className="pointer-events-none absolute inset-0" style={{ backgroundImage: HATCH }} /> : null}
            {fenced ? <span aria-hidden="true" data-testid="territory-fence" className="pointer-events-none absolute inset-[3px] rounded-[var(--radius-small)] border-2 border-dashed border-accent-soft" /> : null}
            <div role="gridcell" className={cx('relative flex h-full min-w-0 flex-col gap-1', tiny ? 'p-0' : 'p-2')}>
              {tiny ? null : (
                <>
                  <div className="flex min-w-0 items-baseline gap-2">
                    <span className={cx('min-w-0 truncate', cell.folder === null ? 'text-[12px] text-ink-muted' : 'font-semibold')}>{cell.name}</span>
                    {roomy ? <span className="shrink-0 truncate text-[11px] text-ink-muted">{cell.files === 1 ? '1 file' : `${cell.files} files`}</span> : null}
                  </div>
                  {contested ? (
                    <span className="w-fit max-w-full truncate rounded-[var(--radius-small)] bg-bg/85 px-1 text-[11px] font-semibold text-attention">{contestLabel(contest)}</span>
                  ) : null}
                  {roomy && changers.length ? (
                    <div className="flex min-w-0 flex-wrap items-center gap-1">
                      {changers.slice(0, 6).map((c) => (
                        <span key={c.ownerId} className="inline-flex items-center gap-1 rounded-[var(--radius-small)] bg-bg/70 pr-1 text-[11px] text-ink">
                          <SessionMarkOf sessionId={view.owners.find((o) => o.id === c.ownerId)?.sessionId ?? c.ownerId} />
                          <span className="font-mono">{linesText(c)}</span>
                        </span>
                      ))}
                      {changers.length > 6 ? <span className="text-[11px] text-ink-muted">+{changers.length - 6}</span> : null}
                    </div>
                  ) : null}
                  {roomy && (fenced || planned) ? (
                    <span className="truncate text-[11px] text-accent-soft">{[fenced ? 'Fenced' : '', planned ? 'Planned' : ''].filter(Boolean).join(' · ')}</span>
                  ) : null}
                </>
              )}
            </div>
          </div></Tooltip>
        );
      })}
    </div>
  );
}
