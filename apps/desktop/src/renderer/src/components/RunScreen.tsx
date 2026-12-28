import { givenTitle, isTerminal, maybeTitle } from '@ade/session-core';
import { ClearHistoryButton, DeleteEntryButton } from './ClearHistoryButton.tsx';
import { ExternalLink, Play, RotateCcw, Save, SendHorizontal, SlidersHorizontal, Square, Trash2, X } from 'lucide-react';
import { Badge, Button, cx, EmptyState, SectionLabel, Tabs, Waiting } from '@ade/ui';
import { redactArgs, type EnvSet, type Run, type RunConfig } from '@ade/contracts';
import { useCallback, useEffect, useState } from 'react';
import { host, main, pty } from '../lib/bridge.ts';
import { attachmentText, joinPath, liveWorktree } from '../lib/format.ts';
import { sendChecked } from '../lib/guards.ts';
import { startRun } from '../lib/runs.ts';
import { attempt, currentWorkspace, selectedSession, useStore } from '../lib/store.ts';
import { useTerminals } from '../lib/terminals.ts';
import { Field, inputClass } from './Modal.tsx';
import { CompareRunsDialog, EnvSetsDialog, ScratchpadPanel, TestResultsPanel } from './RunExtras.tsx';
import { TerminalView } from './terminal/TerminalView.tsx';
import { Tooltip } from './Tooltip.tsx';
import { OpenRepositoryButton } from './OpenRepositoryButton.tsx';
import { PageEmblem } from './ambient/PageEmblem.tsx';

const runAsText = (r: Run) => `$ ${r.command.join(' ')}\n${r.output.trimEnd().slice(-20_000)}\n[exit ${r.exitCode ?? 'unknown'}]`;

/** CR-02: shown from the moment Run is pressed until the program prints something or ends. */
function StartingRun({ label, overlay = false }: { label: string; overlay?: boolean }) {
  return (
    <div className={cx('flex min-h-0 flex-1 items-center justify-center', overlay && 'absolute inset-0 bg-bg/80')} data-testid="run-starting">
      <Waiting className="text-[13px]">Starting {label}…</Waiting>
    </div>
  );
}

