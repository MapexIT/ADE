import { EmptyState } from '@ade/ui';
import { ScrollText } from 'lucide-react';

/**
 * WA-16 Activity stream: the column the Stream button opens beside every Observe view. OB-T00 placeholder; WA-16
 * replaces this file (docs/FEATURES.md, WA-16, and the spec's section 5). `ObserveScreen` hosts it in a 380 px
 * column and owns the open state.
 */
export function ActivityStream() {
  return (
    <EmptyState
      icon={<ScrollText className="size-5" />}
      title="The stream arrives with WA-16."
      body="One live list of what every agent did, in time order."
    />
  );
}
