import { sessionsDock } from '../lib/session-tabs.ts';
import { CatchUpRoot } from './CatchUp.tsx';
import { PanelDock } from './PanelDock.tsx';

/** Screen 1 as a Dockview workspace. The layout is saved in the host and survives a restart (M1-T04). */
export function SessionsWorkspace() {
  return (
    <>
      <PanelDock dock={sessionsDock} />
      {/* PL-07: mounted here, not in the list panel, so the seen rule and Ctrl+Shift+J work with the list closed. */}
      <CatchUpRoot />
    </>
  );
}
