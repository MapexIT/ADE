import { Download, ExternalLink, RefreshCw, RotateCw } from 'lucide-react';
import { Button, SectionLabel } from '@ade/ui';
import type { UpdateState } from '@ade/contracts';
import { checkForUpdates, downloadUpdate, installUpdate, openReleasePage, setDailyCheck, useUpdates } from '../lib/updates.ts';
import { Switch } from './Switch.tsx';

const words = (s: UpdateState): string => {
  switch (s.status) {
    case 'off':
      return s.message ?? 'This is a development build. Installed copies of ADE can update themselves.';
    case 'idle':
      return 'ADE has not looked for a new version since it started.';
    case 'checking':
      return 'Looking for a new version…';
    case 'current':
      return 'This is the latest version.';
    case 'available':
      return s.canInstall ? `ADE ${s.version} is available.` : `ADE ${s.version} is available. Install it from the release page, as you installed this one.`;
    case 'downloading':
      return `Downloading ADE ${s.version}: ${s.percent ?? 0}%`;
    case 'ready':
      return `ADE ${s.version} is downloaded. It is installed when you restart.`;
    case 'failed':
      return s.message ?? 'ADE could not look for updates.';
  }
};

/** The next step for the state: download, restart, or the release page where ADE cannot install it itself. */
function NextStep({ state }: { state: UpdateState }) {
  if (state.status === 'ready') {
    return (
      <Button size="dense" variant="primary" onClick={() => void installUpdate()} icon={<RotateCw className="size-4" aria-hidden="true" />}>
        Restart and install
      </Button>
    );
  }
  if (!state.version || state.status === 'checking') return null;
  if (!state.canInstall) {
    return (
      <Button size="dense" variant="primary" onClick={() => void openReleasePage()} icon={<ExternalLink className="size-4" aria-hidden="true" />}>
        Open release page
      </Button>
    );
  }
  return (
    <Button size="dense" variant="primary" busy={state.status === 'downloading'} onClick={() => void downloadUpdate()} icon={<Download className="size-4" aria-hidden="true" />}>
      {state.status === 'failed' ? 'Download again' : 'Download'}
    </Button>
  );
}

/** PK-03: Settings, Updates. */
export function UpdateSettings() {
  const { state, daily } = useUpdates();
  if (!state) return null;
  const busy = state.status === 'checking' || state.status === 'downloading';
  return (
    <section aria-label="Updates" className="flex flex-col gap-2">
      <SectionLabel>Updates</SectionLabel>
      <div className="flex flex-wrap items-center gap-3 rounded-[var(--radius)] border border-line bg-surface px-3 py-2">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          {/* A development build has Electron's version number, not ADE's. */}
          <span className="font-semibold">{state.status === 'off' && !state.message ? 'ADE' : `ADE ${state.current}`}</span>
          <span role="status" className="break-words text-[12px] text-ink-muted">
            {words(state)}
          </span>
        </div>
        {state.status === 'off' || state.status === 'ready' ? null : (
          <Button size="dense" disabled={busy} onClick={() => void checkForUpdates()} icon={<RefreshCw className="size-4" aria-hidden="true" />}>
            Check for updates
          </Button>
        )}
        <NextStep state={state} />
      </div>
      <div className="flex items-center justify-between gap-4">
        <label htmlFor="settings-updates-daily">Look for a new version once a day</label>
        <Switch id="settings-updates-daily" checked={daily} onCheckedChange={(on) => void setDailyCheck(on)} aria-describedby="settings-updates-hint" />
      </div>
      <p id="settings-updates-hint" className="m-0 text-[12px] text-ink-muted">
        Asks GitHub for the latest release and sends nothing about you or your work. ADE never downloads or installs a version until you press the button.
      </p>
    </section>
  );
}

/** One line at the top once a new version is known, until the user acts on it or puts it off. */
export function UpdateBar() {
  const { state, later } = useUpdates();
  if (!state?.version || state.version === later || !['available', 'ready'].includes(state.status)) return null;
  return (
    <div role="status" className="ade-fade-in flex flex-wrap items-center gap-3 border-b border-line bg-accent-tint px-4 py-2" data-testid="update-bar">
      <Download className="size-4 shrink-0 text-accent" aria-hidden="true" />
      <span className="min-w-0 flex-1 text-ink">{words(state)}</span>
      <NextStep state={state} />
      <Button size="dense" variant="ghost" onClick={() => useUpdates.setState({ later: state.version })}>
        Later
      </Button>
    </div>
  );
}
