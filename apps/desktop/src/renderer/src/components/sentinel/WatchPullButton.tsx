import { Button } from '@ade/ui';
import { Radar } from 'lucide-react';
import { useState } from 'react';
import { host } from '../../lib/bridge.ts';
import { useSentinel } from '../../lib/sentinel.ts';
import { attempt, useStore } from '../../lib/store.ts';

/** CO-17: puts the Sentinel on a pull request from its notification in Needs you; when it is on, shows it on the page. */
export function WatchPullButton({ url, title }: { url: string; title: string }) {
  const on = useSentinel((s) => !!s.watches?.some((w) => w.url === url && !w.stopping));
  const [busy, setBusy] = useState(false);
  const toast = useStore((s) => s.toast);
  const show = () => {
    useStore.getState().set({ inboxOpen: false });
    useStore.getState().setTab('sentinel');
  };
  const watch = async () => {
    setBusy(true);
    const done = await attempt(async () => {
      const item = await host.call('sentinel.lookup', { url });
      const home = (await host.call('sentinel.homes', { repo: item.repo })).workspaces.find((w) => w.matches);
      if (!home) throw new Error(`Open a clone of ${item.repo} in ADE first: a session for a pull request starts on its branch.`);
      return host.call('sentinel.watch', { item, workspaceId: home.id });
    });
    setBusy(false);
    if (done) toast(`The Sentinel watches ${done.ref}.`);
  };
  return (
    <Button size="dense" variant="ghost" busy={busy} icon={<Radar className="size-4" aria-hidden="true" />} aria-label={`${on ? 'Show in Sentinel' : 'Put Sentinel on'}: ${title}`} onClick={() => (on ? show() : void watch())}>
      {on ? 'Show in Sentinel' : 'Put Sentinel on'}
    </Button>
  );
}
