import { givenTitle } from '@ade/session-core';
import { Check, ChevronDown, PanelsTopLeft, Plus, RotateCcw } from 'lucide-react';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { Button } from '@ade/ui';
import { useState, useSyncExternalStore } from 'react';
import { Tooltip } from './Tooltip.tsx';
import { addAnotherPanel, closePanel, defaultLayout, PANELS, panelsOf, PINNABLE, showPanel, workspaceLayout } from '../lib/layout.ts';
import { selectedSession, useStore } from '../lib/store.ts';

const itemClass =
  'flex min-h-9 cursor-pointer items-center gap-2 rounded-[var(--radius-small)] px-3 outline-none data-[highlighted]:bg-accent-tint';

/** Shows or hides each panel of the sessions workspace, and resets the layout. */
export function PanelsMenu() {
  const [open, setOpen] = useState(false);
  // Re-render on every layout change so the ticks follow panels closed from their tabs.
  useSyncExternalStore(
    workspaceLayout.subscribe,
    () => workspaceLayout.api?.panels.map((p) => p.id).join(',') ?? null,
  );
  const api = workspaceLayout.api;
  const own = useStore((s) => !!s.page);
  const selected = useStore(selectedSession);
  return (
    <Menu.Root open={open} onOpenChange={setOpen}>
      <Tooltip label="Panels" description="Show, hide or reset the panels of this page">
      <Menu.Trigger asChild>
        <Button size="dense" variant="secondary" disabled={!api} aria-label="Panels" icon={<PanelsTopLeft className="size-4" aria-hidden="true" />}>
          <span className="hidden xl:inline" data-fit-hide="1">Panels</span>
          <ChevronDown className="size-3.5 text-ink-muted" aria-hidden="true" />
        </Button>
      </Menu.Trigger>
      </Tooltip>
      <Menu.Portal>
        <Menu.Content
          sideOffset={6}
          align="end"
          className="z-50 min-w-48 rounded-[var(--radius)] ade-pop border border-line bg-[var(--surface-glass)] p-1 shadow-[var(--shadow-pop)] backdrop-blur-xl"
        >
          {PANELS.map((p) => {
            const shown = !!api && panelsOf(api, p.id).length > 0;
            return (
              <Menu.CheckboxItem
                key={p.id}
                checked={shown}
                onCheckedChange={(on) => api && (on ? showPanel(api, p.id) : closePanel(api, p.id))}
                className={itemClass}
              >
                <span aria-hidden="true" className="flex size-4 items-center justify-center text-accent">
                  {shown ? <Check className="size-4" /> : null}
                </span>
                {p.title}
              </Menu.CheckboxItem>
            );
          })}
          <Menu.Separator className="my-1 h-px bg-line" />
          {/* PL-14: another panel of the same type; inspector and terminal ones pin to the selected session, a session one or a Sessions list is independent. */}
          <Menu.Label className="px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-ink-muted">Add another</Menu.Label>
          {PANELS.map((p) => {
            const pins = PINNABLE.includes(p.id) && !!selected;
            return (
              <Menu.Item key={`add-${p.id}`} onSelect={() => api && addAnotherPanel(api, p.id, pins ? selected!.id : null)} className={itemClass}>
                <Plus className="size-4 text-ink-muted" aria-hidden="true" />
                <span className="min-w-0 truncate">
                  {p.title} panel{pins ? <span className="text-ink-muted"> · pinned to {givenTitle(selected!).length > 28 ? `${givenTitle(selected!).slice(0, 27)}…` : givenTitle(selected!)}</span> : p.id === 'session' ? <span className="text-ink-muted"> · keeps its own session</span> : p.id === 'sessions' ? <span className="text-ink-muted"> · keeps its own choice</span> : null}
                </span>
              </Menu.Item>
            );
          })}
          <Menu.Separator className="my-1 h-px bg-line" />
          <Menu.Item onSelect={() => api && defaultLayout(api)} className={itemClass}>
            <RotateCcw className="size-4 text-ink-muted" aria-hidden="true" />
            {own ? 'Remove all panels' : 'Reset layout'}
          </Menu.Item>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
