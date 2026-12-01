import { Button } from '@ade/ui';
import { Eye } from 'lucide-react';
import { usePeek } from '../../lib/peek.ts';
import { shortcut } from '../../lib/shortcuts.ts';
import { Tooltip } from '../Tooltip.tsx';
import { BUTTON_ID, PANEL_ID, togglePeek } from './controller.ts';

/** PL-09: the visible control for Ctrl Shift Space, in the top bar before Needs you. */
export function PeekButton() {
  const open = usePeek((p) => p.open);
  const keys = shortcut('peek.toggle');
  return (
    <Tooltip label="Peek" description="Glance at a session and answer it without leaving this page" shortcut={keys.label}>
      <Button
        id={BUTTON_ID}
        size="dense"
        variant={open ? 'secondary' : 'ghost'}
        onClick={togglePeek}
        aria-label="Peek at a session"
        aria-expanded={open}
        aria-controls={PANEL_ID}
        aria-keyshortcuts={keys.aria}
        icon={<Eye className={open ? 'size-4 text-accent-soft' : 'size-4'} aria-hidden="true" />}
      >
        <span className="hidden xl:inline" data-fit-hide="2">Peek</span>
      </Button>
    </Tooltip>
  );
}
