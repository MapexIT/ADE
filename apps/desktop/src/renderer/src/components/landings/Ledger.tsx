import type { Landing } from '@ade/contracts';
import { monogram } from '@ade/session-core';
import { cx } from '@ade/ui';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useMemo, useRef, type KeyboardEvent } from 'react';
import { agentName, displayName, ledgerItems, relativeTime, statLine } from '../../lib/landings.ts';
import { SessionMark } from '../SessionMark.tsx';

const ROW = 56;
const HEADING = 32;

/**
 * RV-22: the ledger, newest first in groups, virtualised. Each row is a real button (Up and Down move between rows,
 * Space ticks the row for Try without, Enter moves focus to the detail) beside a real tick box.
 */
export function Ledger({
  landings,
  selectedId,
  ticked,
  tickable,
  onSelect,
  onTick,
}: {
  landings: readonly Landing[];
  selectedId: string | null;
  ticked: ReadonlySet<string>;
  tickable: ReadonlySet<string>;
  onSelect: (id: string) => void;
  onTick: (id: string) => void;
}) {
  const items = useMemo(() => ledgerItems(landings), [landings]);
  const rows = useMemo(() => items.flatMap((it) => (it.type === 'row' ? [it.landing.id] : [])), [items]);
  const parentRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => parentRef.current,
    estimateSize: (i) => (items[i]!.type === 'heading' ? HEADING : ROW),
    overscan: 10,
    getItemKey: (i) => {
      const it = items[i]!;
      return it.type === 'heading' ? `h-${it.key}` : it.landing.id;
    },
  });

  const focusRow = (id: string) => {
    const index = items.findIndex((it) => it.type === 'row' && it.landing.id === id);
    if (index < 0) return;
    virtualizer.scrollToIndex(index);
    requestAnimationFrame(() => parentRef.current?.querySelector<HTMLButtonElement>(`[data-landing-row="${CSS.escape(id)}"]`)?.focus());
  };

  const onKey = (e: KeyboardEvent<HTMLButtonElement>, id: string) => {
    const at = rows.indexOf(id);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = rows[Math.min(rows.length - 1, Math.max(0, at + (e.key === 'ArrowDown' ? 1 : -1)))];
      if (next) {
        onSelect(next);
        focusRow(next);
      }
    } else if (e.key === ' ') {
      e.preventDefault();
      if (tickable.has(id)) onTick(id);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      onSelect(id);
      requestAnimationFrame(() => document.getElementById('landing-detail-title')?.focus());
    }
  };

  return (
    <div ref={parentRef} className="h-full min-h-0 overflow-auto">
      <ul aria-label="Landings" className="relative m-0 list-none p-0" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((v) => {
          const it = items[v.index]!;
          const style = { position: 'absolute' as const, top: 0, left: 0, right: 0, height: v.size, transform: `translateY(${v.start}px)` };
          if (it.type === 'heading')
            return (
              <li key={v.key} style={style} className="flex items-end border-b border-line px-4 pb-1 text-[11px] font-semibold tracking-[0.06em] text-ink-muted uppercase">
                <span className="truncate">{it.label}</span>
              </li>
            );
          const l = it.landing;
          const selected = l.id === selectedId;
          const name = displayName(l);
          return (
            <li key={v.key} style={style} className={cx('flex items-center gap-2 border-b border-line pl-3', selected && 'bg-accent-tint')}>
              {tickable.has(l.id) ? (
                <input type="checkbox" className="size-4 shrink-0 accent-[var(--accent)]" checked={ticked.has(l.id)} onChange={() => onTick(l.id)} aria-label={`Tick ${name}'s landing for Try without`} />
              ) : (
                <span className="size-4 shrink-0" aria-hidden="true" />
              )}
              <button
                type="button"
                data-landing-row={l.id}
                aria-current={selected ? 'true' : undefined}
                onClick={() => onSelect(l.id)}
                onKeyDown={(e) => onKey(e, l.id)}
                className="flex h-full min-w-0 flex-1 flex-col justify-center gap-0.5 pr-4 text-left outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--accent)]"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  {l.identity ? <SessionMark shape={l.identity.shape} fill={l.identity.fill} monogram={monogram(name)} /> : null}
                  <span className="min-w-0 truncate font-semibold text-ink">{l.title}</span>
                  <span className="shrink-0 text-[12px] text-ink-muted">
                    {name !== l.title ? `${name} · ` : ''}
                    {agentName(l.agentId)} · {relativeTime(l.ts)}
                  </span>
                </span>
                <span className="flex min-w-0 items-center gap-2 text-[12px] text-ink-muted">
                  <span className="shrink-0">{statLine(l.files)}</span>
                  <span key={l.sentence} className="ade-fade-in min-w-0 truncate text-ink" data-testid="landing-sentence">
                    {l.sentence}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
