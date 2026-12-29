import { Eye, FileCode, FileSearch, Play, Save } from 'lucide-react';
import Editor from '@monaco-editor/react';
import { Badge, Button, EmptyState, ToggleButton, Waiting } from '@ade/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import type * as Monaco from 'monaco-editor';
import { interpreterFor } from '../lib/runner.ts';
import { startRun } from '../lib/runs.ts';
import { registerLspProviders, showDiagnostics, trackModel } from '../lib/lsp-monaco.ts';
import { host, main } from '../lib/bridge.ts';
import { basename, languageOf } from '../lib/format.ts';
import { EDITOR_OPTIONS } from '../lib/monaco.ts';
import { attempt, currentWorkspace, selectedSession, useStore } from '../lib/store.ts';
import { shortcut } from '../lib/shortcuts.ts';
import { editorKeyAction, editorText, isShown, readFailure, splitBom } from '../lib/editor-keys.ts';
import { setUnsaved } from '../lib/unsaved.ts';
import { FilePicker } from './FilePicker.tsx';
import { SessionBlameButton } from './landings/SessionBlame.tsx';
import { relativeTo } from '../lib/file-tree.ts';
import { Tooltip } from './Tooltip.tsx';
import { liveWorktree } from '../lib/format.ts';

/** Unsaved text of a file whose panel was closed; opening the panel again brings it back. */
interface KeptText {
  path: string;
  rev: number | undefined;
  content: string;
  saved: string;
  mtime: number | null;
  bom: string;
}
let keptText: KeptText | null = null;

/**
 * ED-01: Monaco with go to file and save; saving detects external changes. One pane per file: text, time stamp and
 * answers of the file before can never be saved over the one that is open now.
 */
export function EditorPanel() {
  const path = useStore((s) => s.editor?.path ?? null);
  return <EditorPane key={path ?? ''} />;
}

