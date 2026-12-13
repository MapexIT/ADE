import { Coffee } from 'lucide-react';
import { awakeChipText } from '@ade/session-core';
import { Button } from '@ade/ui';
import { useAwakeStatus } from '../../lib/awake.ts';
import { useStore } from '../../lib/store.ts';
import { Tooltip } from '../Tooltip.tsx';

/**
 * PL-16: "Keeping this computer awake · 2 sessions" while the OS holds the computer awake for ADE, "Could not keep
 * this computer awake" when it refused, and nothing otherwise. Opens Settings, where the hold is set.
 */
export function StayAwakeChip() {
  const status = useAwakeStatus();
  const set = useStore((s) => s.set);
  const text = status ? awakeChipText(status) : null;
  if (!status || !text) return null;
  const refused = status.reason === 'refused';
  const description = refused
    ? 'ADE asked the operating system not to sleep while agents work, and it refused. Click to change it in Settings.'
    : 'Agents are working, so ADE asks the operating system not to sleep. Closing the lid may still put this computer to sleep, and the display can still turn off. Click to change it in Settings.';
  return (
    <Tooltip label={text} description={description}>
      <Button
        size="dense"
        variant="ghost"
        data-testid="stay-awake-chip"
        className={refused ? 'text-ink' : 'text-accent-soft'}
        onClick={() => set({ settingsOpen: true })}
        aria-label={text}
        icon={<Coffee className="size-4" aria-hidden="true" />}
      >
        <span className="hidden text-ink 2xl:inline" data-fit-hide="1">
          {text}
        </span>
      </Button>
    </Tooltip>
  );
}
