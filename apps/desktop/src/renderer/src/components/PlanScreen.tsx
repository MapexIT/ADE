import { AlertTriangle, FilePlus2, ListChecks, Plus, Save, Sparkles, Trash2 } from 'lucide-react';
import { PLAN_CONFLICT_MESSAGE, PlanFile, type PlanListItem, type PlanTask, type PlanView } from '@ade/contracts';
import { planWaves, validatePlan } from '@ade/session-core';
import { Button, cx, EmptyState, PageHeader, SectionLabel, Waiting } from '@ade/ui';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { host } from '../lib/bridge.ts';
import { addTask, byWave, draftIssues, emptyPlan, moveCard, planFileName, planHeadline, removeTask, runFirst, updateTask } from '../lib/plan.ts';
import { shortcut } from '../lib/shortcuts.ts';
import { attempt, currentWorkspace, useStore } from '../lib/store.ts';
import { setUnsaved } from '../lib/unsaved.ts';
import { inputClass } from './Modal.tsx';
import { Tooltip } from './Tooltip.tsx';
import { PlanDraftDialog } from './plan/PlanDraftDialog.tsx';
import { PlanStartDialog, type StartRequest } from './plan/PlanStartDialog.tsx';
import { PlanTaskCard } from './plan/PlanTaskCard.tsx';
import { PlanTaskPanel } from './plan/PlanTaskPanel.tsx';
import { OpenRepositoryButton } from './OpenRepositoryButton.tsx';
import { PageFrame } from './PageFrame.tsx';
import { PageEmblem } from './ambient/PageEmblem.tsx';

type Layout = 'waves' | 'list';
const FORECAST_DELAY_MS = 250;

/**
 * PL-08 Plan: the plan list on the left, the tasks in waves (or a list) in the middle and the selected task on the
 * right. The plan being edited is a local draft: waves and problems are worked out as you type, states, evidence and
 * the collision forecast come from the host, and nothing is written until Save. ADE never starts a task by itself.
 */