function EditorPane() {
  const editor = useStore((s) => s.editor);
  const openEditor = useStore((s) => s.openEditor);
  const workspace = useStore(currentWorkspace);
  const session = useStore(selectedSession);
  const ask = useStore((s) => s.ask);
  const toast = useStore((s) => s.toast);
  const [restored] = useState(() => (keptText && keptText.path === editor?.path ? keptText : null));
  // Another file is open: the text kept for the one before was discarded when it was chosen.
  useEffect(() => {
    const open = useStore.getState().editor?.path;
    if (open && keptText && keptText.path !== open) keptText = null;
  }, []);
  const [content, setContent] = useState<string | null>(restored?.content ?? null);
  const [saved, setSaved] = useState(restored?.saved ?? '');
  const [mtime, setMtime] = useState<number | null>(restored?.mtime ?? null);
  /** The file's byte order mark, put back when it is saved. */
  const [bom, setBom] = useState(restored?.bom ?? '');
  /** The revision that is shown: a line is only looked up in the text it was meant for. */
  const [shown, setShown] = useState<number | undefined | null>(restored ? restored.rev : null);
  const [goTo, setGoTo] = useState(false);
  const [missing, setMissing] = useState(false);
  const [notText, setNotText] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const monacoRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [platform, setPlatform] = useState('linux');
  const [lsp, setLsp] = useState<{ server: string | null; reason: string | null } | null>(null);
  const [mounted, setMounted] = useState(0);
  useEffect(() => {
    void main('main.info', {}).then((i) => setPlatform(i.platform)).catch(() => undefined);
  }, []);
  const follow = useStore((s) => s.follow);
  const set = useStore((s) => s.set);
  const followButton = (
    <Tooltip label="Open the file the agent is working on"><ToggleButton icon={<Eye className="size-4" aria-hidden="true" />} pressed={follow} onClick={() => set({ follow: !follow })}>
      Follow agent
    </ToggleButton></Tooltip>
  );

  const loads = useRef(0);
  const load = useCallback(async (dropTyped = false) => {
    if (!editor) return;
    const mine = ++loads.current;
    // Follow mode can open a file the agent has not written yet; that is not an error.
    let failure: string | null = null;
    const file = await host.call('files.read', { path: editor.path }).catch((err: unknown) => {
      failure = readFailure(err);
      return null;
    });
    if (mine !== loads.current) return;
    // Typed while it was being read again: that text stays, and saving it asks about the file.
    if (now.current.dirty && !dropTyped) return setShown(editor.rev);
    setMissing(!file && failure === null);
    setReadError(failure);
    setNotText(!!file?.notText);
    if (file) {
      const read = splitBom(file.content);
      setContent(read.text);
      setSaved(read.text);
      setBom(read.bom);
      setMtime(file.mtimeMs);
    } else setContent(null);
    setShown(editor.rev);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor?.path, editor?.rev]);

  useEffect(() => {
    if (restored && restored.rev === editor?.rev) return;
    // Read again, the text before stays until the new one is there, and the cursor with it.
    void load();
    // `load` changes with the path and the revision.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  // ED-03: the file goes to its language server; diagnostics come back a moment after each change.
  const loaded = content !== null;
  useEffect(() => {
    const ed = monacoRef.current;
    const model = ed?.getModel();
    if (!editor || !loaded || !model) return;
    registerLspProviders();
    trackModel(model, editor.path, editor.sessionId);
    const path = editor.path;
    let alive = true;
    const pull = () => void host.call('lsp.diagnostics', { path }).then((d) => alive && !model.isDisposed() && showDiagnostics(model, d)).catch(() => undefined);
    void host
      .call('lsp.open', { path, text: model.getValue() })
      .then((r) => {
        if (!alive) return;
        setLsp(r);
        if (r.server) setTimeout(pull, 800);
      })
      .catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sub = model.onDidChangeContent(() => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        void host.call('lsp.change', { path, text: model.getValue() }).then(() => setTimeout(pull, 600)).catch(() => undefined);
      }, 400);
    });
    return () => {
      alive = false;
      clearTimeout(timer);
      sub.dispose();
      void host.call('lsp.close', { path }).catch(() => undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor?.path, loaded, mounted]);

  // SM-18: a problem row opens the file at its line. Revealed once per request (`lineSeq`), not on every reload.
  const revealed = useRef<number | null>(null);
  useEffect(() => {
    const ed = monacoRef.current;
    // A disposed editor (the file is being swapped) has no model; the next mount runs this again.
    if (!editor?.line || !editor.lineSeq || !loaded || shown !== editor.rev || !ed?.getModel() || revealed.current === editor.lineSeq) return;
    revealed.current = editor.lineSeq;
    ed.setPosition({ lineNumber: editor.line, column: 1 });
    ed.revealLineInCenter(editor.line);
  }, [editor?.line, editor?.lineSeq, editor?.rev, shown, loaded, mounted]);

  const dirtyNow = content !== null && content !== saved;
  useEffect(() => {
    set({ editorDirty: dirtyNow });
  }, [dirtyNow, set]);

  const save = useCallback(
    async (force = false): Promise<boolean> => {
      if (!editor || content === null || notText) return false;
      // Read the text from the editor itself: a save right after typing must not miss the last keystrokes.
      const text = monacoRef.current ? editorText(monacoRef.current) : content;
      const res = await attempt(() =>
        host.call('files.write', { path: editor.path, content: bom + text, expectedMtimeMs: force ? null : mtime, ...(editor.sessionId ? { sessionId: editor.sessionId } : {}) }),
      );
      if (!res) return false;
      if (!res.ok) {
        ask({
          title: 'The file changed on disk',
          body: `${basename(editor.path)} was changed or deleted outside the editor after you opened it. Save anyway writes your text over it; Load the file drops your text and shows what is on disk.`,
          confirmLabel: 'Save anyway',
          cancelLabel: 'Go back',
          alternative: { label: 'Load the file', onSelect: () => void load(true) },
          danger: true,
          onConfirm: () => void save(true),
        });
        return false;
      }
      setContent((now) => (now === content ? text : now));
      setSaved(text);
      setMtime(res.mtimeMs);
      // Saved from a dialog while the panel was closed: nothing is waiting to come back any more.
      if (keptText?.path === editor.path) {
        keptText = null;
        setUnsaved('editor', null);
        set({ editorDirty: false });
      }
      toast(`Saved ${basename(editor.path)}.`);
      return true;
    },
    [editor, content, bom, mtime, notText, ask, toast, set, load],
  );

  // PL-05: closing or quitting ADE asks before this text is lost; Save all saves it like the Save button.
  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  }, [save]);
  const editorPath = editor?.path ?? null;
  useEffect(() => {
    if (!dirtyNow || !editorPath) return setUnsaved('editor', null);
    setUnsaved('editor', { kind: 'file', name: basename(editorPath), save: notText ? null : () => saveRef.current(), discard: () => void (keptText = null) });
  }, [dirtyNow, editorPath, notText]);
  // Closing the panel keeps unsaved text (and the question before ADE closes); opening another file lets it go.
  const now = useRef({ path: editorPath, rev: editor?.rev, content, saved, mtime, bom, dirty: dirtyNow });
  useEffect(() => {
    now.current = { path: editorPath, rev: editor?.rev, content, saved, mtime, bom, dirty: dirtyNow };
  });
  useEffect(
    () => () => {
      monacoRef.current = null;
      const n = now.current;
      keptText = n.dirty && n.content !== null && n.path !== null && useStore.getState().editor?.path === n.path ? { path: n.path, rev: n.rev, content: n.content, saved: n.saved, mtime: n.mtime, bom: n.bom } : null;
      if (!keptText) setUnsaved('editor', null);
    },
    [],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = editorKeyAction(e, { visible: isShown(rootRef.current), dialogOpen: !!document.querySelector('[role="dialog"]') });
      if (!action) return;
      e.preventDefault();
      if (action === 'goto') setGoTo(true);
      // Save writes only real changes, like the Save button.
      else if (monacoRef.current && editorText(monacoRef.current) !== saved) void save();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [save, saved]);

  const root = liveWorktree(session) ?? workspace?.rootPath ?? null;
  const picker = goTo && root ? (
    <FilePicker
      root={root}
      title="Go to file"
      onClose={() => setGoTo(false)}
      onPick={(rel) => {
        setGoTo(false);
        openEditor(`${root.replace(/[\\/]+$/, '')}/${rel}`, session?.worktreePath ? session.id : null);
      }}
    />
  ) : null;

  if (!editor) {
    return (
      <div ref={rootRef} className="flex h-full min-h-0 flex-col">
        <EmptyState icon={<FileCode className="size-5" />}
          title="Editor"
          body="Open a file from the Files tab in the inspector, go to a file by name, or follow the agent."
          action={
            <div className="flex gap-2">
              {root ? (
                <Button icon={<FileSearch className="size-4" aria-hidden="true" />} aria-keyshortcuts={shortcut('editor.goto').aria} onClick={() => setGoTo(true)}>
                  Go to file ({shortcut('editor.goto').label})
                </Button>
              ) : null}
              {followButton}
            </div>
          }
        />
        {picker}
      </div>
    );
  }
  const dirty = content !== null && content !== saved;
  const runner = interpreterFor(editor.path, platform);
  // RV-28: the file's path in the checkout, for Session blame.
  const checkoutRel = workspace && !editor.sessionId ? relativeTo(workspace.rootPath, editor.path, platform === 'win32') : null;
  const folder = editor.path.replace(/[\\/][^\\/]*$/, '');
  /** CR-05: the saved file, or the selection written to a temporary file, with the right interpreter. */
  const runFile = async () => {
    if (!runner) return;
    // Not saved (a conflict, a full disk): running would run the old text.
    if (dirty && !(await save())) return;
    await startRun({ command: [...runner, editor.path], cwd: folder, sessionId: editor.sessionId, label: basename(editor.path) });
  };
  const runSelection = async () => {
    const ed = monacoRef.current;
    const range = ed?.getSelection();
    const text = range && !range.isEmpty() ? (ed?.getModel()?.getValueInRange(range) ?? '') : '';
    if (!runner || !text.trim()) return toast('Select some code first.', 'danger');
    const ext = /\.([A-Za-z0-9]+)$/.exec(editor.path)?.[1]?.toLowerCase() ?? 'txt';
    const file = await attempt(() => host.call('scratch.write', { extension: ext, content: text }));
    if (file) await startRun({ command: [...runner, file.path], cwd: folder, sessionId: editor.sessionId, label: `Selection of ${basename(editor.path)}` });
  };
  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface px-3 py-1.5">
        <Tooltip label={editor.path}><span className="min-w-0 flex-1 truncate font-mono text-[12px]">
          {editor.path}
        </span></Tooltip>
        {editor.sessionId ? <Badge tone="accent">Session worktree</Badge> : <Badge>Your checkout</Badge>}
        {notText ? <Badge>Read-only</Badge> : null}
        {dirty ? <Badge tone="attention">Unsaved</Badge> : null}
        {lsp ? (
          <Tooltip label={lsp.reason ?? `Diagnostics, hover and go to definition from ${lsp.server}`}><Badge tone={lsp.server ? 'accent' : 'neutral'}>
            {lsp.server ?? 'No language server'}
          </Badge></Tooltip>
        ) : null}
        {followButton}
        <SessionBlameButton workspaceId={workspace?.id ?? null} path={checkoutRel} why={editor.sessionId ? 'Session blame reads your checkout; this file is in a session worktree' : !checkoutRel ? 'This file is not in the repository open in ADE' : dirty ? 'Save the file first' : null} />
        {runner ? (
          <>
            <Tooltip label={`Runs with ${runner.join(' ')}`}><Button icon={<Play className="size-4" aria-hidden="true" />} size="dense" onClick={() => void runFile()}>
              Run file
            </Button></Tooltip>
            <Button icon={<Play className="size-4" aria-hidden="true" />} size="dense" onClick={() => void runSelection()}>
              Run selection
            </Button>
          </>
        ) : null}
        <Tooltip label="Go to file" description="Open a file of the worktree by name" shortcut={shortcut('editor.goto').label}>
          <Button icon={<FileSearch className="size-4" aria-hidden="true" />} size="dense" aria-keyshortcuts={shortcut('editor.goto').aria} onClick={() => setGoTo(true)}>
            Go to file
          </Button>
        </Tooltip>
        <Tooltip label="Save" shortcut={shortcut('editor.save').label}>
          <Button icon={<Save className="size-4" aria-hidden="true" />} size="dense" variant="primary" disabled={!dirty || notText} aria-keyshortcuts={shortcut('editor.save').aria} onClick={() => void save()}>
            Save
          </Button>
        </Tooltip>
      </div>
      <div className="min-h-0 flex-1">
        {missing ? <p className="m-3 text-ink-muted">This file does not exist yet.</p> : null}
        {readError ? <p role="alert" className="m-3 text-ink-muted">{readError}</p> : null}
        {notText ? <p className="m-3 text-ink-muted">This file is not UTF-8 text, so ADE opens it read-only.</p> : null}
        {content === null ? null : (
          <Editor theme="ade-dark" loading={<Waiting>Loading the editor…</Waiting>} path={editor.path} value={content} language={languageOf(editor.path)} onChange={(v) => setContent(monacoRef.current ? editorText(monacoRef.current) : (v ?? ''))} onMount={(e) => {
              monacoRef.current = e;
              setMounted((n) => n + 1);
            }} options={notText ? { ...EDITOR_OPTIONS, readOnly: true } : EDITOR_OPTIONS} />
        )}
      </div>
      {picker}
    </div>
  );
}
