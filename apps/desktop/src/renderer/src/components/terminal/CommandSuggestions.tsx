import { cx } from '@ade/ui';
import { useEffect, useRef } from 'react';
import type { Suggestion } from '@ade/shell-integration/command-help';

/** Where the cursor is, in pixels inside the terminal. */
export interface CursorSpot {
  left: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

const ROW = 32;
const WIDTH = 420;
const SHOWN = 7;

/** SM-24: what the typed word could become, at the cursor. The terminal keeps the focus; a row is chosen by key or click. */
export function CommandSuggestions({ items, chosen, spot, onChoose }: { items: readonly Suggestion[]; chosen: number; spot: CursorSpot; onChoose(index: number): void }) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.children[Math.max(0, chosen)]?.scrollIntoView({ block: 'nearest' });
  }, [chosen, items]);
  const height = Math.min(items.length, SHOWN) * ROW + 30;
  const above = spot.bottom + height > spot.height && spot.top > spot.height - spot.bottom;
  const width = Math.min(WIDTH, spot.width - 16);
  return (
    <div
      className="absolute z-20 flex flex-col overflow-hidden rounded-[var(--radius)] border border-line-strong bg-surface-raised shadow-[var(--shadow-pop)]"
      style={{ width, left: Math.max(8, Math.min(spot.left, spot.width - width - 8)), ...(above ? { bottom: spot.height - spot.top + 4 } : { top: spot.bottom + 4 }) }}
      data-testid="command-suggestions"
      // Keeps the focus in the terminal.
      onMouseDown={(e) => e.preventDefault()}
    >
      <div ref={list} role="listbox" aria-label="Command suggestions" className="overflow-y-auto" style={{ maxHeight: SHOWN * ROW }}>
        {items.map((s, i) => (
          <button
            key={`${s.kind}${s.text}`}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={i === chosen}
            onClick={() => onChoose(i)}
            style={{ height: ROW }}
            className={cx('flex w-full items-center gap-3 px-3 text-left text-[12px] hover:bg-accent-tint', i === chosen && 'bg-accent-tint outline outline-1 -outline-offset-1 outline-accent')}
          >
            <span className="shrink-0 font-mono text-ink">
              <span className="text-accent-soft">{s.text.slice(0, s.typed.length)}</span>
              {s.text.slice(s.typed.length)}
            </span>
            <span className="min-w-0 flex-1 truncate text-right text-ink-muted">{s.meaning}</span>
          </button>
        ))}
      </div>
      <p className="m-0 border-t border-line px-3 py-1.5 text-[11px] text-ink-muted">Tab takes the first · Down chooses · Esc closes</p>
    </div>
  );
}
