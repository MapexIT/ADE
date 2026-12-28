import { PAGE_SCREENS, type OwnPage, type OwnPageScroll } from '@ade/contracts';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { Button, cx } from '@ade/ui';
import { Check, ChevronDown, LocateFixed, Scan, ScrollText } from 'lucide-react';
import type { PointerEvent } from 'react';
import { useStore } from 'zustand';
import { AS_NEEDED, setPageScroll } from '../../lib/own-pages.ts';
import { Tooltip } from '../Tooltip.tsx';
import { overflows, showOnSheet, type Sheet } from './PageSheet.tsx';

const itemClass = 'flex min-h-9 cursor-pointer items-center gap-2 rounded-[var(--radius-small)] px-3 outline-none data-[highlighted]:bg-accent-tint';
const labelClass = 'px-3 pt-1.5 pb-1 text-[12px] text-ink-muted';
const stay = (e: Event) => e.preventDefault();

/** PL-24: how a page of the user's uses the window: a map of a page that is larger, and the choice between fitting and scrolling. */
export function PageScroll({ page, sheet }: { page: OwnPage; sheet: Sheet }) {
  const tight = useStore(sheet, (s) => s.tight);
  const more = useStore(sheet, overflows);
  const panels = useStore(sheet, (s) => s.panels);
  const scroll = page.scroll;
  const set = (over: Partial<OwnPageScroll>) => void setPageScroll(page.id, { ...(scroll ?? AS_NEEDED), ...over });
  return (
    <>
      {more ? <SheetMap sheet={sheet} /> : null}
      {tight ? (
        <span className="ade-fade-in flex shrink-0 items-center gap-2 text-[12px] text-ink-muted">
          <span className="max-[1100px]:hidden">The panels are tight.</span>
          <Button size="dense" variant="secondary" onClick={() => void setPageScroll(page.id, AS_NEEDED)} icon={<ScrollText className="size-4" aria-hidden="true" />}>
            Let it scroll
          </Button>
        </span>
      ) : null}
      <Menu.Root>
        <Tooltip label="Page size" description="Fit the window, or scroll when the panels need more room">
          <Menu.Trigger asChild>
            <Button size="dense" variant="ghost" aria-label={`Page size: ${scroll ? 'scrolls' : 'fits the window'}`} icon={scroll ? <ScrollText className="size-4 text-accent-soft" aria-hidden="true" /> : <Scan className="size-4" aria-hidden="true" />}>
              {scroll ? 'Scrolls' : 'Fits'}
              <ChevronDown className="size-3.5 text-ink-muted" aria-hidden="true" />
            </Button>
          </Menu.Trigger>
        </Tooltip>
        <Menu.Portal>
          <Menu.Content align="end" sideOffset={6} collisionPadding={8} className="ade-pop z-50 max-h-[70vh] w-80 overflow-y-auto rounded-[var(--radius)] border border-line bg-[var(--surface-glass)] p-1 shadow-[var(--shadow-pop)] backdrop-blur-xl">
            <Menu.RadioGroup value={scroll ? 'scroll' : 'fit'} onValueChange={(v) => void setPageScroll(page.id, v === 'scroll' ? (scroll ?? AS_NEEDED) : undefined)}>
              <Mode value="fit" title="Fit the window" line="The panels share the window, however small they get." />
              <Mode value="scroll" title="Scroll when it does not fit" line="Every panel keeps a usable size, and the page grows." />
            </Menu.RadioGroup>
            <Menu.Separator className="my-1 h-px bg-line" />
            <Screens title="Height" value={scroll?.height ?? null} onChange={(height) => set({ height })} />
            <Screens title="Width" value={scroll?.width ?? null} onChange={(width) => set({ width })} />
            <p className="m-0 px-3 pt-1 pb-2 text-[12px] text-ink-muted">In windows. Auto is as large as the panels need.</p>
            {more ? (
              <>
                <Menu.Separator className="my-1 h-px bg-line" />
                <Menu.Label className={labelClass}>Go to</Menu.Label>
                {panels.map((p) => (
                  <Menu.Item key={p.id} onSelect={() => showOnSheet(sheet.getState(), p)} className={itemClass}>
                    <LocateFixed className="size-4 shrink-0 text-ink-muted" aria-hidden="true" />
                    <span className="min-w-0 truncate">{p.title}</span>
                  </Menu.Item>
                ))}
              </>
            ) : null}
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
    </>
  );
}

