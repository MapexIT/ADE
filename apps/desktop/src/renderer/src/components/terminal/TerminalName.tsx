import * as Menu from '@radix-ui/react-dropdown-menu';
import { cx } from '@ade/ui';
import { TERMINAL_NAME_MAX, type TerminalInfo } from '@ade/contracts';
import { Ellipsis, Pencil } from 'lucide-react';
import { editableTerminalName, terminalLabel } from '../../lib/terminal-name.ts';
import { renameTerminal } from '../../lib/terminal-rename.ts';
import { InlineNameField, nameIconButton } from '../InlineNameField.tsx';
import { Tooltip } from '../Tooltip.tsx';

type Term = TerminalInfo & { exited?: boolean };

/**
 * TM-01: a terminal's name, typed in place, the same field as a session's name (PL-11). Emptied, it goes back to the
 * name ADE gives the terminal, which shows as the placeholder.
 */
export function TerminalNameField({
  terminal,
  done,
  size,
  className,
}: {
  terminal: Term;
  done(): void;
  size?: 'sm' | 'md';
  className?: string;
}) {
  return (
    <InlineNameField
      initial={editableTerminalName(terminal)}
      placeholder={terminal.title}
      maxLength={TERMINAL_NAME_MAX}
      label="Terminal name"
      save={async (typed) => {
        const saved = await renameTerminal(terminal, typed);
        if (saved) done();
        return saved;
      }}
      cancel={done}
      {...(size ? { size } : {})}
      {...(className ? { className } : {})}
    />
  );
}

/** TM-01: the pencil beside a terminal's name on the Terminals page. */
export function RenameTerminalButton({ terminal, start }: { terminal: Term; start(): void }) {
  return (
    <Tooltip label="Rename" description="Or double-click the name. Empty goes back to the name ADE gives it.">
      <button
        type="button"
        aria-label={`Rename terminal ${terminalLabel(terminal)}`}
        className={nameIconButton}
        onClick={start}
      >
        <Pencil className="size-3.5" aria-hidden="true" />
      </button>
    </Tooltip>
  );
}

const itemClass =
  'flex min-h-8 cursor-pointer items-center gap-2 rounded-[var(--radius-small)] px-3 text-[13px] outline-none data-[highlighted]:bg-accent-tint';

/**
 * TM-01: a terminal tab's menu, from its visible button or a right-click on the tab: Rename and Close. `open` is held
 * by the tab strip so a right-click can open it.
 */
export function TerminalTabMenu({
  terminal,
  open,
  onOpenChange,
  rename,
  close,
  className,
}: {
  terminal: Term;
  open: boolean;
  onOpenChange(open: boolean): void;
  rename(): void;
  close(): void;
  className?: string;
}) {
  const label = terminalLabel(terminal);
  return (
    <Menu.Root open={open} onOpenChange={onOpenChange} modal={false}>
      <Tooltip label="Terminal actions">
        <Menu.Trigger asChild>
          <button
            type="button"
            aria-label={`Actions for ${label}`}
            className={cx(nameIconButton, '!size-6', className)}
          >
            <Ellipsis className="size-4" aria-hidden="true" />
          </button>
        </Menu.Trigger>
      </Tooltip>
      <Menu.Portal>
        <Menu.Content
          aria-label={`Actions for ${label}`}
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className="ade-pop z-50 min-w-44 rounded-[var(--radius)] border border-line bg-[var(--surface-glass)] p-1 shadow-[var(--shadow-pop)] backdrop-blur-xl"
        >
          {/* The menu closes first, so the field that opens next keeps the focus. */}
          <Menu.Item onSelect={() => setTimeout(rename, 0)} className={itemClass}>
            <Pencil className="size-3.5 text-accent-soft" aria-hidden="true" />
            Rename
          </Menu.Item>
          <Menu.Item onSelect={close} className={itemClass}>
            <span
              aria-hidden="true"
              className="inline-flex size-3.5 items-center justify-center text-ink-muted"
            >
              ×
            </span>
            Close
          </Menu.Item>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
