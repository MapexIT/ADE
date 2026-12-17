import { ALWAYS_ON_SETTING } from '@ade/contracts';
import { Button, PageHeader } from '@ade/ui';
import { PanelLeftClose, PanelLeftOpen, Radar, Settings } from 'lucide-react';
import { useEffect, useState } from 'react';
import { host } from '../lib/bridge.ts';
import { PAGES } from '../lib/pages.ts';
import { useSentinel } from '../lib/sentinel.ts';
import { attempt, useStore } from '../lib/store.ts';
import { ActivityPanel } from './sentinel/ActivityPanel.tsx';
import { Picker } from './sentinel/Picker.tsx';
import { Watched } from './sentinel/Watched.tsx';
import { Switch } from './Switch.tsx';
import { Tooltip } from './Tooltip.tsx';

/** CO-17 Sentinel: choose an item in the middle, the watched ones are pinned on the right, the activity opens on the left. */
export function SentinelScreen() {
  const activityOpen = useSentinel((s) => s.activityOpen);
  const showActivity = useSentinel((s) => s.showActivity);
  const set = useStore((s) => s.set);
  const settingsOpen = useStore((s) => s.settingsOpen);
  const [alwaysOn, setAlwaysOn] = useState<boolean | null>(null);
  // PL-18: also read again when Settings closes, where it can be changed too.
  useEffect(() => {
    if (!settingsOpen) void attempt(() => host.call('settings.get', { key: ALWAYS_ON_SETTING })).then((v) => setAlwaysOn(v?.value === true));
  }, [settingsOpen]);
  const change = async (on: boolean) => {
    setAlwaysOn(on);
    if (!(await attempt(() => host.call('settings.set', { key: ALWAYS_ON_SETTING, value: on })))) setAlwaysOn(!on);
  };
  const Toggle = activityOpen ? PanelLeftClose : PanelLeftOpen;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        title="Sentinel"
        icon={<Radar className="size-5" />}
        description={PAGES.find((p) => p.tab === 'sentinel')?.description}
        actions={
          <>
            <Tooltip label="Always on" description="Closing the window only hides it; ADE keeps watching behind its icon in the system tray">
              <label className="flex min-h-9 items-center gap-2 px-2">
                Always on
                <Switch checked={alwaysOn === true} disabled={alwaysOn === null} onCheckedChange={(on) => void change(on)} />
              </label>
            </Tooltip>
            <Button size="dense" aria-expanded={activityOpen} aria-controls={activityOpen ? 'sentinel-activity' : undefined} icon={<Toggle className="size-4" aria-hidden="true" />} onClick={() => showActivity(!activityOpen)}>
              Activity
            </Button>
            <Tooltip label="Sentinel settings">
              <Button size="icon" aria-label="Sentinel settings" icon={<Settings className="size-4" aria-hidden="true" />} onClick={() => set({ settingsOpen: true, settingsSection: 'sentinel' })} />
            </Tooltip>
          </>
        }
      />
      <div className="relative flex min-h-0 flex-1">
        {activityOpen ? <ActivityPanel onClose={() => showActivity(false)} /> : null}
        <Picker />
        <Watched />
      </div>
    </div>
  );
}