/** Screen 8: run bar, output, scratchpad and history (CR-01 to CR-11). */
export function RunScreen() {
  const workspace = useStore(currentWorkspace);
  const session = useStore(selectedSession);
  const sessions = useStore((s) => s.sessions);
  const attach = useStore((s) => s.attach);
  const toast = useStore((s) => s.toast);
  const active = useStore((s) => s.activeRun);
  // A run started in another repository stays here so it can be stopped, and says where it belongs.
  const elsewhere = useStore((s) => (s.activeRun && s.activeRun.workspaceId !== s.workspaceId ? (s.workspaces.find((w) => w.id === s.activeRun!.workspaceId)?.name ?? null) : null));
  const starting = useStore((s) => s.startingRun);
  // CR-02: the run's terminal says whether it still runs; Stop kills its process tree.
  const runTerminal = useTerminals((s) => (active ? s.terminals[active.terminalId] : undefined));
  const [stopping, setStopping] = useState<string | null>(null);
  const runLive = !!runTerminal && !runTerminal.exited && !active?.ended;
  const stopRun = async () => {
    if (!active) return;
    setStopping(active.runId);
    if (!(await attempt(() => pty.call('pty.kill', { id: active.terminalId })))) setStopping(null);
  };
  const runState = !active
    ? null
    : runLive
      ? stopping === active.runId
        ? 'Stopping…'
        : 'Running'
      : active.ended
        ? stopping === active.runId
          ? 'Stopped'
          : `Ended · exit ${active.ended.exitCode ?? 'unknown'}`
        : null;
  const runsVersion = useStore((s) => s.runsVersion);
  const [configs, setConfigs] = useState<RunConfig[]>([]);
  const [hiddenConfigs, setHiddenConfigs] = useState(0);
  const [configId, setConfigId] = useState('');
  const [target, setTarget] = useState<string>('checkout');
  const [history, setHistory] = useState<Run[]>([]);
  const [draft, setDraft] = useState({ name: '', command: '' });
  const [view, setView] = useState<'output' | 'scratchpad'>('output');
  const [envSets, setEnvSets] = useState<EnvSet[]>([]);
  const [envSetId, setEnvSetId] = useState('');
  const [editingEnv, setEditingEnv] = useState(false);
  const [selectedRun, setSelectedRun] = useState<string | null>(null);
  const [comparing, setComparing] = useState<string[]>([]);

  const refresh = useCallback(async () => {
    if (!workspace) return;
    const [c, h, e, hidden] = await Promise.all([
      host.call('runs.configs', { workspaceId: workspace.id }),
      host.call('runs.history', { workspaceId: workspace.id }),
      host.call('envSets.list', { workspaceId: workspace.id }),
      host.call('runs.hiddenConfigs', { workspaceId: workspace.id }),
    ]);
    setConfigs(c);
    setHiddenConfigs(hidden.count);
    setHistory(h);
    setEnvSets(e);
    setConfigId((id) => (id && c.some((x) => x.id === id) ? id : (c[0]?.id ?? '')));
    setEnvSetId((id) => (id && e.some((x) => x.id === id) ? id : ''));
    setSelectedRun((id) => (id && h.some((r) => r.id === id) ? id : null));
    setComparing((ids) => ids.filter((id) => h.some((r) => r.id === id)));
  }, [workspace]);

  /** CR-16: deletes a configuration you added, or hides a detected one until it is restored. */
  const deleteConfig = async (c: RunConfig) => {
    if (!workspace) return;
    const res = await attempt(() => host.call('runs.deleteConfig', { workspaceId: workspace.id, id: c.id }));
    if (res) {
      toast(res.removed === 'hidden' ? `Hid ${c.name}. Restore it under Configurations.` : `Deleted ${c.name}.`);
      void refresh();
    }
  };
  const restoreConfigs = async () => {
    if (!workspace) return;
    const res = await attempt(() => host.call('runs.restoreConfigs', { workspaceId: workspace.id }));
    if (res) void refresh();
  };

  /** CR-15: deletes one run, or the whole history of this workspace without ids. */
  const deleteRuns = async (runIds?: string[]) => {
    if (!workspace) return;
    const res = await attempt(() => host.call('runs.delete', runIds ? { workspaceId: workspace.id, runIds } : { workspaceId: workspace.id }));
    if (res) {
      if (!runIds) toast(res.deleted === 1 ? 'Deleted 1 run.' : `Deleted ${res.deleted} runs.`);
      void refresh();
    }
  };

  useEffect(() => {
    void refresh();
  }, [refresh, runsVersion, editingEnv]);

  // Another session was selected: runs go to its worktree. Not on each change of its state, which undid the user's choice.
  const liveId = liveWorktree(session) ? session!.id : null;
  useEffect(() => {
    if (liveId) setTarget(liveId);
  }, [liveId]);

  // A new run (from the run bar, the editor or the scratchpad) shows its output.
  useEffect(() => {
    if (!active?.runId) return;
    setView('output');
    setSelectedRun(null);
  }, [active?.runId]);
  // CR-02: a run that was just asked for shows the output view at once, with a waiting animation until it prints.
  useEffect(() => {
    if (starting) setView('output');
  }, [starting]);

  if (!workspace) return <EmptyState icon={<Play className="size-5" />} title="No repository open" body="Open a repository to detect its run, test and build commands." action={<OpenRepositoryButton />} />;

  const worktrees = Object.values(sessions).filter((s) => s.worktreePath && s.state !== 'landed' && s.state !== 'discarded');
  // A session that has landed since is no longer in the list, which then shows the checkout: so that is where it runs.
  const where = worktrees.some((s) => s.id === target) ? target : 'checkout';
  const config = configs.find((c) => c.id === configId);
  const run = async () => {
    if (!config) return;
    const sessionId = where === 'checkout' ? null : where;
    const base = sessionId ? sessions[sessionId]?.worktreePath : workspace.rootPath;
    if (!base) return;
    const cwd = config.cwd === '.' ? base : joinPath(base, config.cwd);
    setView('output');
    await startRun({ command: config.command, cwd, sessionId, configId: config.id, label: config.name, envSetId: envSetId || null });
  };
  const shown = history.find((r) => r.id === selectedRun) ?? (active ? history.find((r) => r.startedAt >= active.startedAt && r.command.join(' ') === redactArgs(active.command).join(' ')) : undefined);
  // CR-03: an earlier run chosen in the history shows what it printed.
  const past = history.find((r) => r.id === selectedRun) ?? null;
  const compareRuns = comparing.length === 2 ? (comparing.map((id) => history.find((r) => r.id === id)!).sort((a, b) => a.startedAt.localeCompare(b.startedAt)) as [Run, Run]) : null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-end gap-3 border-b border-line bg-surface px-4 py-3">
        <Field label="Configuration" htmlFor="run-config">
          <select id="run-config" value={configId} onChange={(e) => setConfigId(e.target.value)} className={`${inputClass} min-w-64`}>
            {configs.length === 0 ? <option value="">No configurations detected</option> : null}
            {configs.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.source === 'user' ? ' (yours)' : ''}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Worktree" htmlFor="run-target">
          <select id="run-target" value={where} onChange={(e) => setTarget(e.target.value)} className={`${inputClass} min-w-56`}>
            <option value="checkout">Your checkout</option>
            {worktrees.map((s) => (
              <option key={s.id} value={s.id}>
                {givenTitle(s)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Environment" htmlFor="run-env">
          <select id="run-env" value={envSetId} onChange={(e) => setEnvSetId(e.target.value)} className={`${inputClass} min-w-40`}>
            <option value="">None</option>
            {envSets.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </Field>
        <Button icon={<SlidersHorizontal className="size-4" aria-hidden="true" />} variant="ghost" onClick={() => setEditingEnv(true)}>
          Environment sets
        </Button>
        <Button icon={<Play className="size-4" aria-hidden="true" />} variant="primary" disabled={!config} onClick={() => void run()} aria-label="Run the configuration">
          Run
        </Button>
        {config ? (
          <Tooltip label={config.command.join(' ')}><code className="flex min-h-11 max-w-80 min-w-0 items-center text-[12px] text-ink-muted">
            <span className="truncate">{config.command.join(' ')}</span>
          </code></Tooltip>
        ) : null}
        {active && runState ? (
          <span className="flex min-h-11 items-center gap-2">
            <span role="status" aria-label={`Run ${active.label}: ${runState}`} className="text-[12px] text-ink-muted">
              {runState}{elsewhere ? ` · in ${elsewhere}` : ''}
            </span>
            {runLive ? (
              <Button icon={<Square className="size-4" aria-hidden="true" />} disabled={stopping === active.runId} onClick={() => void stopRun()} aria-label={`Stop the run ${active.label}`}>
                Stop
              </Button>
            ) : null}
          </span>
        ) : null}
        {active?.previewUrl ? (
          <Button icon={<ExternalLink className="size-4" aria-hidden="true" />} onClick={() => void attempt(() => main('main.openPreview', { url: active.previewUrl! }))}>
            Open preview
          </Button>
        ) : null}
        <PageEmblem tab="run" className="mb-0.5" />
      </div>
      <div className="flex min-h-0 flex-1">
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="border-b border-line bg-surface px-1">
            <Tabs
              label="Run view"
              value={view}
              onChange={setView}
              items={[
                { value: 'output', label: active ? `Output · ${active.label}` : 'Output' },
                { value: 'scratchpad', label: 'Scratchpad' },
              ]}
            />
          </div>
          {view === 'scratchpad' ? (
            <ScratchpadPanel />
          ) : starting && (!active || active.label !== starting.label || !active.terminalId) ? (
            <StartingRun label={starting.label} />
          ) : past ? (
            <section aria-label="Output of an earlier run" className="flex min-h-0 flex-1 flex-col">
              <div className="flex items-center gap-3 border-b border-line bg-surface px-4 py-2 text-[12px] text-ink-muted">
                <span className="min-w-0 flex-1 truncate">
                  {past.command.join(' ')} · {new Date(past.startedAt).toLocaleString('en-GB')} · exit {past.exitCode ?? 'unknown'}
                </span>
                <Button size="dense" variant="ghost" icon={<X className="size-4" aria-hidden="true" />} onClick={() => setSelectedRun(null)}>
                  Close
                </Button>
              </div>
              <pre tabIndex={0} className="m-0 min-h-0 flex-1 overflow-auto bg-surface-sunken p-4 font-mono text-[12.5px] whitespace-pre-wrap text-ink-soft">{past.output || 'This run printed nothing.'}</pre>
            </section>
          ) : active ? (
            <div className="relative flex min-h-0 flex-1 flex-col">
              <TerminalView key={active.terminalId} id={active.terminalId} />
              {starting ? <StartingRun label={starting.label} overlay /> : null}
            </div>
          ) : (
            <EmptyState icon={<Play className="size-5" />} title="Nothing running" body="Pick a configuration and a worktree, then run it; or run a file from the editor, or a snippet in the scratchpad. Every run is kept in the history." />
          )}
        </main>
        <aside aria-label="Runs and configurations" className="flex w-(--rail) flex-col gap-3 overflow-auto border-l border-line bg-surface p-4">
          {shown ? <TestResultsPanel run={shown} /> : null}
          <section aria-label="Run history" className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <SectionLabel>History</SectionLabel>
            {comparing.length ? (
              <span className="ml-auto text-[12px] text-ink-muted">{comparing.length === 1 ? 'Choose one more run to compare' : ''}</span>
            ) : null}
            {history.length ? (
              <ClearHistoryButton className={cx(!comparing.length && 'ml-auto')} confirmLabel="Delete all runs" onConfirm={() => deleteRuns()} />
            ) : null}
          </div>
          {history.length === 0 ? <p className="m-0 text-ink-muted">No runs yet.</p> : null}
          {history.map((r) => (
            <div key={r.id} className={`flex flex-col gap-1.5 rounded-[var(--radius)] border p-2.5 ${shown?.id === r.id ? 'border-accent' : 'border-line'}`}>
              <div className="flex items-center gap-2">
                <button type="button" className="min-w-0 flex-1 truncate text-left font-mono text-[12px] hover:underline" onClick={() => {
                  setSelectedRun(r.id);
                  setView('output');
                }}>
                  {r.command.join(' ')}
                </button>
                <Badge tone={r.exitCode === 0 ? 'ok' : 'danger'}>{r.exitCode === 0 ? 'Passed' : `Failed · exit ${r.exitCode}`}</Badge>
                <Tooltip label="Delete this run">
                  <Button size="icon" variant="ghost" aria-label={`Delete run ${r.command.join(' ')}`} onClick={() => void deleteRuns([r.id])}>
                    <Trash2 className="size-4" aria-hidden="true" />
                  </Button>
                </Tooltip>
              </div>
              <span className="text-[12px] text-ink-muted">
                {new Date(r.startedAt).toLocaleString('en-GB')} · {r.sessionId ? (maybeTitle(sessions[r.sessionId]) ?? 'session') : 'your checkout'}
              </span>
              <div className="flex flex-wrap gap-2">
                <label className="flex min-h-9 items-center gap-1.5 text-[12px]">
                  <input
                    type="checkbox"
                    checked={comparing.includes(r.id)}
                    onChange={(e) => setComparing((c) => (e.target.checked ? [...c, r.id].slice(-2) : c.filter((x) => x !== r.id)))}
                    className="size-4 accent-[var(--accent)]"
                  />
                  Compare
                </label>
                {r.sessionId && sessions[r.sessionId] && !isTerminal(sessions[r.sessionId]!.state) ? (
                  <Button icon={<SendHorizontal className="size-4" aria-hidden="true" />}
                    size="dense"
                    onClick={() =>
                      sendChecked(runAsText(r), () => {
                        attach(r.sessionId!, attachmentText(`Run: ${r.command.join(' ')}`, runAsText(r)));
                        toast('Attached to the next prompt.');
                      })
                    }
                  >
                    Send run to agent
                  </Button>
                ) : null}
              </div>
            </div>
          ))}
          </section>
          <SectionLabel className="mt-2">Configurations</SectionLabel>
          {configs.length === 0 ? <p className="m-0 text-[13px] text-ink-muted">No configurations yet.</p> : null}
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0" aria-label="Configurations">
            {configs.map((c) => (
              <li key={c.id} className="flex items-start gap-2 rounded-[var(--radius)] border border-line bg-surface-raised px-3 py-2">
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex items-center gap-2 text-[13px] font-semibold">
                    <span className="truncate">{c.name}</span>
                    <Badge>{c.source === 'user' ? 'Yours' : 'Detected'}</Badge>
                  </span>
                  <Tooltip label={c.command.join(' ')}><code className="truncate font-mono text-[12px] text-ink-muted">
                    {c.command.join(' ')}
                  </code></Tooltip>
                </div>
                <DeleteEntryButton label={c.source === 'user' ? `Delete configuration ${c.name}` : `Hide detected configuration ${c.name}`} onDelete={() => void deleteConfig(c)} />
              </li>
            ))}
          </ul>
          {hiddenConfigs > 0 ? (
            <Button size="dense" variant="ghost" icon={<RotateCcw className="size-4" aria-hidden="true" />} onClick={() => void restoreConfigs()}>
              {hiddenConfigs === 1 ? 'Restore 1 hidden detected configuration' : `Restore ${hiddenConfigs} hidden detected configurations`}
            </Button>
          ) : null}
          <SectionLabel className="mt-2">Add a configuration</SectionLabel>
          <Field label="Name" htmlFor="rc-name">
            <input id="rc-name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} className={inputClass} />
          </Field>
          <Field label="Command" htmlFor="rc-cmd" hint="Words are split on spaces; no shell is involved.">
            <input id="rc-cmd" value={draft.command} onChange={(e) => setDraft({ ...draft, command: e.target.value })} className={`${inputClass} font-mono`} />
          </Field>
          <Button icon={<Save className="size-4" aria-hidden="true" />}
            disabled={!draft.name.trim() || !draft.command.trim()}
            onClick={() =>
              void attempt(() => host.call('runs.saveConfig', { workspaceId: workspace.id, name: draft.name.trim(), command: draft.command.trim().split(/\s+/), cwd: '.' })).then((ok) => {
                if (ok) {
                  setDraft({ name: '', command: '' });
                  void refresh();
                }
              })
            }
          >
            Save configuration
          </Button>
        </aside>
      </div>
      <CompareRunsDialog runs={compareRuns} onClose={() => setComparing([])} />
      <EnvSetsDialog open={editingEnv} onClose={() => setEditingEnv(false)} workspaceId={workspace.id} />
    </div>
  );
}
