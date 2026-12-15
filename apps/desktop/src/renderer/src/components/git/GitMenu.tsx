import * as Menu from '@radix-ui/react-dropdown-menu';
import { Button, cx } from '@ade/ui';
import { Ellipsis } from 'lucide-react';
import { create } from 'zustand';
import { Fragment, useRef, type MouseEvent, type ReactNode } from 'react';
import { Tooltip } from '../Tooltip.tsx';

/**
 * HI-18: the Git page's menus as data. The same list opens on a right-click and from a visible button, so nothing is
 * only reachable with the mouse's second button.
 */
export interface MenuAction {
  label: string;
  onSelect(): void;
  danger?: boolean;
  /** Why it cannot be chosen now; shown under the label. */
  disabled?: string | null | false;
  hint?: string;
}
/** `null` draws a line; a string is a heading. Empty groups leave no double lines. */
export type MenuEntry = MenuAction | string | null;

interface OpenMenu {
  x: number;
  y: number;
  label: string;
  entries: MenuEntry[];
}
const useMenu = create<{ menu: OpenMenu | null }>(() => ({ menu: null }));

/** Opens the menu at the pointer (right-click), or under the element when the keyboard's menu key asked for it. */
export function openMenu(e: MouseEvent<HTMLElement>, label: string, entries: MenuEntry[]): void {
  e.preventDefault();
  e.stopPropagation();
  const box = e.currentTarget.getBoundingClientRect();
  const keyboard = e.clientX === 0 && e.clientY === 0;
  useMenu.setState({ menu: { x: keyboard || e.type === 'click' ? box.left : e.clientX, y: keyboard || e.type === 'click' ? box.bottom + 4 : e.clientY, label, entries } });
}

const itemClass = 'flex min-h-8 cursor-pointer flex-col justify-center rounded-[var(--radius-small)] px-3 py-1 text-[13px] outline-none data-[disabled]:cursor-default data-[disabled]:text-ink-muted data-[highlighted]:bg-accent-tint';

function Entries({ entries }: { entries: MenuEntry[] }) {
  const shown = entries.filter((e, i) => e !== null || (i > 0 && entries.slice(0, i).some((x) => x !== null) && entries[i - 1] !== null && entries.slice(i + 1).some((x) => x !== null)));
  return shown.map((e, i) => (
    <Fragment key={i}>
      {e === null ? (
        <Menu.Separator className="my-1 h-px bg-line" />
      ) : typeof e === 'string' ? (
        <Menu.Label className="max-w-72 truncate px-3 py-1 text-[11px] font-semibold text-ink-muted">{e}</Menu.Label>
      ) : (
        <Menu.Item disabled={!!e.disabled} onSelect={() => e.onSelect()} className={cx(itemClass, e.danger && 'font-semibold')}>
          <span>{e.label}</span>
          {e.disabled || e.hint ? <span className="max-w-72 text-[11px] font-normal text-ink-muted">{e.disabled || e.hint}</span> : null}
        </Menu.Item>
      )}
    </Fragment>
  ));
}

/** The one menu of the page, drawn where `openMenu` put it. */
export function GitMenuHost() {
  const menu = useMenu((s) => s.menu);
  const last = useRef<OpenMenu | null>(null);
  if (menu) last.current = menu;
  const shown = menu ?? last.current;
  if (!shown) return null;
  return (
    <Menu.Root open={!!menu} onOpenChange={(o) => !o && useMenu.setState({ menu: null })} modal={false}>
      <Menu.Trigger asChild>
        <span aria-hidden="true" tabIndex={-1} style={{ position: 'fixed', left: shown.x, top: shown.y, width: 0, height: 0 }} />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          key={`${shown.x}:${shown.y}:${shown.label}`}
          aria-label={shown.label}
          align="start"
          sideOffset={0}
          collisionPadding={8}
          className="ade-pop z-50 max-h-[min(70vh,var(--radix-dropdown-menu-content-available-height))] min-w-56 overflow-auto rounded-[var(--radius)] border border-line bg-[var(--surface-glass)] p-1 shadow-[var(--shadow-pop)] backdrop-blur-xl"
        >
          <Entries entries={shown.entries} />
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** The visible way to a row's menu. The entries are made when it opens. */
export function MenuButton({ label, entries, className, icon }: { label: string; entries(): MenuEntry[]; className?: string; icon?: ReactNode }) {
  return (
    <Tooltip label={label}>
      <Button size="icon" variant="ghost" aria-label={label} aria-haspopup="menu" className={cx('!size-7 !min-h-7 !min-w-7', className)} onClick={(e) => openMenu(e, label, entries())}>
        {icon ?? <Ellipsis className="size-4" aria-hidden="true" />}
      </Button>
    </Tooltip>
  );
}
