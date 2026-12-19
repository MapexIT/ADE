import { EllipsisVertical } from 'lucide-react';
import * as Menu from '@radix-ui/react-dropdown-menu';
import type { Session } from '@ade/contracts';
import { useState } from 'react';
import { sessionTools, TOOL_GROUPS } from '../../lib/session-tools.ts';
import { DigestDialog } from './DigestDialog.tsx';
import { HeaderAction } from './HeaderAction.tsx';

/**
 * WA-19: everything the agent's CLI can do that is not used every minute, in one menu with words, in four groups. Each
 * entry shows the name it has after a slash, so the menu also teaches the quick way.
 */
export function SessionMenu({ session }: { session: Session }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Menu.Root open={open} onOpenChange={setOpen}>
        <Menu.Trigger asChild>
          <HeaderAction
            tip={!open}
            label="Session menu"
            description="Everything the agent's CLI can do, and more"
            icon={<EllipsisVertical className="size-4" aria-hidden="true" />}
          />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Content
            align="end"
            sideOffset={6}
            collisionPadding={12}
            className="ade-pop z-50 grid max-h-[var(--radix-dropdown-menu-content-available-height)] w-[46rem] max-w-[calc(100vw-24px)] gap-x-2 overflow-auto rounded-[var(--radius)] border border-line bg-[var(--surface-glass)] p-2 shadow-[var(--shadow-pop)] backdrop-blur-xl sm:grid-cols-2"
          >
            {open ? <Groups session={session} /> : null}
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
      {/* HI-21: opened from the menu entry or `/digest`. */}
      <DigestDialog sessionId={session.id} />
    </>
  );
}

function Groups({ session }: { session: Session }) {
  // Read once, when the menu opens: the entries do not move under the pointer while it is open.
  const [tools] = useState(() => sessionTools(session));
  return TOOL_GROUPS.map((group) => (
    <Menu.Group key={group} className="flex flex-col pb-1.5">
      <Menu.Label className="px-2.5 pb-1 pt-1.5 font-mono text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
        {group}
      </Menu.Label>
      {tools
        .filter((t) => t.group === group)
        .map((t) => (
          <Menu.Item
            key={t.id}
            disabled={!!t.blocked}
            textValue={t.title}
            // The menu closes first, so what opens next keeps the focus.
            onSelect={() => setTimeout(t.run, 0)}
            className="flex cursor-pointer items-center gap-2.5 rounded-[var(--radius-small)] px-2.5 py-1.5 outline-none data-[disabled]:cursor-default data-[disabled]:text-ink-muted data-[highlighted]:bg-accent-tint data-[disabled]:opacity-50"
          >
            <t.icon className="size-4 shrink-0 text-accent-soft" aria-hidden="true" />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5 leading-tight">
              <span className="text-ink">{t.title}</span>
              <span className="text-[12px] text-ink-muted">{t.blocked ?? t.description}</span>
            </span>
            <span aria-hidden="true" className="shrink-0 font-mono text-[11px] text-ink-muted">
              /{t.command}
            </span>
          </Menu.Item>
        ))}
    </Menu.Group>
  ));
}
