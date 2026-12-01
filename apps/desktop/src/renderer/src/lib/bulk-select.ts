/**
 * CO-15: the selection model behind the tick boxes on work items (Assigned to me columns and Board). Pure: a set of
 * keys plus the anchor a shift-click extends from.
 */
export interface Selection {
  keys: ReadonlySet<string>;
  /** The last item clicked without Shift; a shift-click selects from here. */
  anchor: string | null;
}

export const emptySelection: Selection = { keys: new Set(), anchor: null };

/**
 * A click on `key`. Without Shift it ticks or unticks that item and makes it the anchor. With Shift (and an anchor
 * in the same `order`) it ticks every item between the anchor and `key`, both included, like a file manager.
 */
export function clickItem(sel: Selection, key: string, order: readonly string[], shift: boolean): Selection {
  const from = sel.anchor ? order.indexOf(sel.anchor) : -1;
  const to = order.indexOf(key);
  if (shift && from >= 0 && to >= 0) {
    const [lo, hi] = from < to ? [from, to] : [to, from];
    const keys = new Set(sel.keys);
    for (const k of order.slice(lo, hi + 1)) keys.add(k);
    return { keys, anchor: sel.anchor };
  }
  const keys = new Set(sel.keys);
  if (keys.has(key)) keys.delete(key);
  else keys.add(key);
  return { keys, anchor: key };
}

/**
 * "Select all in this column": ticks every item of the column except those that already have a session in
 * progress (they stay unticked by default; a click still ticks them). When every selectable item is ticked already,
 * it unticks the column instead.
 */
export function toggleColumn(sel: Selection, column: readonly string[], busy: ReadonlySet<string>): Selection {
  const selectable = column.filter((k) => !busy.has(k));
  const keys = new Set(sel.keys);
  if (columnState(sel, column, busy) === 'all') for (const k of column) keys.delete(k);
  else for (const k of selectable) keys.add(k);
  return { keys, anchor: sel.anchor };
}

/** Whether a column's selectable items are all, some or none ticked; decides the column button's words. */
export function columnState(sel: Selection, column: readonly string[], busy: ReadonlySet<string>): 'all' | 'some' | 'none' {
  const selectable = column.filter((k) => !busy.has(k));
  const ticked = selectable.filter((k) => sel.keys.has(k)).length;
  if (selectable.length && ticked === selectable.length) return 'all';
  return column.some((k) => sel.keys.has(k)) ? 'some' : 'none';
}

/** Drops keys that are no longer listed (a refresh or a new search), so the count never includes hidden items. */
export function keepListed(sel: Selection, listed: ReadonlySet<string>): Selection {
  const keys = [...sel.keys].filter((k) => listed.has(k));
  if (keys.length === sel.keys.size) return sel;
  return { keys: new Set(keys), anchor: sel.anchor && listed.has(sel.anchor) ? sel.anchor : null };
}