export function PlanScreen() {
  const workspace = useStore(currentWorkspace);
  const workspaceId = workspace?.id ?? null;
  const ask = useStore((s) => s.ask);
  const toast = useStore((s) => s.toast);
  const sessions = useStore((s) => s.sessions);
  const [list, setList] = useState<PlanListItem[] | null>(null);
  const [path, setPath] = useState<string | null>(null);
  const [draft, setDraft] = useState<PlanFile | null>(null);
  const [dirty, setDirty] = useState(false);
  const [view, setView] = useState<PlanView | null>(null);
  /** The hash of the file as last read or written: Save and Mark done are refused when the file on disk differs. */
  const [hash, setHash] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [layout, setLayout] = useState<Layout>('waves');
  const [saving, setSaving] = useState(false);
  const [start, setStart] = useState<StartRequest | null>(null);
  const [drafting, setDrafting] = useState(false);
  const forecastSeq = useRef(0);

  const loadList = useCallback(async () => {
    if (!workspaceId) return;
    const items = await host.call('plans.list', { workspaceId }).catch(() => null);
    if (items) setList(items);
  }, [workspaceId]);

  // An answer is used only while it still fits: not after another plan was opened, and never over newer typing.
  const loads = useRef(0);
  const edits = useRef(0);
  const close = useCallback(() => {
    loads.current++;
    edits.current++;
    setPath(null);
    setDraft(null);
    setView(null);
    setHash(null);
    setDirty(false);
  }, []);

  /** `again` reads the open plan again after a change on disk; when its file is gone, the plan closes. */
  const open = useCallback(
    async (p: string, again = false) => {
      if (!workspaceId) return;
      const load = ++loads.current;
      const typed = edits.current;
      const fits = () => load === loads.current && typed === edits.current;
      const get = () => host.call('plans.get', { workspaceId, path: p });
      const v = again ? await get().catch(() => null) : await attempt(get);
      if (!fits()) return;
      if (!v) {
        const items = again ? await host.call('plans.list', { workspaceId }).catch(() => null) : null;
        if (items && fits() && !items.some((i) => i.path === p)) close();
        return;
      }
      setPath(p);
      setDraft(v.plan);
      setView(v);
      setHash(v.hash);
      setDirty(false);
      setSelected((cur) => (cur && v.plan.tasks.some((t) => t.id === cur) ? cur : (v.plan.tasks[0]?.id ?? null)));
    },
    [workspaceId, close],
  );

  // A new workspace starts afresh with its first plan.
  useEffect(() => {
    setList(null);
    close();
    setSelected(null);
    if (!workspaceId) return;
    let live = true;
    void host
      .call('plans.list', { workspaceId })
      .then((items) => {
        if (!live) return;
        setList(items);
        const first = items.find((i) => !i.error);
        if (first) void open(first.path);
      })
      .catch(() => live && setList([]));
    return () => {
      live = false;
    };
  }, [workspaceId, open, close]);

  const issues = useMemo(() => (draft ? draftIssues(draft) : []), [draft]);
  const problems = useMemo(() => (draft && !issues.length ? validatePlan(draft) : []), [draft, issues]);

  // The host's view of the draft as edited: states, evidence and the collision forecast.
  const forecast = useCallback(async () => {
    if (!workspaceId || !draft || draftIssues(draft).length) return;
    const seq = ++forecastSeq.current;
    const v = await host.call('plans.forecast', { workspaceId, path, plan: PlanFile.parse(draft) }).catch(() => null);
    if (v && seq === forecastSeq.current) setView(v);
  }, [workspaceId, path, draft]);
  useEffect(() => {
    if (!dirty) return;
    const t = setTimeout(() => void forecast(), FORECAST_DELAY_MS);
    return () => clearTimeout(t);
  }, [dirty, forecast]);

  // Sessions move, files are saved elsewhere: reload (keeping unsaved edits).
  useEffect(() => {
    if (!workspaceId) return;
    return host.on('plans.changed', (e) => {
      if (e.workspaceId !== workspaceId) return;
      void loadList();
      if (e.path && e.path === path) {
        if (dirty) void forecast();
        else void open(e.path, true);
      }
    });
  }, [workspaceId, path, dirty, forecast, open, loadList]);

  const edit = (next: PlanFile) => {
    edits.current++;
    setDraft(next);
    setDirty(true);
  };

  const leave = (then: () => void) => {
    if (!dirty) return then();
    ask({ title: 'Discard unsaved changes?', body: `The changes to "${draft?.title ?? 'this plan'}" have not been saved and will be lost.`, confirmLabel: 'Discard changes', danger: true, onConfirm: then });
  };

  /**
   * The file changed on disk since it was loaded (another editor, a checkout, an agent): Save and Mark done are refused
   * and the page says so. Reload reads the file again (after a second confirmation when it drops edits); Overwrite keeps
   * this version; Cancel leaves both as they are.
   */
  const conflict = (action: 'save' | 'markDone', retry: () => void) => {
    if (!path) return;
    const file = `.ade/plans/${path}`;
    const reload = () => void open(path);
    ask({
      title: PLAN_CONFLICT_MESSAGE,
      body:
        action === 'save'
          ? `${file} was changed outside the Plan page after you opened it. Reload reads it again and drops your edits; Overwrite replaces it with your version.`
          : `${file} was changed outside the Plan page after you opened it. Reload reads it again; Overwrite marks the task done in the file as it is now.`,
      confirmLabel: 'Reload',
      danger: true,
      cancelLabel: 'Cancel',
      onConfirm: () =>
        dirty
          ? ask({
              title: 'Reload and lose your edits?',
              body: `Your unsaved changes to "${draft?.title ?? 'this plan'}" are lost and the plan is read again from ${file}.`,
              confirmLabel: 'Reload',
              danger: true,
              cancelLabel: 'Cancel',
              onConfirm: reload,
            })
          : reload(),
      alternative: { label: 'Overwrite', onSelect: retry },
    });
  };

  /** Saves the draft; resolves true when written. `overwrite` skips the check that the file is as it was loaded. */
  const save = useCallback(
    async (overwrite = false): Promise<boolean> => {
      if (!workspaceId || !draft || saving) return false;
      const parsed = PlanFile.safeParse(draft);
      if (!parsed.success || validatePlan(parsed.data).length) return false;
      const target = path ?? planFileName(parsed.data.title, (list ?? []).map((i) => i.path));
      setSaving(true);
      const typed = edits.current;
      loads.current++;
      let v: PlanView;
      try {
        v = await host.call('plans.save', { workspaceId, path: target, plan: parsed.data, create: !path, expectedHash: path && !overwrite ? hash : null });
      } catch (err) {
        setSaving(false);
        if ((err as { code?: string }).code === 'conflict') conflictRef.current('save', () => void saveRef.current(true));
        else toast((err as Error).message, 'danger');
        return false;
      }
      setSaving(false);
      setPath(target);
      setHash(v.hash);
      // What was typed while it was being saved stays, unsaved.
      if (typed === edits.current) {
        setDraft(v.plan);
        setView(v);
        setDirty(false);
      }
      toast(`Saved .ade/plans/${target}.`, 'info');
      void loadList();
      return true;
    },
    [workspaceId, draft, saving, path, list, hash, toast, loadList],
  );
  const saveRef = useRef(save);
  const conflictRef = useRef(conflict);
  useEffect(() => {
    saveRef.current = save;
    conflictRef.current = conflict;
  });

  const markDone = (taskId: string, overwrite = false) => {
    if (!workspaceId || !path) return;
    void host.call('plans.markDone', { workspaceId, path, taskId, expectedHash: overwrite ? null : hash }).then(
      (v) => {
        setDraft(v.plan);
        setView(v);
        setHash(v.hash);
        setDirty(false);
      },
      (err: Error & { code?: string }) => (err.code === 'conflict' ? conflict('markDone', () => markDone(taskId, true)) : toast(err.message, 'danger')),
    );
  };

  // PL-05, PL-08: closing ADE, leaving this page or switching workspace asks before the unsaved plan is lost.
  const saveable = !!draft && !issues.length && !problems.length && PlanFile.safeParse(draft).success;
  const title = draft?.title ?? '';
  useEffect(() => {
    if (!dirty) return setUnsaved('plan', null);
    setUnsaved('plan', { kind: 'plan', name: title, save: saveable ? () => saveRef.current() : null, discard: () => setDirty(false) });
  }, [dirty, title, saveable]);
  useEffect(() => () => setUnsaved('plan', null), []);

  // Ctrl S saves the plan (the Save button does the same).
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 's') return;
      if (document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      void save();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [save]);

  const views = useMemo(() => new Map((view?.tasks ?? []).map((t) => [t.task.id, t])), [view]);
  const waves = useMemo(() => (draft ? planWaves(draft.tasks) : new Map<string, number>()), [draft]);
  const cards = useMemo(() => (draft ? draft.tasks.map((task) => ({ task, wave: waves.get(task.id) ?? 0 })) : []), [draft, waves]);
  const groups = useMemo(() => byWave(cards), [cards]);
  const columns = useMemo(() => (layout === 'waves' ? groups.map((g) => g.items.map((i) => i.task.id)) : [cards.map((c) => c.task.id)]), [groups, cards, layout]);
  const selectedTask = draft?.tasks.find((t) => t.id === selected) ?? null;
  const selectedIndex = draft?.tasks.findIndex((t) => t.id === selected) ?? -1;
  const startBlocked = !path ? 'Save the plan before starting tasks.' : dirty ? 'Save your changes before starting tasks.' : issues.length || problems.length ? "Fix the plan's problems first." : null;

  const linked = useMemo(() => new Set((view?.tasks ?? []).flatMap((t) => t.attempts.map((a) => a.sessionId))), [view]);
  const linkable = useMemo(
    () => Object.values(sessions).filter((s) => s.workspaceId === workspaceId && !linked.has(s.id) && s.state !== 'discarded').sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [sessions, workspaceId, linked],
  );

  const focusCard = (id: string) => {
    setSelected(id);
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`[data-plan-card="${CSS.escape(id)}"]`)?.focus());
  };
  const onCardKey = (id: string) => (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const next = moveCard(columns, id, e.key, layout);
    if (!next) return;
    e.preventDefault();
    focusCard(next);
  };
  const startTasks = (taskIds: string[], wave: number | null) => {
    if (!path || startBlocked) {
      if (startBlocked) toast(startBlocked, 'info');
      return;
    }
    setStart({ path, taskIds, wave });
  };

  if (!workspace) {
    return (
      <PageFrame tab="plan" emblem="foot" icon={<ListChecks className="size-5" />}>
        <EmptyState icon={<ListChecks className="size-5" />} title="Open a repository to plan work" body="A plan splits a goal into tasks and starts each one as its own session." action={<OpenRepositoryButton />} />
      </PageFrame>
    );
  }

  const counts = view?.counts;
  return (
    <main aria-label="Plan" className="flex h-full min-h-0 flex-col bg-bg">
      <PageHeader
        title="Plan"
        icon={<ListChecks className="size-5" />}
        description="Split work into tasks, forecast collisions and start each task as a session"
        actions={
          <>
            {/* With no plan open, the empty state below offers New plan; one button for one action. */}
            {draft ? (
              <Button
                size="dense"
                icon={<FilePlus2 className="size-4" aria-hidden="true" />}
                onClick={() =>
                  leave(() => {
                    const fresh = emptyPlan();
                    edits.current++;
                    setPath(null);
                    setDraft(fresh);
                    setView(null);
                    setHash(null);
                    setDirty(true);
                    setSelected(null);
                  })
                }
              >
                New plan
              </Button>
            ) : null}
            <Button size="dense" icon={<Sparkles className="size-4" aria-hidden="true" />} onClick={() => leave(() => setDrafting(true))}>
              Draft with an agent
            </Button>
          </>
        }
      />
      <div className="flex min-h-0 flex-1">
        <aside aria-label="Plans" className="flex w-(--rail) shrink-0 flex-col gap-3 overflow-auto border-r border-line bg-surface p-4">
          <SectionLabel>Plans</SectionLabel>
          {list === null ? <Waiting>Reading .ade/plans…</Waiting> : null}
          {list?.length === 0 ? <p className="m-0 text-[12px] text-ink-muted">No plans in .ade/plans yet.</p> : null}
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {list?.map((item) => (
              <li key={item.path}>
                <button
                  type="button"
                  aria-current={item.path === path ? 'true' : undefined}
                  onClick={() => item.path !== path && leave(() => void open(item.path))}
                  disabled={!!item.error}
                  className={cx(
                    'flex min-h-11 w-full flex-col items-start justify-center rounded-[var(--radius)] px-2 py-1 text-left',
                    item.path === path ? 'bg-accent-tint font-semibold text-ink' : 'text-ink-muted hover:bg-surface-raised hover:text-ink',
                    item.error && 'opacity-70',
                  )}
                >
                  <span className="w-full truncate">{item.title}</span>
                  <span className="text-[12px] font-normal text-ink-muted">{item.error ? `Cannot read: ${item.error}` : `${item.landed} of ${item.tasks} landed`}</span>
                </button>
              </li>
            ))}
          </ul>
          <PageEmblem tab="plan" large className="mt-auto self-center" />
        </aside>

        <section aria-label="Tasks" className="flex min-w-0 flex-1 flex-col">
          {!draft ? (
            <EmptyState
              icon={<ListChecks className="size-5" />}
              title="Plan work before any agent runs"
              body="Split a goal into tasks, say which paths each may change and which checks show it is done. ADE forecasts which tasks would collide and starts each task as its own session when you say so."
              action={
                <Button variant="primary" icon={<FilePlus2 className="size-4" aria-hidden="true" />} onClick={() => {
                  setPath(null);
                  edit(emptyPlan());
                }}>
                  New plan
                </Button>
              }
            />
          ) : (
            <>
              <header className="flex flex-col gap-2 border-b border-line bg-surface px-4 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <label htmlFor="plan-title" className="sr-only">
                    Plan title
                  </label>
                  <input id="plan-title" value={draft.title} onChange={(e) => edit({ ...draft, title: e.target.value })} className={cx(inputClass, 'min-h-9 min-w-48 flex-1 text-[16px] font-semibold')} />
                  <div role="group" aria-label="Layout" className="flex rounded-[var(--radius)] border border-line p-0.5">
                    {(['waves', 'list'] as const).map((l) => (
                      <button
                        key={l}
                        type="button"
                        aria-pressed={layout === l}
                        onClick={() => setLayout(l)}
                        className={cx('min-h-9 rounded-[var(--radius-small)] px-3 text-[12px]', layout === l ? 'bg-accent-tint font-semibold text-ink' : 'text-ink-muted hover:text-ink')}
                      >
                        {l === 'waves' ? 'Waves' : 'List'}
                      </button>
                    ))}
                  </div>
                  <Button
                    size="dense"
                    icon={<Plus className="size-4" aria-hidden="true" />}
                    onClick={() => {
                      const res = addTask(draft);
                      edit(res.plan);
                      setSelected(res.id);
                    }}
                  >
                    Add task
                  </Button>
                  <Tooltip label="Save" description={`Writes .ade/plans/${path ?? planFileName(draft.title, (list ?? []).map((i) => i.path))}`} shortcut={shortcut('plan.save').label}>
                    <Button
                      size="dense"
                      variant="primary"
                      busy={saving}
                      disabled={!dirty || !!issues.length || !!problems.length}
                      onClick={() => void save()}
                      aria-keyshortcuts={shortcut('plan.save').aria}
                      icon={<Save className="size-4" aria-hidden="true" />}
                    >
                      Save
                    </Button>
                  </Tooltip>
                  {path ? (
                    <Button
                      size="dense"
                      variant="ghost"
                      aria-label="Delete plan"
                      icon={<Trash2 className="size-4" aria-hidden="true" />}
                      onClick={() =>
                        ask({
                          title: `Delete ${draft.title}?`,
                          body: `.ade/plans/${path} is deleted from your checkout. The sessions started for its tasks stay, without their links to the plan.`,
                          confirmLabel: 'Delete plan',
                          danger: true,
                          onConfirm: async () => {
                            if (!workspaceId) return;
                            const ok = await attempt(() => host.call('plans.delete', { workspaceId, path }));
                            if (!ok) return;
                            close();
                            void loadList();
                          },
                        })
                      }
                    >
                      Delete
                    </Button>
                  ) : null}
                </div>
                <label htmlFor="plan-goal" className="sr-only">
                  Goal
                </label>
                <textarea id="plan-goal" value={draft.goal} placeholder="The goal of the whole plan" rows={2} onChange={(e) => edit({ ...draft, goal: e.target.value })} className={cx(inputClass, 'min-h-0 py-2')} />
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]">
                  <span className="font-semibold text-ink">{counts ? planHeadline(counts) : planHeadline({ total: draft.tasks.length, landed: 0, working: 0, needsYou: 0, toReview: 0, queued: 0, ready: 0, blocked: 0 })}</span>
                  {dirty ? <span className="text-attention">Unsaved changes</span> : path ? <span className="text-ink-muted">Saved in .ade/plans/{path}</span> : null}
                  {view?.forecast ? (
                    <span className="text-ink-muted">
                      Collision forecast from {view.forecast.files.toLocaleString('en-GB')} tracked files{view.forecast.truncated ? ' (the first 100,000)' : ''}
                    </span>
                  ) : null}
                </div>
                {issues.length || problems.length ? (
                  <div role="alert" className="flex flex-col gap-1 rounded-[var(--radius)] border border-danger-line bg-danger-tint px-3 py-2">
                    <p className="m-0 flex items-center gap-2 font-semibold text-danger">
                      <AlertTriangle className="size-4" aria-hidden="true" />
                      Fix these before saving
                    </p>
                    <ul className="m-0 flex flex-col gap-0.5 pl-6 text-[13px] text-ink">
                      {[...issues, ...problems.map((p) => p.message)].slice(0, 12).map((m) => (
                        <li key={m}>{m}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </header>

              <div className="min-h-0 flex-1 overflow-auto p-4">
                {!draft.tasks.length ? (
                  <EmptyState
                    title="No tasks yet"
                    body="Add a task for each piece of the work. Tasks without prerequisites form wave 1; a task sits one wave after its latest prerequisite."
                    action={
                      <Button
                        variant="primary"
                        icon={<Plus className="size-4" aria-hidden="true" />}
                        onClick={() => {
                          const res = addTask(draft);
                          edit(res.plan);
                          setSelected(res.id);
                        }}
                      >
                        Add task
                      </Button>
                    }
                  />
                ) : layout === 'waves' ? (
                  <div className="flex min-h-full gap-3">
                    {groups.map((g) => {
                      const readyIds = g.items.filter((i) => views.get(i.task.id)?.state === 'ready').map((i) => i.task.id);
                      return (
                        <section key={g.wave} aria-label={g.wave ? `Wave ${g.wave}` : 'No wave'} className="flex w-72 shrink-0 flex-col gap-2">
                          <div className="flex min-h-9 items-center gap-2">
                            <h3 className="m-0 flex-1 text-[13px] font-semibold">
                              {g.wave ? `Wave ${g.wave}` : 'No wave'} <span className="font-normal text-ink-muted">· {g.items.length} {g.items.length === 1 ? 'task' : 'tasks'}</span>
                            </h3>
                            {g.wave ? (
                              <Button size="dense" className="px-2 text-[12px]" disabled={!readyIds.length || !!startBlocked} onClick={() => startTasks(readyIds, g.wave)}>
                                Start wave {g.wave}
                              </Button>
                            ) : null}
                          </div>
                          {!g.wave ? <p className="m-0 text-[12px] text-ink-muted">These tasks wait on a cycle or a task that is not in the plan.</p> : null}
                          <div role="list" className="flex flex-col gap-2">
                            {g.items.map((i) => (
                              <div role="listitem" key={i.task.id}>
                                {renderCard(i.task)}
                              </div>
                            ))}
                          </div>
                        </section>
                      );
                    })}
                  </div>
                ) : (
                  <div role="list" aria-label="Tasks in file order" className="flex max-w-3xl flex-col gap-2">
                    {cards.map((c) => (
                      <div role="listitem" key={c.task.id} className="flex items-start gap-3">
                        <span className="mt-3 w-16 shrink-0 text-[12px] text-ink-muted">{c.wave ? `Wave ${c.wave}` : 'No wave'}</span>
                        <div className="min-w-0 flex-1">
                          {renderCard(c.task)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </section>

        {draft && selectedTask ? (
          <PlanTaskPanel
            key={selectedIndex}
            plan={draft}
            task={selectedTask}
            view={views.get(selectedTask.id) ?? null}
            checks={view?.checks ?? []}
            startBlocked={startBlocked}
            linkable={linkable}
            onChange={(patch) => {
              edit(updateTask(draft, selectedTask.id, patch));
              if (patch.id !== undefined && patch.id !== selectedTask.id) setSelected(patch.id);
            }}
            onRemove={() => {
              edit(removeTask(draft, selectedTask.id));
              setSelected(null);
            }}
            onStart={() => startTasks([selectedTask.id], null)}
            onMarkDone={() => markDone(selectedTask.id)}
            onLink={(sessionId) => {
              if (!workspaceId || !path) return;
              void attempt(() => host.call('plans.link', { workspaceId, path, taskId: selectedTask.id, sessionId }));
            }}
            onUnlink={(sessionId) => void attempt(() => host.call('plans.unlink', { sessionId }))}
          />
        ) : null}

        {workspaceId ? <PlanStartDialog workspaceId={workspaceId} request={start} onClose={() => setStart(null)} /> : null}
        {workspaceId ? (
          <PlanDraftDialog
            workspaceId={workspaceId}
            open={drafting}
            onClose={() => setDrafting(false)}
            onDraft={(plan) => {
              setPath(null);
              setDraft(plan);
              setView(null);
              setHash(null);
              setDirty(true);
              setSelected(plan.tasks[0]?.id ?? null);
            }}
          />
        ) : null}
      </div>
    </main>
  );

  /** A plain render function, not a component: cards keep their DOM (and focus) across renders. */
  function renderCard(task: PlanTask) {
    const first = columns.flat()[0];
    return (
      <PlanTaskCard
        task={task}
        view={views.get(task.id) ?? null}
        selected={task.id === selected}
        tabbable={selected ? task.id === selected : task.id === first}
        onSelect={() => setSelected(task.id)}
        onStart={() => {
          setSelected(task.id);
          startTasks([task.id], null);
        }}
        onKey={onCardKey(task.id)}
        onRunFirst={(other) => draft && edit(runFirst(draft, task.id, other))}
      />
    );
  }
}
