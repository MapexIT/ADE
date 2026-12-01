import { EmptyState } from '@ade/ui';
import { ChartGantt } from 'lucide-react';

/**
 * WA-15 Fleet board: Observe's default view. OB-T00 placeholder; WA-15 replaces this file (docs/FEATURES.md,
 * WA-15, and the spec's section 4). It is rendered by `ObserveScreen` when the Board tab is selected.
 */
export function FleetBoard() {
  return (
    <EmptyState
      icon={<ChartGantt className="size-5" />}
      title="The board arrives with WA-15."
      body="One lane per agent on a shared time axis. Until then, Agents and Teams show every session."
    />
  );
}