function Mode({ value, title, line }: { value: string; title: string; line: string }) {
  return (
    <Menu.RadioItem value={value} onSelect={stay} className={cx(itemClass, 'items-start py-2')}>
      <span className="flex size-4 shrink-0 items-center justify-center pt-0.5 text-accent-soft" aria-hidden="true">
        <Menu.ItemIndicator>
          <Check className="size-4" />
        </Menu.ItemIndicator>
      </span>
      <span className="flex flex-col">
        <span className="font-semibold text-ink">{title}</span>
        <span className="text-[12px] text-ink-muted">{line}</span>
      </span>
    </Menu.RadioItem>
  );
}

/** Choosing a size lets the page scroll too. */
function Screens({ title, value, onChange }: { title: string; value: number | null; onChange: (n: OwnPageScroll['height']) => void }) {
  return (
    <Menu.RadioGroup value={String(value)} aria-label={`Page ${title.toLowerCase()}`} className="flex items-center gap-1 px-3 py-1" onValueChange={(v) => onChange(PAGE_SCREENS.find((n) => String(n) === v)!)}>
      <span className="w-14 text-[12px] text-ink-muted">{title}</span>
      {PAGE_SCREENS.map((n) => (
        <Menu.RadioItem
          key={n}
          value={String(n)}
          onSelect={stay}
          aria-label={n === 1 ? `${title}: as needed` : `${title}: ${n} windows`}
          className="flex min-h-8 flex-1 cursor-pointer items-center justify-center rounded-[var(--radius-small)] border border-line text-[13px] text-ink-muted tabular-nums outline-none transition-colors duration-[var(--motion)] data-[highlighted]:border-accent-soft data-[highlighted]:text-ink data-[state=checked]:border-accent data-[state=checked]:bg-accent-tint data-[state=checked]:font-semibold data-[state=checked]:text-ink"
        >
          {n === 1 ? 'Auto' : n}
        </Menu.RadioItem>
      ))}
    </Menu.RadioGroup>
  );
}

const MAP = { width: 120, height: 36 };

/** The whole page in small, with the part in sight framed. Press or drag to go there; Go to in the menu does it by name. */
function SheetMap({ sheet }: { sheet: Sheet }) {
  const s = useStore(sheet);
  const k = Math.min(MAP.width / s.sheet.width, MAP.height / s.sheet.height);
  const go = (e: PointerEvent<HTMLDivElement>, smooth: boolean) => {
    const box = e.currentTarget.getBoundingClientRect();
    s.scrollTo((e.clientX - box.left) / k - s.window.width / 2, (e.clientY - box.top) / k - s.window.height / 2, smooth);
  };
  return (
    <div
      aria-hidden="true"
      data-testid="page-map"
      className="ade-fade-in relative shrink-0 cursor-pointer touch-none overflow-hidden rounded-[3px] bg-surface-sunken"
      style={{ width: s.sheet.width * k, height: s.sheet.height * k }}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        go(e, true);
      }}
      onPointerMove={(e) => {
        if (e.buttons & 1) go(e, false);
      }}
    >
      {s.panels.map((p) => (
        <span key={p.id} className="absolute rounded-[1px] bg-line-strong" style={{ left: p.x * k + 0.5, top: p.y * k + 0.5, width: Math.max(1, p.width * k - 1), height: Math.max(1, p.height * k - 1) }} />
      ))}
      <span className="absolute rounded-[2px] border border-accent-soft bg-accent/25" style={{ left: s.x * k, top: s.y * k, width: Math.min(s.window.width, s.sheet.width) * k, height: Math.min(s.window.height, s.sheet.height) * k }} />
    </div>
  );
}
