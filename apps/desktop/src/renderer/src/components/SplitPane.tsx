import { cx } from '@ade/ui';
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { clampShare, parseShare, shareFromPointer, type SplitLimits } from '../lib/split.ts';
import { Tooltip } from './Tooltip.tsx';

const STEP = 0.02;

function readShare(key: string, fallback: number): number {
  try {
    return parseShare(localStorage.getItem(key), fallback);
  } catch {
    return fallback;
  }
}

// Every SplitPane with the same key shows one value: the same terminal can be mounted in more than one place
// (one of them hidden), and a copy that only read storage when it mounted would come back with an old split.
const shares = new Map<string, number>();
const listeners = new Map<string, Set<() => void>>();

function currentShare(key: string, fallback: number): number {
  const known = shares.get(key);
  if (known !== undefined) return known;
  const read = readShare(key, fallback);
  shares.set(key, read);
  return read;
}

function writeShare(key: string, share: number) {
  shares.set(key, share);
  try {
    localStorage.setItem(key, share.toFixed(4));
  } catch {
    // Storage can be unavailable; the split then lasts until the window closes.
  }
  for (const notify of listeners.get(key) ?? []) notify();
}

function useStoredShare(key: string, fallback: number): number {
  return useSyncExternalStore(
    (notify) => {
      const set = listeners.get(key) ?? new Set<() => void>();
      set.add(notify);
      listeners.set(key, set);
      return () => set.delete(notify);
    },
    () => currentShare(key, fallback),
  );
}

/**
 * Two panes side by side with a draggable divider (WAI-ARIA window splitter). The end pane's share of the width
 * is remembered per `storageKey`. Arrow keys move the divider, Home and End go to the limits, and a double-click
 * restores the default. When the container is too narrow for both panes, only the start pane is shown.
 */
export function SplitPane({
  start,
  end,
  storageKey,
  defaultShare = 0.42,
  minStart = 280,
  minEnd = 220,
  label,
  className,
}: {
  start: ReactNode;
  end: ReactNode;
  storageKey: string;
  defaultShare?: number;
  minStart?: number;
  minEnd?: number;
  /** The divider's accessible name, e.g. "Resize command blocks". */
  label: string;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const startId = useId();
  const limits: SplitLimits = { minStart, minEnd };
  const stored = useStoredShare(storageKey, defaultShare);
  // While dragging, the share follows the pointer locally and is stored when the pointer is released.
  const [dragShare, setDragShare] = useState<number | null>(null);
  const share = dragShare ?? stored;
  const [width, setWidth] = useState(0);
  const [dragging, setDragging] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // While dragging, the whole window shows the resize cursor and text is not selected.
  useEffect(() => {
    if (!dragging) return;
    const { cursor, userSelect } = document.body.style;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    return () => {
      document.body.style.cursor = cursor;
      document.body.style.userSelect = userSelect;
    };
  }, [dragging]);

  const showEnd = width === 0 || width >= minStart + minEnd;
  const shown = clampShare(share, width, limits);
  const commit = (next: number) => {
    const clamped = clampShare(next, width, limits);
    setDragShare(null);
    writeShare(storageKey, clamped);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging || !ref.current) return;
    const box = ref.current.getBoundingClientRect();
    setDragShare(shareFromPointer(e.clientX - box.left, box.width, limits));
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    e.currentTarget.releasePointerCapture(e.pointerId);
    setDragging(false);
    commit(share);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // The value is the start pane's share: Left makes it smaller, Right larger.
    if (e.key === 'ArrowLeft') commit(shown + STEP);
    else if (e.key === 'ArrowRight') commit(shown - STEP);
    else if (e.key === 'Home') commit(1);
    else if (e.key === 'End') commit(0);
    else if (e.key === 'Enter') commit(defaultShare);
    else return;
    e.preventDefault();
  };

  const startPct = Math.round((1 - shown) * 100);
  return (
    <div ref={ref} className={cx('flex min-h-0 min-w-0 flex-1', className)}>
      <div id={startId} className="min-h-0 min-w-0 flex-1">
        {start}
      </div>
      {showEnd ? (
        <>
          <Tooltip label="Drag to resize. Double-click to reset."><div
            role="separator"
            aria-orientation="vertical"
            aria-label={label}
            aria-controls={startId}
            aria-valuenow={startPct}
            aria-valuemin={0}
            aria-valuemax={100}
            tabIndex={0}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onDoubleClick={() => commit(defaultShare)}
            onKeyDown={onKeyDown}
            className="group relative z-10 -mx-1 w-2 shrink-0 cursor-col-resize touch-none rounded-[var(--radius-small)] outline-none focus-visible:bg-accent-tint"
          >
            <span
              aria-hidden="true"
              className={cx(
                'absolute inset-y-0 left-1/2 -translate-x-1/2 transition-[width,background-color] duration-150',
                dragging ? 'w-0.5 bg-accent' : 'w-px bg-line group-hover:w-0.5 group-hover:bg-accent-soft group-focus-visible:w-0.5 group-focus-visible:bg-accent',
              )}
            />
          </div></Tooltip>
          <div className="min-h-0 shrink-0" style={{ width: `${shown * 100}%` }}>
            {end}
          </div>
        </>
      ) : null}
    </div>
  );
}
