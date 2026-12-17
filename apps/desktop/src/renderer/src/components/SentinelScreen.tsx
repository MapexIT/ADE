import { Button, PageHeader } from '@ade/ui';
import { PanelRightClose, PanelRightOpen, Radar } from 'lucide-react';
import { AnimatePresence } from 'motion/react';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { PAGES } from '../lib/pages.ts';
import { ActivityPanel } from './sentinel/ActivityPanel.tsx';
import { Picker } from './sentinel/Picker.tsx';
import { Watched } from './sentinel/Watched.tsx';

const TOGGLE_ID = 'sentinel-activity-button';

/** CO-17 Sentinel: choose an item in the middle, the watched ones are pinned on the right, the activity opens over them. */
export function SentinelScreen() {
  // Like Peek, the activity belongs to the visit: leaving the page closes it.
  const [activityOpen, setActivityOpen] = useState(false);
  const close = () => {
    // Focus inside the flyout goes back to its button.
    if (document.getElementById('sentinel-activity')?.contains(document.activeElement)) document.getElementById(TOGGLE_ID)?.focus();
    setActivityOpen(false);
  };
  const Toggle = activityOpen ? PanelRightClose : PanelRightOpen;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        title="Sentinel"
        icon={<Radar className="size-5" />}
        description={PAGES.find((p) => p.tab === 'sentinel')?.description}
        actions={
          <Button id={TOGGLE_ID} size="dense" aria-expanded={activityOpen} aria-controls={activityOpen ? 'sentinel-activity' : undefined} icon={<Toggle className="size-4" aria-hidden="true" />} onClick={() => (activityOpen ? close() : setActivityOpen(true))}>
            Activity
          </Button>
        }
      />
      <div className="relative flex min-h-0 flex-1">
        <Picker />
        <Watched />
      </div>
      {/* Outside the page, which moves while it opens and would carry a fixed panel with it. */}
      {createPortal(<AnimatePresence>{activityOpen ? <ActivityPanel key="activity" onClose={close} /> : null}</AnimatePresence>, document.body)}
    </div>
  );
}
