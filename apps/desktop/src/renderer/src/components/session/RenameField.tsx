import { Check, Pencil, X } from 'lucide-react';
import { cx } from '@ade/ui';
import { SESSION_NAME_MAX, type Session } from '@ade/contracts';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { derivedName, editableName, renameSession, useRename, type RenamePlace } from '../../lib/rename-session.ts';
import { shortcut } from '../../lib/shortcuts.ts';
import { Tooltip } from '../Tooltip.tsx';

const iconButton =
  'inline-flex size-7 shrink-0 items-center justify-center rounded-[var(--radius-small)] text-ink-muted transition-[background-color,color,opacity] duration-[var(--motion)] ease-[var(--ease)] hover:bg-surface-raised hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

/** PL-11: the pencil beside a session's name. `name` is said when several are on screen. */
export function RenameButton({ sessionId, place, list, name, className }: { sessionId: string; place: RenamePlace; list?: string; name?: string; className?: string }) {
  return (
    <Tooltip label="Rename" {...(place === 'list' ? { shortcut: shortcut('session.rename').label } : {})}>
      <button type="button" aria-label={name ? `Rename session ${name}` : 'Rename'} className={cx(iconButton, className)} onClick={() => useRename.getState().start(sessionId, place, list)}>
        <Pencil className="size-3.5" aria-hidden="true" />
      </button>
    </Tooltip>
  );
}

/**
 * PL-11: the name, typed in place. Enter, the tick or a click elsewhere saves; Escape or the cross leaves it as it was.
 * Emptied, it goes back to the name ADE derives, which shows as the placeholder.
 */
export function RenameField({ session, className }: { session: Session; className?: string }) {
  const [name, setName] = useState(() => editableName(session));
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const latest = useRef(name);
  latest.current = name;
  const stop = useRename((r) => r.stop);
  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    if (await renameSession(session, latest.current)) stop();
  };
  const saveRef = useRef(save);
  saveRef.current = save;

  useEffect(() => {
    const opened = Date.now();
    input.current?.focus();
    input.current?.select();
    // The menu or palette this was chosen from hands the focus back to its own button as it closes.
    const keep = () => {
      if (Date.now() - opened < 500) setTimeout(() => input.current?.focus(), 0);
    };
    const field = input.current;
    field?.addEventListener('blur', keep);
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Node && !form.current?.contains(e.target)) void saveRef.current();
    };
    document.addEventListener('pointerdown', outside, true);
    return () => {
      field?.removeEventListener('blur', keep);
      document.removeEventListener('pointerdown', outside, true);
    };
  }, []);

  return (
    <form
      ref={form}
      onSubmit={(e) => void save(e)}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        stop();
      }}
      className={cx('flex min-w-0 items-center gap-0.5', className)}
    >
      <input
        ref={input}
        value={name}
        maxLength={SESSION_NAME_MAX}
        aria-label="Session name"
        placeholder={derivedName(session)}
        onChange={(e) => setName(e.target.value)}
        className="h-7 min-w-0 flex-1 rounded-[var(--radius-small)] border border-line-control bg-bg px-2 text-[13px] font-semibold text-ink placeholder:font-normal placeholder:text-ink-muted focus:border-accent focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-accent"
      />
      <Tooltip label="Save" shortcut="Enter">
        <button type="submit" aria-label="Save name" className={iconButton}>
          <Check className="size-4" aria-hidden="true" />
        </button>
      </Tooltip>
      <Tooltip label="Cancel" shortcut="Esc">
        <button type="button" aria-label="Cancel renaming" className={iconButton} onClick={stop}>
          <X className="size-4" aria-hidden="true" />
        </button>
      </Tooltip>
    </form>
  );
}
