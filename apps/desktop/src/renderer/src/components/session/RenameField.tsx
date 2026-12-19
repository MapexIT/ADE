import { Pencil } from 'lucide-react';
import { cx } from '@ade/ui';
import { SESSION_NAME_MAX, type Session } from '@ade/contracts';
import {
  derivedName,
  editableName,
  renameSession,
  useRename,
  type RenamePlace,
} from '../../lib/rename-session.ts';
import { shortcut } from '../../lib/shortcuts.ts';
import { InlineNameField, nameIconButton } from '../InlineNameField.tsx';
import { Tooltip } from '../Tooltip.tsx';

/** PL-11: the pencil beside a session's name. `name` is said when several are on screen. */
export function RenameButton({
  sessionId,
  place,
  list,
  name,
  className,
}: {
  sessionId: string;
  place: RenamePlace;
  list?: string;
  name?: string;
  className?: string;
}) {
  return (
    <Tooltip label="Rename" {...(place === 'list' ? { shortcut: shortcut('session.rename').label } : {})}>
      <button
        type="button"
        aria-label={name ? `Rename session ${name}` : 'Rename'}
        className={cx(nameIconButton, className)}
        onClick={() => useRename.getState().start(sessionId, place, list)}
      >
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
  const stop = useRename((r) => r.stop);
  return (
    <InlineNameField
      initial={editableName(session)}
      placeholder={derivedName(session)}
      maxLength={SESSION_NAME_MAX}
      label="Session name"
      save={async (typed) => {
        const saved = await renameSession(session, typed);
        if (saved) stop();
        return saved;
      }}
      cancel={stop}
      {...(className ? { className } : {})}
    />
  );
}
