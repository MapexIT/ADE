import * as Popover from '@radix-ui/react-popover';
import { CornerDownLeft, History, Search, SendHorizontal, SquareSlash, TextCursorInput } from 'lucide-react';
import { useEffect, useId, useMemo, useState, type KeyboardEvent } from 'react';
import { Button, cx } from '@ade/ui';
import type { AvailableCommand } from '@ade/contracts';
import { inputHintText, rankCommands, slashQuery, type CommandSource } from '../../lib/agent-commands.ts';
import { isToolCommand } from '../../lib/session-tools.ts';
import { Tooltip } from '../Tooltip.tsx';

/**
 * ST-04: the agent's slash commands, in three places that share this file:
 * - the `/` menu that opens while a command is typed (arrow keys, Enter or Tab to pick, Escape to close);
 * - the Commands browser, a searchable list with what each command does and what input it takes;
 * - the input hint under the box once a command that takes input is picked.
 * Used by a session's composer and by New session's first prompt.
 */

/** State and keys for the `/` menu over one text box (Strategy for both boxes that use it). */
export function useSlashMenu({
  commands,
  recent,
  text,
  onPick,
}: {
  commands: readonly AvailableCommand[];
  recent: readonly string[];
  text: string;
  /** Called with the command picked from the menu. */
  onPick: (command: AvailableCommand) => void;
}) {
  const listId = useId();
  const query = slashQuery(text);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const items = useMemo(() => (query === null ? [] : rankCommands(commands, query, recent).map((r) => r.command)), [commands, query, recent]);
  const open = items.length > 0 && dismissed !== text;
  const current = open ? Math.min(active, items.length - 1) : -1;

  // A new query starts from the best match.
  useEffect(() => setActive(0), [query]);

  return {
    open,
    items,
    active: current,
    listId,
    optionId: (i: number) => `${listId}-${i}`,
    setActive,
    pick(command: AvailableCommand) {
      setDismissed(null);
      onPick(command);
    },
    /** True when the key was the menu's: the caller then does nothing else with it. */
    keyDown(e: KeyboardEvent): boolean {
      if (!open || e.altKey || e.ctrlKey || e.metaKey) return false;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const step = e.key === 'ArrowDown' ? 1 : -1;
        setActive((current + step + items.length) % items.length);
        return true;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setDismissed(text);
        return true;
      }
      const chosen = items[current];
      if (!chosen) return false;
      // Enter on a command already typed out in full sends it, as it would without the menu. One of ADE's runs here.
      if (e.key === 'Enter' && !e.shiftKey && text.trim() === `/${chosen.name}` && !isToolCommand(chosen)) return false;
      if ((e.key === 'Enter' && !e.shiftKey) || (e.key === 'Tab' && !e.shiftKey)) {
        e.preventDefault();
        setDismissed(null);
        onPick(chosen);
        return true;
      }
      return false;
    },
    /** For the text box: ties it to the open list for screen readers. */
    inputProps: open
      ? { 'aria-controls': listId, 'aria-activedescendant': `${listId}-${current}`, 'aria-autocomplete': 'list' as const }
      : { 'aria-autocomplete': 'list' as const },
  };
}

export type SlashMenuState = ReturnType<typeof useSlashMenu>;

/** The `/` menu, above the box it belongs to. */
export function SlashMenu({ menu, agent, className }: { menu: SlashMenuState; agent: string; className?: string }) {
  if (!menu.open) return null;
  return (
    <div
      data-testid="slash-menu"
      className={cx(
        'ade-pop absolute bottom-full left-0 z-20 mb-1 flex w-[28rem] max-w-full flex-col rounded-[var(--radius)] border border-line bg-[var(--surface-glass)] shadow-[var(--shadow-pop)] backdrop-blur-xl',
        className,
      )}
    >
      <ul id={menu.listId} role="listbox" aria-label={`${agent} commands`} className="m-0 max-h-64 list-none overflow-auto p-1">
        {menu.items.map((c, i) => (
          <li
            key={c.name}
            id={menu.optionId(i)}
            role="option"
            aria-selected={i === menu.active}
            // The box keeps focus: a pointer press must not move it before the pick.
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => menu.setActive(i)}
            onClick={() => menu.pick(c)}
            className={cx('flex cursor-pointer flex-col gap-0.5 rounded-[var(--radius-small)] px-2.5 py-1.5', i === menu.active ? 'bg-accent-tint' : 'hover:bg-accent-tint/60')}
          >
            <CommandLine command={c} />
          </li>
        ))}
      </ul>
      <p className="m-0 flex flex-wrap gap-x-3 border-t border-line px-2.5 py-1.5 text-[11px] text-ink-muted">
        <span>Up and down to move</span>
        <span>Enter or Tab to pick</span>
        <span>Escape to close</span>
      </p>
    </div>
  );
}

