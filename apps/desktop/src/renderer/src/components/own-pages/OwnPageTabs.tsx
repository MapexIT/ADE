import * as Menu from '@radix-ui/react-dropdown-menu';
import { Check, ChevronDown, House, Pencil, Plus, Trash2 } from 'lucide-react';
import { cx } from '@ade/ui';
import { motion } from 'motion/react';
import { useEffect } from 'react';
import { layoutTransition } from '../../lib/motion.ts';
import { askDeletePage, loadOwnPages, namePage, useOwnPages } from '../../lib/own-pages.ts';
import { useStore } from '../../lib/store.ts';
import { setHomePage, useHomeKey } from '../../lib/home-page.ts';
import { HomeMark } from '../HomeMark.tsx';
import { Tooltip } from '../Tooltip.tsx';
import { OwnPageIcon } from './OwnPageIcon.tsx';

/** The selected pill slides between pages instead of jumping (200 ms; none under reduced motion). */
export function NavPill() {
  return (
    <motion.span
      layoutId="ade-nav-pill"
      transition={layoutTransition}
      aria-hidden="true"
      className="absolute inset-0 rounded-[var(--radius-small)] bg-accent-tint shadow-[inset_0_0_0_1px_rgb(139_92_246/0.7),inset_0_-8px_14px_-8px_var(--accent),0_0_18px_-6px_var(--accent-glow)]"
    />
  );
}

/** This many are tabs; the rest, and all of them when space is short, are in the menu. The open one is always a tab. */
const TABS = 3;
const tabClass = 'relative flex min-h-9 grow shrink-0 items-center justify-center gap-2 rounded-[var(--radius-small)] px-2.5';
const itemClass = 'flex min-h-9 cursor-pointer items-center gap-3 rounded-[var(--radius-small)] px-3 outline-none data-[highlighted]:bg-surface-raised';

/** PL-19: the user's own pages in the top bar, after ADE's and behind a divider. */
export function OwnPageTabs() {
  const pages = useOwnPages((o) => o.pages);
  const loaded = useOwnPages((o) => o.loaded);
  const open = useStore((s) => s.page);
  const openPage = useStore((s) => s.openPage);
  const home = useHomeKey(); // PL-20
  useEffect(() => void loadOwnPages(), []);
  const front = pages.find((p) => p.id === open);
  const shown = pages.filter((p, i) => i < TABS || p === front);
  return (
    <>
      <span role="separator" aria-orientation="vertical" data-testid="own-pages-divider" className="mx-0.5 w-px shrink-0 self-stretch bg-line-strong" />
      {shown.map((p) => (
        <Tooltip key={p.id} label={p.name} description="Your page: the panels you put on it">
          <button
            type="button"
            aria-label={`${p.name}, your page`}
            aria-description={p.id === home ? 'Home page' : undefined}
            aria-current={p === front ? 'page' : undefined}
            onClick={() => openPage(p.id)}
            data-fit-tab=""
            {...(p === front ? {} : { 'data-fit-hide': '4' })}
            className={cx(tabClass, p === front ? 'font-semibold text-ink' : 'text-ink-muted hover:bg-surface-raised hover:text-ink')}
          >
            {p === front ? <NavPill /> : null}
            <OwnPageIcon name={p.name} />
            <span className="relative max-w-32 truncate italic" data-fit-hide="3">
              {p.name}
            </span>
            {p.id === home ? <HomeMark /> : null}
          </button>
        </Tooltip>
      ))}
      {pages.length ? (
        <Menu.Root>
          <Tooltip label="Your pages" description="Open, add, rename or delete a page of your own">
            <Menu.Trigger asChild>
              <button type="button" aria-label="Your pages" data-fit-tab="" className={cx(tabClass, 'text-ink-muted hover:bg-surface-raised hover:text-ink data-[state=open]:bg-surface-raised data-[state=open]:text-ink')}>
                <Plus className="size-4" aria-hidden="true" />
                <ChevronDown className="size-3.5" aria-hidden="true" data-fit-hide="4" />
              </button>
            </Menu.Trigger>
          </Tooltip>
          <Menu.Portal>
            <Menu.Content align="end" sideOffset={6} collisionPadding={8} className="ade-pop z-50 max-h-[70vh] min-w-64 overflow-y-auto rounded-[var(--radius)] border border-line bg-[var(--surface-glass)] p-1 shadow-[var(--shadow-pop)] backdrop-blur-xl">
              <Menu.Label className="px-3 py-1 text-[11px] font-semibold tracking-wide text-ink-muted uppercase">Your pages</Menu.Label>
              {pages.map((p) => (
                <Menu.Item key={p.id} onSelect={() => openPage(p.id)} aria-current={p === front ? 'page' : undefined} className={cx(itemClass, p === front && 'bg-accent-tint font-semibold')}>
                  <OwnPageIcon name={p.name} />
                  <span className="max-w-72 flex-1 truncate">{p.name}</span>
                  {p.id === home ? <HomeMark /> : null}
                  {p === front ? <Check className="size-4 shrink-0 text-accent-soft" aria-hidden="true" /> : null}
                </Menu.Item>
              ))}
              <Menu.Separator className="my-1 h-px bg-line" />
              {/* The menu shuts first, so it does not take the focus back from the dialog. */}
              <Menu.Item onSelect={() => void setTimeout(() => namePage(null), 0)} className={itemClass}>
                <Plus className="size-4 text-ink-muted" aria-hidden="true" />
                New page…
              </Menu.Item>
              {front ? (
                <>
                  <Menu.Item onSelect={() => void setTimeout(() => namePage(front.id), 0)} className={itemClass}>
                    <Pencil className="size-4 text-ink-muted" aria-hidden="true" />
                    Rename this page…
                  </Menu.Item>
                  {front.id === home ? null : (
                    <Menu.Item onSelect={() => void setHomePage(front.id)} className={itemClass}>
                      <House className="size-4 text-ink-muted" aria-hidden="true" />
                      Make this page the home page
                    </Menu.Item>
                  )}
                  <Menu.Item onSelect={() => void setTimeout(() => askDeletePage(front), 0)} className={itemClass}>
                    <Trash2 className="size-4 text-ink-muted" aria-hidden="true" />
                    Delete this page…
                  </Menu.Item>
                </>
              ) : null}
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>
      ) : (
        <Tooltip label="New page" description="An empty page of your own, for the panels you choose">
          <button type="button" aria-label="New page" disabled={!loaded} onClick={() => namePage(null)} data-fit-tab="" className={cx(tabClass, 'text-ink-muted hover:bg-surface-raised hover:text-ink')}>
            <Plus className="size-4" aria-hidden="true" />
          </button>
        </Tooltip>
      )}
    </>
  );
}
