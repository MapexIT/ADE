import { givenTitle } from '@ade/session-core';
import { LayoutDashboard, Plus, RotateCcw } from 'lucide-react';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import { DockviewReact, themeDark, type DockviewApi, type DockviewReadyEvent, type IDockviewPanelProps, type IWatermarkPanelProps } from 'dockview-react';
import 'dockview-react/dist/styles/dockview.css';
import { Button } from '@ade/ui';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { host } from '../lib/bridge.ts';
import { defaultLayout, PANELS, showPanel, workspaceLayout, type PanelParams } from '../lib/layout.ts';
import { useStore } from '../lib/store.ts';
import { PanelApiContext, PanelSessionContext, panelSession, SessionTabContext, useInFront } from '../lib/panel-session.ts';
import { DockContext, SESSIONS_DOCK, tabSession, useSessionTabs, type Dock } from '../lib/session-tabs.ts';
import { SessionListContext } from '../lib/session-lists.ts';
import { layoutKeys, wireSessionTabs } from '../lib/session-tabs-wire.ts';
import { PinnedBar } from './PinnedBar.tsx';
import { SessionListBar, SessionTabBar } from './SessionTabBar.tsx';
import { EditorPanel } from './EditorPanel.tsx';
import { Inspector } from './Inspector.tsx';
import { SessionsList } from './SessionsList.tsx';
import { SessionView } from './session/SessionView.tsx';
import { TerminalPanel } from './terminal/TerminalsScreen.tsx';

const short = (title: string) => (title.length > 40 ? `${title.slice(0, 39)}…` : title);

/**
 * PL-14: a session panel: a tab with a session of its own. The current one shows the selected session, so the list and
 * the panel that shows it read as one; the tab names the session.
 */
function SessionPanel({ api }: IDockviewPanelProps<PanelParams>) {
  const id = api.id;
  const workspaceId = useStore((s) => s.workspaceId);
  // Before the tabs are known (the layout is loading), the panel shows the selection.
  const front = useInFront();
  const current = useSessionTabs((t) => t.current === id || !t.ids.includes(id)) && front;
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

/** One editor at a time, on the page in front. It comes a moment after the page, so the one before has kept its text. */
function EditorInFront() {
  const front = useInFront();
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(front), [front]);
  return front && ready ? <EditorPanel /> : null;
}

const components: Record<string, React.FunctionComponent<IDockviewPanelProps>> = {
  sessions: guarded('The sessions list', SessionsPanel),
  session: guarded('The session panel', SessionPanel),
  inspector: guarded('The inspector', InspectorPanel),
  terminal: guarded('The terminal panel', TerminalPanelBound),
  editor: guarded('The editor', EditorInFront),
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

/** Shown when no panel is open, so the user is never left with an empty screen. A page of the user's starts so (PL-19). */
function EmptyDock({ containerApi }: IWatermarkPanelProps) {
  const own = useContext(DockContext).id !== SESSIONS_DOCK;
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
      <LayoutDashboard className="size-8 text-accent-soft" aria-hidden="true" />
      {own ? <p className="m-0 font-semibold">This page is empty</p> : null}
      <p className="m-0 text-ink-muted">{own ? 'Add a panel to begin. The Panels menu above adds more, also several of a kind.' : 'All panels are closed.'}</p>
      <div className="flex flex-wrap justify-center gap-2">
        {PANELS.map((p) => (
          <Button key={p.id} size="dense" variant="secondary" onClick={() => showPanel(containerApi, p.id)} icon={<Plus className="size-4" aria-hidden="true" />}>
            {own ? 'Add' : 'Show'} {own && p.id === 'sessions' ? 'sessions list' : p.title.toLowerCase()}
          </Button>
        ))}
        {own ? null : (
          <Button size="dense" variant="primary" onClick={() => defaultLayout(containerApi)} icon={<RotateCcw className="size-4" aria-hidden="true" />}>
            Reset layout
          </Button>
        )}
      </div>
    </div>
  );
}

/** A saved setting. A connection replaced at start-up cancels what was asked on it, so the question is asked again. */
async function readSaved(key: string): Promise<unknown> {
  for (let tries = 1; ; tries++) {
    try {
      return (await host.call('settings.get', { key })).value;
    } catch (err) {
      if (tries === 5) throw err;
      await new Promise((r) => setTimeout(r, 200 * tries));
    }
  }
}

/** A page of panels: Sessions, or one of the user's (PL-19). Its layout is saved in the host and survives a restart. */
export function PanelDock({ dock, onRestore }: { dock: Dock; /** Before a saved layout is put back: the size it had. */ onRestore?: (api: DockviewApi, size: { width: number; height: number }) => void }) {
  const apiRef = useRef<DockviewApi | null>(null);
  const editor = useStore((s) => s.editor);
  const [editorBefore] = useState(editor);
  const keys = layoutKeys(dock.id);

  // Dockview keeps its instance across React's StrictMode remount and calls onReady only once, so the effect
  // attaches again after the simulated unmount instead of relying on onReady.
  useEffect(() => {
    if (apiRef.current) workspaceLayout.attach(dock, apiRef.current);
    return () => workspaceLayout.attach(dock, null);
  }, [dock]);

  const onReady = (event: DockviewReadyEvent) => {
    apiRef.current = event.api;
    workspaceLayout.attach(dock, event.api);
    // Until the saved layout was read, nothing is written over it: a default shown after a failed read is not saved.
    let read = false;
    void readSaved(keys.layout)
      .then((value) => {
        read = true;
        try {
          if (value) {
            const saved = value as Parameters<DockviewApi['fromJSON']>[0];
            onRestore?.(event.api, { width: saved.grid.width, height: saved.grid.height });
            event.api.fromJSON(saved);
          }
          else defaultLayout(event.api);
        } catch {
          defaultLayout(event.api);
        }
      })
      .catch(() => defaultLayout(event.api))
      // A file opened before the saved layout loaded still gets its editor.
      .finally(async () => {
        const [tabs, lists] = await Promise.all([keys.tabs, keys.lists].map((key) => readSaved(key).catch(() => null)));
        if (dock.removed) return;
        wireSessionTabs(dock, event.api, tabs, lists);
        if (dock.id === SESSIONS_DOCK && useStore.getState().editor) showPanel(event.api, 'editor');
      });
    let timer: ReturnType<typeof setTimeout> | null = null;
    const persist = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      if (dock.removed || !read) return;
      void host.call('settings.set', { key: keys.layout, value: event.api.toJSON() });
    };
    event.api.onDidLayoutChange(() => {
      workspaceLayout.changed();
      if (timer) clearTimeout(timer);
      timer = setTimeout(persist, 150);
    });
    // A change made just before quitting is still saved.
    window.addEventListener('beforeunload', () => timer && persist());
  };

  // Opening a file shows the editor panel on the page in front, next to whatever panels are still open.
  useEffect(() => {
    const api = apiRef.current;
    if (!api || !editor || (useStore.getState().page ?? SESSIONS_DOCK) !== dock.id) return;
    // A page of the user's opened later does not get the file that was open before it.
    if (dock.id !== SESSIONS_DOCK && editor === editorBefore) return;
    showPanel(api, 'editor');
  }, [editor, editorBefore, dock]);

  return (
    <DockContext.Provider value={dock}>
      <DockviewReact className="h-full" components={components} onReady={onReady} theme={theme} watermarkComponent={EmptyDock} />
    </DockContext.Provider>
  );
}
