import { givenTitle } from '@ade/session-core';
import { LayoutDashboard, Plus, RotateCcw } from 'lucide-react';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import { DockviewReact, themeDark, type DockviewApi, type DockviewReadyEvent, type IDockviewPanelProps, type IWatermarkPanelProps } from 'dockview-react';
import 'dockview-react/dist/styles/dockview.css';
import { Button } from '@ade/ui';
import { useEffect, useMemo, useRef } from 'react';
import { host } from '../lib/bridge.ts';
import { defaultLayout, PANELS, showPanel, workspaceLayout, type PanelParams } from '../lib/layout.ts';
import { useStore } from '../lib/store.ts';
import { PanelApiContext, PanelSessionContext, panelSession, SessionTabContext } from '../lib/panel-session.ts';
import { tabSession, useSessionTabs } from '../lib/session-tabs.ts';
import { SessionListContext } from '../lib/session-lists.ts';
import { SESSION_LISTS_KEY, SESSION_TABS_KEY, wireSessionTabs } from '../lib/session-tabs-wire.ts';
import { PinnedBar } from './PinnedBar.tsx';
import { SessionListBar, SessionTabBar } from './SessionTabBar.tsx';
import { CatchUpRoot } from './CatchUp.tsx';
import { EditorPanel } from './EditorPanel.tsx';
import { Inspector } from './Inspector.tsx';
import { SessionsList } from './SessionsList.tsx';
import { SessionView } from './session/SessionView.tsx';
import { TerminalPanel } from './terminal/TerminalsScreen.tsx';

const LAYOUT_KEY = 'layout.sessions.v1';

const short = (title: string) => (title.length > 40 ? `${title.slice(0, 39)}…` : title);

/**
 * PL-14: a session panel: a tab with a session of its own. The current one shows the selected session, so the list and
 * the panel that shows it read as one; the tab names the session.
 */
function SessionPanel({ api }: IDockviewPanelProps<PanelParams>) {
  const id = api.id;
  const workspaceId = useStore((s) => s.workspaceId);
  // Before the tabs are known (the layout is loading), the panel shows the selection.
  const current = useSessionTabs((t) => t.current === id || !t.ids.includes(id));
  const own = useSessionTabs((t) => tabSession(t, id, workspaceId));
  const tab = useMemo(() => ({ id, current, sessionId: own }), [id, current, own]);
  const name = useStore((s) => {
    const shown = current ? panelSession(s, null) : own ? s.sessions[own] : null;
    return shown ? short(givenTitle(shown)) : null;
  });
  useEffect(() => api.setTitle(name ? `Session · ${name}` : 'Session'), [api, name]);
  return (
    <SessionTabContext.Provider value={tab}>
      <PanelApiContext.Provider value={api}>
        <div className="flex h-full min-h-0 flex-col">
          <SessionTabBar panelId={id} onUse={() => api.setActive()} />
          <div className="min-h-0 flex-1">
            <SessionView />
          </div>
        </div>
      </PanelApiContext.Provider>
    </SessionTabContext.Provider>
  );
}

/**
 * PL-14: an inspector or terminal panel, following the selection or pinned to one session (its params). A pinned one
 * says so, in words, on its tab and in a bar at its top.
 */
function sessionBound(label: string, Body: React.FunctionComponent) {
  return function Bound({ api, params }: IDockviewPanelProps<PanelParams>) {
    const pinned = params?.sessionId ?? null;
    const shown = useStore((s) => panelSession(s, pinned));
    const isPinned = !!(pinned && shown?.id === pinned);
    useEffect(() => {
      const name = shown ? short(givenTitle(shown)) : null;
      api.setTitle(isPinned ? `${label} · ${name} · pinned` : label);
    }, [api, shown, isPinned]);
    return (
      <PanelSessionContext.Provider value={pinned}>
        <PanelApiContext.Provider value={api}>
          <div className="flex h-full min-h-0 flex-col">
            {isPinned ? <PinnedBar sessionId={pinned!} onFollow={() => api.updateParameters({ sessionId: null })} /> : null}
            <div className="min-h-0 flex-1">
              <Body />
            </div>
          </div>
        </PanelApiContext.Provider>
      </PanelSessionContext.Provider>
    );
  };
}

const InspectorPanel = sessionBound('Inspector', Inspector);
const TerminalPanelBound = sessionBound('Terminal', TerminalPanel);

