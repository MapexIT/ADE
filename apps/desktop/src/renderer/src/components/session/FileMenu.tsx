import { FileText } from 'lucide-react';
import { cx } from '@ade/ui';
import { useEffect, useId, useMemo, useState, type KeyboardEvent } from 'react';
import { host } from '../../lib/bridge.ts';
import { mentionAt } from '../../lib/file-mention.ts';
import { pickFiles } from '../../lib/file-picker.ts';

const ROWS = 8;

/**
 * WA-19: the `@` menu, as in the CLIs: files of the worktree that match what follows the @. State and keys live here; the
 * composer says what picking one does.
 */
export function useFileMenu({ root, text, caret, onPick }: { root: string | null; text: string; caret: number; onPick: (path: string, mention: NonNullable<ReturnType<typeof mentionAt>>) => void }) {
  const listId = useId();
  const mention = root ? mentionAt(text, caret) : null;
  const typing = mention !== null;
  const [files, setFiles] = useState<string[]>([]);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [active, setActive] = useState(0);

  // The list is read when an @ is typed, so files made since the last one are there.
  useEffect(() => {
    if (!typing || !root) return;
    let live = true;
    void host
      .call('files.list', { root })
      .then((f) => live && setFiles(f.filter((x) => !x.isDir).map((x) => x.path)))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [typing, root]);

  const query = mention?.query ?? '';
  const items = useMemo(() => (typing ? pickFiles(files, query, ROWS) : []), [files, query, typing]);
  const open = typing && items.length > 0 && dismissed !== mention.start;
  const current = open ? Math.min(active, items.length - 1) : -1;
  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    if (!typing) setDismissed(null);
  }, [typing]);

  const pick = (path: string) => mention && onPick(path, mention);
  return {
    open,
    items,
    active: current,
    listId,
    setActive,
    pick,
    /** True when the key was the menu's. */
    keyDown(e: KeyboardEvent): boolean {
      if (!open || !mention || e.altKey || e.ctrlKey || e.metaKey) return false;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') setActive((current + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length);
      else if (e.key === 'Escape') setDismissed(mention.start);
      else if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) pick(items[current]!);
      else return false;
      e.preventDefault();
      return true;
    },
    inputProps: open ? { 'aria-controls': listId, 'aria-activedescendant': `${listId}-${current}`, 'aria-autocomplete': 'list' as const } : {},
  };
}

export function FileMenu({ menu }: { menu: ReturnType<typeof useFileMenu> }) {
  if (!menu.open) return null;
  return (
    <div
      data-testid="file-menu"
      className="ade-pop absolute bottom-full left-0 z-20 mb-1 flex w-[32rem] max-w-full flex-col rounded-[var(--radius)] border border-line bg-[var(--surface-glass)] shadow-[var(--shadow-pop)] backdrop-blur-xl"
    >
      <ul id={menu.listId} role="listbox" aria-label="Files" className="m-0 max-h-64 list-none overflow-auto p-1">
        {menu.items.map((path, i) => {
          const cut = path.lastIndexOf('/') + 1;
          return (
            <li
              key={path}
              id={`${menu.listId}-${i}`}
              role="option"
              aria-selected={i === menu.active}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => menu.setActive(i)}
              onClick={() => menu.pick(path)}
              className={cx('flex cursor-pointer items-center gap-2 rounded-[var(--radius-small)] px-2.5 py-1.5 font-mono text-[12px]', i === menu.active && 'bg-accent-tint')}
            >
              <FileText className="size-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
              <span className="truncate">
                <span className="text-ink-muted">{path.slice(0, cut)}</span>
                {path.slice(cut)}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="m-0 flex flex-wrap gap-x-3 border-t border-line px-2.5 py-1.5 text-[11px] text-ink-muted">
        <span>Enter or Tab attaches the file</span>
        <span>Escape to close</span>
      </p>
    </div>
  );
}
