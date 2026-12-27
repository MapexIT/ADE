import { FileText } from 'lucide-react';
import { cx } from '@ade/ui';
import { useEffect, useId, useMemo, useState, type KeyboardEvent } from 'react';
import { useAttachGitOnly } from '../../lib/attach-setting.ts';
import { useAttachable } from '../../lib/attachable.ts';
import { mentionAt } from '../../lib/file-mention.ts';
import { pickFiles } from '../../lib/file-picker.ts';

const ROWS = 8;

/**
 * WA-19: the `@` menu, as in the CLIs: the session's files that match what follows the @; with "Attach only files tracked
 * by Git" on, `@!` still offers every file. State and keys live here; the composer says what picking one does.
 */
export function useFileMenu({ sessionId, root, text, caret, onPick }: { sessionId: string; root: string | null; text: string; caret: number; onPick: (path: string, mention: NonNullable<ReturnType<typeof mentionAt>>, fromCheckout: boolean) => void }) {
  const listId = useId();
  const mention = root ? mentionAt(text, caret) : null;
  const typing = mention !== null;
  const gitOnly = useAttachGitOnly();
  const limited = gitOnly && !mention?.all;
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [active, setActive] = useState(0);

  // The list is read when an @ is typed, so files made since the last one are there.
  const list = useAttachable({ sessionId, root, scope: limited ? 'git' : 'all', active: typing });

  const query = mention?.query ?? '';
  const items = useMemo(() => (typing ? pickFiles(list.paths, query, ROWS) : []), [list.paths, query, typing]);
  const open = typing && items.length > 0 && dismissed !== mention.start;
  const current = open ? Math.min(active, items.length - 1) : -1;
  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    if (!typing) setDismissed(null);
  }, [typing]);

  const pick = (path: string) => mention && onPick(path, mention, list.checkout.has(path));
  return {
    open,
    limited,
    checkout: list.checkout,
    /** Nothing matches among the tracked files: worth a word, because `@!` may find it. */
    nothingTracked: typing && limited && list.ready && !items.length && dismissed !== mention.start,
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
  if (menu.nothingTracked) {
    return (
      <p role="status" className="ade-pop absolute bottom-full left-0 z-20 m-0 mb-1 rounded-[var(--radius)] border border-line bg-[var(--surface-glass)] px-2.5 py-1.5 text-[12px] text-ink-muted shadow-[var(--shadow-pop)] backdrop-blur-xl">
        No file tracked by Git matches. Type @! to search every file.
      </p>
    );
  }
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
              {menu.checkout.has(path) ? <span className="ml-auto shrink-0 font-sans text-[11px] text-ink-muted">your checkout</span> : null}
            </li>
          );
        })}
      </ul>
      <p className="m-0 flex flex-wrap gap-x-3 border-t border-line px-2.5 py-1.5 text-[11px] text-ink-muted">
        <span>Enter or Tab attaches the file</span>
        <span>Escape to close</span>
        {menu.limited ? <span>Only files tracked by Git; @! for every file</span> : null}
      </p>
    </div>
  );
}