function SessionsPanel({ api }: IDockviewPanelProps) {
  const count = useStore((s) => Object.keys(s.sessions).length);
  useEffect(() => {
    api.setTitle(count ? `Sessions · ${count}` : 'Sessions');
  }, [api, count]);
  return (
    <SessionListContext.Provider value={api.id}>
      <div className="flex h-full min-h-0 flex-col">
        <SessionListBar />
        <div className="min-h-0 flex-1">
          <SessionsList />
        </div>
      </div>
    </SessionListContext.Provider>
  );
}

const components: Record<string, React.FunctionComponent<IDockviewPanelProps>> = {
  sessions: guarded('The sessions list', SessionsPanel),
  session: guarded('The session panel', SessionPanel),
  inspector: guarded('The inspector', InspectorPanel),
  terminal: guarded('The terminal panel', TerminalPanelBound),
  editor: guarded('The editor', () => <EditorPanel />),
};

/** HI-20: a panel that fails shows its error in its own place; the other panels go on. */
function guarded(where: string, Panel: React.FunctionComponent<IDockviewPanelProps>): React.FunctionComponent<IDockviewPanelProps> {
  return function GuardedPanel(props) {
    return (
      <ErrorBoundary where={where}>
        <Panel {...props} />
      </ErrorBoundary>
    );
  };
}

const theme = { ...themeDark, name: 'ade', className: `${themeDark.className} dockview-theme-ade` };

/** Shown when every panel is closed, so the user is never left with an empty screen. */
function EmptyDock({ containerApi }: IWatermarkPanelProps) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
      <LayoutDashboard className="size-8 text-accent-soft" aria-hidden="true" />
      <p className="m-0 text-ink-muted">All panels are closed.</p>
      <div className="flex flex-wrap justify-center gap-2">
        {PANELS.map((p) => (
          <Button key={p.id} size="dense" variant="secondary" onClick={() => showPanel(containerApi, p.id)} icon={<Plus className="size-4" aria-hidden="true" />}>
            Show {p.title.toLowerCase()}
          </Button>
        ))}
        <Button size="dense" variant="primary" onClick={() => defaultLayout(containerApi)} icon={<RotateCcw className="size-4" aria-hidden="true" />}>
          Reset layout
        </Button>
      </div>
    </div>
  );
}

/** Screen 1 as a Dockview workspace. The layout is saved in the host and survives a restart (M1-T04). */
export function SessionsWorkspace() {
  const apiRef = useRef<DockviewApi | null>(null);
  const editor = useStore((s) => s.editor);

  // Dockview keeps its instance across React's StrictMode remount and calls onReady only once, so the effect
  // attaches again after the simulated unmount instead of relying on onReady.
  useEffect(() => {
    if (apiRef.current) workspaceLayout.attach(apiRef.current);
    return () => workspaceLayout.attach(null);
  }, []);

  const onReady = (event: DockviewReadyEvent) => {
    apiRef.current = event.api;
    workspaceLayout.attach(event.api);
    void host
      .call('settings.get', { key: LAYOUT_KEY })
      .then(({ value }) => {
        try {
          if (value) event.api.fromJSON(value as Parameters<DockviewApi['fromJSON']>[0]);
          else defaultLayout(event.api);
        } catch {
          defaultLayout(event.api);
        }
      })
      .catch(() => defaultLayout(event.api))
      // A file opened before the saved layout loaded still gets its editor.
      .finally(async () => {
        const [tabs, lists] = await Promise.all([SESSION_TABS_KEY, SESSION_LISTS_KEY].map((key) => host.call('settings.get', { key }).catch(() => null)));
        wireSessionTabs(event.api, tabs?.value, lists?.value);
        if (useStore.getState().editor) showPanel(event.api, 'editor');
      });
    let timer: ReturnType<typeof setTimeout> | null = null;
    const persist = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      void host.call('settings.set', { key: LAYOUT_KEY, value: event.api.toJSON() });
    };
    event.api.onDidLayoutChange(() => {
      workspaceLayout.changed();
      if (timer) clearTimeout(timer);
      timer = setTimeout(persist, 150);
    });
    // A change made just before quitting is still saved.
    window.addEventListener('beforeunload', () => timer && persist());
  };

  // Opening a file shows the editor panel, next to whatever panels are still open.
  useEffect(() => {
    const api = apiRef.current;
    if (api && editor) showPanel(api, 'editor');
  }, [editor]);

  return (
    <>
      <DockviewReact className="h-full" components={components} onReady={onReady} theme={theme} watermarkComponent={EmptyDock} />
      {/* PL-07: mounted here, not in the list panel, so the seen rule and Ctrl+Shift+J work with the list closed. */}
      <CatchUpRoot />
    </>
  );
}