/** Name, what it does and what input it takes, the same in the menu and the browser. */
function CommandLine({ command }: { command: AvailableCommand }) {
  return (
    <>
      <span className="flex flex-wrap items-baseline gap-x-2">
        <span className="font-mono font-semibold text-ink">/{command.name}</span>
        {command.hint ? <span className="font-mono text-[12px] text-ink-muted">&lt;{command.hint}&gt;</span> : null}
        {isToolCommand(command) ? <span className="ml-auto text-[11px] text-ink-muted">in ADE</span> : null}
      </span>
      <span className="text-[12px] text-ink-muted">{command.description || 'No description from the agent.'}</span>
    </>
  );
}

/** One sentence on where the list came from (rule 5: say what is known, and how). */
export function sourceText(source: CommandSource, agent: string): string {
  if (source === 'session') return `Advertised by ${agent} in this session.`;
  if (source === 'remembered') return `Remembered from your last ${agent} session. ${agent} may offer different ones once it starts.`;
  return `${agent} has not advertised any commands yet. They appear once a session has started.`;
}

/**
 * The Commands browser: a button that opens a searchable list of the agent's commands. Picking one puts it in the box;
 * a command that takes no input can also be sent straight away when `onSend` is given.
 */
export function CommandBrowser({
  commands,
  recent,
  source,
  agent,
  onInsert,
  onSend,
  disabled,
}: {
  commands: readonly AvailableCommand[];
  recent: readonly string[];
  source: CommandSource;
  agent: string;
  onInsert: (command: AvailableCommand) => void;
  onSend?: (command: AvailableCommand) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const searchId = useId();
  const ranked = useMemo(() => rankCommands(commands, query, recent).map((r) => r.command), [commands, query, recent]);
  const recentOnes = !query.trim() ? recent.map((name) => commands.find((c) => c.name === name)).filter((c): c is AvailableCommand => !!c) : [];
  const rest = recentOnes.length ? ranked.filter((c) => !recentOnes.includes(c)) : ranked;

  const choose = (command: AvailableCommand, send: boolean) => {
    setOpen(false);
    setQuery('');
    if (send && onSend) onSend(command);
    else onInsert(command);
  };

  const row = (c: AvailableCommand) => (
    <li key={c.name} className="flex items-start gap-2 rounded-[var(--radius-small)] px-1 py-0.5 hover:bg-accent-tint/60">
      <button
        type="button"
        onClick={() => choose(c, false)}
        aria-label={`Use /${c.name}: ${c.description}${c.hint ? `. Takes ${c.hint}` : ''}`}
        className="flex min-w-0 flex-1 flex-col gap-0.5 rounded-[var(--radius-small)] px-1.5 py-1 text-left focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
      >
        <CommandLine command={c} />
      </button>
      {onSend && !c.hint ? (
        <Tooltip label={`Send /${c.name} to ${agent} now`}><Button
          size="dense"
          variant="ghost"
          className="mt-1 shrink-0"
          aria-label={`Send /${c.name} now`}
          onClick={() => choose(c, true)}
          icon={<SendHorizontal className="size-4" aria-hidden="true" />}
        >
          Send
        </Button></Tooltip>
      ) : null}
    </li>
  );

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery('');
      }}
    >
      <Tooltip label="Commands" description={`The slash commands ${agent} offers, with what each one does.`}>
        <Popover.Trigger asChild>
          <button
            type="button"
            data-testid="command-browser"
            disabled={disabled}
            aria-label={`${agent} commands: ${commands.length ? `${commands.length} available` : 'none yet'}`}
            className={cx(
              'inline-flex min-h-9 items-center gap-1.5 rounded-[var(--radius)] border px-3 transition-[border-color,background-color,color] duration-[var(--motion)] ease-[var(--ease)]',
              'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50',
              commands.length ? 'border-line text-ink hover:border-accent hover:bg-accent-tint' : 'border-line text-ink-muted hover:border-line-strong',
            )}
          >
            <SquareSlash className="size-4" aria-hidden="true" />
            <span>Commands</span>
            {commands.length ? <span className="rounded-full bg-accent-tint px-1.5 font-semibold tabular-nums text-ink">{commands.length}</span> : null}
          </button>
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          aria-label={`${agent} commands`}
          className="ade-pop z-50 flex max-h-[min(32rem,var(--radix-popover-content-available-height))] w-[30rem] max-w-[calc(100vw-24px)] flex-col gap-2 rounded-[var(--radius)] border border-line bg-[var(--surface-glass)] p-3 shadow-[var(--shadow-pop)] backdrop-blur-xl"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 font-semibold text-ink">
              <SquareSlash className="size-4 text-accent" aria-hidden="true" />
              {agent} commands
            </span>
            <span className="text-[12px] text-ink-muted">{commands.length === 1 ? '1 command' : `${commands.length} commands`}</span>
          </div>
          {commands.length ? (
            <>
              <label htmlFor={searchId} className="relative flex items-center">
                <span className="sr-only">Search commands</span>
                <Search className="pointer-events-none absolute left-2.5 size-4 text-ink-muted" aria-hidden="true" />
                <input
                  id={searchId}
                  type="search"
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && ranked[0]) {
                      e.preventDefault();
                      choose(ranked[0], false);
                    }
                  }}
                  placeholder="Search by name or what it does"
                  className="w-full rounded-[var(--radius)] border border-line-control bg-bg py-1.5 pl-8 pr-2.5 text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
                />
              </label>
              <div className="-mx-1 min-h-0 flex-1 overflow-auto">
                {recentOnes.length ? (
                  <section aria-label="Recently used">
                    <h3 className="m-0 flex items-center gap-1 px-2 pb-0.5 pt-1 text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
                      <History className="size-3.5" aria-hidden="true" /> Recently used
                    </h3>
                    <ul className="m-0 list-none p-0">{recentOnes.map(row)}</ul>
                  </section>
                ) : null}
                {rest.length ? (
                  <section aria-label={recentOnes.length ? 'All commands' : 'Commands'}>
                    {recentOnes.length ? <h3 className="m-0 px-2 pb-0.5 pt-2 text-[11px] font-semibold uppercase tracking-wide text-ink-muted">All commands</h3> : null}
                    <ul className="m-0 list-none p-0">{rest.map(row)}</ul>
                  </section>
                ) : null}
                {!ranked.length ? <p className="m-0 px-2 py-3 text-ink-muted">No command matches “{query}”.</p> : null}
              </div>
            </>
          ) : null}
          <p className="m-0 border-t border-line pt-2 text-[12px] text-ink-muted">
            {sourceText(source, agent)}
            {commands.length ? (
              <>
                {' '}
                <span className="inline-flex items-center gap-1">
                  Or type <kbd className="rounded-[var(--radius-small)] border border-line px-1 font-mono">/</kbd> in the box.
                </span>
              </>
            ) : null}
          </p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Under the box: what the picked command expects, until something is typed after it. */
export function CommandInputHint({ text, commands, id }: { text: string; commands: readonly AvailableCommand[]; id?: string }) {
  const hint = inputHintText(text, commands);
  const name = /^\/(\S+)/.exec(text)?.[1];
  if (!hint || !name) return null;
  return (
    <p id={id} data-testid="command-input-hint" className="m-0 mt-1 flex items-center gap-1.5 text-[12px] text-ink-muted">
      <TextCursorInput className="size-3.5 text-accent" aria-hidden="true" />
      <span>
        <span className="font-mono text-ink">/{name}</span> takes {hint}. Type it, then press <CornerDownLeft className="inline size-3" aria-label="Enter" />.
      </span>
    </p>
  );
}

