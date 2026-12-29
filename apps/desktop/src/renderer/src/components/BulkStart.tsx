import { useAgentsHere } from '../lib/agents-here.ts';
import { ChevronDown, ChevronRight, ListChecks, Play, RotateCcw, Trash2, X } from 'lucide-react';
import { Badge, Button, cx, Tabs, Waiting } from '@ade/ui';
import type { AgentId, BulkItemInput, BulkRun, PermissionProfile, WorkItem, WorkflowSummary } from '@ade/contracts';
import {
  BULK_LIMIT,
  BULK_PLACEHOLDERS,
  DEFAULT_BULK_TEMPLATE,
  isLive,
  isTerminal,
  parseTaskList,
  renderTemplate,
  taskBranch,
  uniqueBranches,
  unknownPlaceholders,
  workItemBranch,
  workItemValues,
  acceptanceOf,
  type BulkSource,
} from '@ade/session-core';
import { useEffect, useMemo, useState } from 'react';
import { host } from '../lib/bridge.ts';
import { bulkCounts, bulkHeadline, capLine, itemProgress, type ItemProgress } from '../lib/bulk-progress.ts';
import { useBulk, useBulkRuns } from '../lib/bulk.ts';
import { preferredAgentId } from '../lib/default-agent.ts';
import { PROFILE_LABELS } from '../lib/format.ts';
import { runProgress } from '../lib/run-progress.ts';
import { attempt, useStore } from '../lib/store.ts';
import { useWorkflowRuns } from '../lib/teams.ts';
import { Field, inputClass, Modal } from './Modal.tsx';
import { SessionLabel } from './SessionMark.tsx';
import { AgentOverrideFields, useAgentOverrides } from './workflows/AgentOverrides.tsx';
import { Tooltip } from './Tooltip.tsx';

/** Profiles a bulk start offers. Autonomous needs a sandbox per session, so it is started one at a time. */
const PROFILES: PermissionProfile[] = ['ask', 'auto-edit', 'read-only'];

/** CO-15: the sticky bar under a list of work items once one is ticked. */
export function SelectionBar({ count, onStart, onClear }: { count: number; onStart: () => void; onClear: () => void }) {
  if (!count) return null;
  return (
    <div
      role="region"
      aria-label="Selected work items"
      className="sticky bottom-0 z-20 flex flex-wrap items-center gap-3 border-t border-accent/50 bg-surface px-4 py-2 shadow-[0_-6px_18px_-10px_var(--accent-glow)]"
    >
      <span className="font-semibold" role="status" aria-live="polite">
        {count} selected
      </span>
      <Button size="dense" variant="primary" icon={<ListChecks className="size-4" aria-hidden="true" />} onClick={onStart}>
        Start sessions…
      </Button>
      <Button size="dense" variant="ghost" icon={<X className="size-4" aria-hidden="true" />} onClick={onClear}>
        Clear
      </Button>
    </div>
  );
}

/** CO-15: a work item's tick box. Shift-click selects the range from the last item clicked. */
export function ItemTick({ item, checked, onClick }: { item: { ref: string; title: string }; checked: boolean; onClick: (shift: boolean) => void }) {
  return (
    <input
      type="checkbox"
      checked={checked}
      onChange={() => undefined}
      onClick={(e) => onClick(e.shiftKey)}
      aria-label={`Select ${item.ref} ${item.title}`}
      className="size-4 shrink-0 accent-[var(--accent)]"
    />
  );
}

/** Work items of the user's own list, for a bulk start opened from a workflow (nothing was ticked beforehand). */
function WorkItemPicker({ picked, onChange }: { picked: WorkItem[]; onChange: (items: WorkItem[]) => void }) {
  const [source, setSource] = useState<WorkItem['source']>('shortcut');
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<WorkItem[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setItems(null);
    setProblem(null);
    const t = setTimeout(() => {
      host.call('workItems.list', { source, query, role: 'owner' }).then(
        (list) => live && setItems(list),
        (err: Error) => live && (setItems([]), setProblem(err.message)),
      );
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [source, query]);
  const has = (ref: string) => picked.some((p) => p.ref === ref);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Source" htmlFor="bulk-pick-source">
          <select id="bulk-pick-source" value={source} onChange={(e) => setSource(e.target.value as WorkItem['source'])} className={inputClass}>
            <option value="shortcut">Shortcut, I own</option>
            <option value="github">GitHub, assigned to me</option>
          </select>
        </Field>
        <Field label="Search" htmlFor="bulk-pick-search">
          <input id="bulk-pick-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Title or id" className={inputClass} />
        </Field>
      </div>
      <ul aria-label="Work items to start" className="m-0 flex max-h-48 list-none flex-col gap-1 overflow-auto p-0">
        {items === null ? <Waiting>Loading…</Waiting> : null}
        {problem ? <li className="text-ink-muted">{problem}</li> : null}
        {items?.length === 0 && !problem ? <li className="text-ink-muted">Nothing open.</li> : null}
        {items?.map((i) => (
          <li key={i.ref}>
            <label className="flex min-h-9 items-center gap-2">
              <input
                type="checkbox"
                checked={has(i.ref)}
                onChange={(e) => onChange(e.target.checked ? [...picked, i] : picked.filter((p) => p.ref !== i.ref))}
                className="size-4 accent-[var(--accent)]"
              />
              <span className="font-mono text-[12px] text-ink-muted">{i.ref}</span>
              <span className="truncate">{i.title}</span>
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
}

interface Planned {
  key: string;
  title: string;
  prompt: string;
  branch: string;
  workItem?: { ref: string; url: string | null; acceptance: string };
  task?: string;
  /** Already has a session in progress. */
  busy: boolean;
}

/** CO-15: one dialog for every bulk start: work items or a task list, with an agent or a workflow. */
export function BulkStartDialog() {
  const req = useStore((s) => s.bulkStart);
  const sessions = useStore((s) => s.sessions);
  const workspaceId = useStore((s) => s.workspaceId);
  const set = useStore((s) => s.set);
  const toast = useStore((s) => s.toast);
  const open = req !== null;
  const { agents } = useAgentsHere(open);

  const [source, setSource] = useState<BulkSource>('work-items');
  const [workItems, setWorkItems] = useState<WorkItem[]>([]);
  const [tasksText, setTasksText] = useState('');
  const [runWith, setRunWith] = useState<'agent' | 'workflow'>('agent');
  const [agentId, setAgentId] = useState<AgentId | ''>('');
  const [profile, setProfile] = useState<PermissionProfile>('ask');
  const [baseRef, setBaseRef] = useState('HEAD');
  const [workflows, setWorkflows] = useState<WorkflowSummary[]>([]);
  const [workflowId, setWorkflowId] = useState('');
  const [template, setTemplate] = useState(DEFAULT_BULK_TEMPLATE['work-items']);
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [cap, setCap] = useState(3);
  /** PL-02: the cap is shared by every workspace, so the sessions already running are counted by the host. */
  const [liveCount, setLiveCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const workflow = workflows.find((w) => w.id === workflowId) ?? null;
  const stand = useAgentOverrides(workflow?.agents ?? [], open && runWith === 'workflow');

  useEffect(() => {
    if (!req) return;
    const src: BulkSource = req.workItems ? 'work-items' : req.tasks ? 'tasks' : 'work-items';
    setSource(src);
    setWorkItems(req.workItems ?? []);
    setTasksText((req.tasks ?? []).join('\n'));
    setRunWith(req.workflowId ? 'workflow' : 'agent');
    setWorkflowId(req.workflowId ?? '');
    setTemplate(DEFAULT_BULK_TEMPLATE[src]);
    setRemoved(new Set());
    setExpanded(new Set());
    setProfile('ask');
    setBaseRef('HEAD');
  }, [req]);

  useEffect(() => {
    if (!open || !workspaceId) return;
    void attempt(() => host.call('workflows.list', { workspaceId })).then((l) => {
      const valid = (l ?? []).filter((w) => !w.problems.some((p) => p.level === 'error'));
      setWorkflows(valid);
      setWorkflowId((cur) => (valid.some((w) => w.id === cur) ? cur : (valid[0]?.id ?? '')));
    });
  }, [open, workspaceId]);

  useEffect(() => {
    if (!open || !agents.length) return; // not known yet: keep the choice
    const ready = agents.filter((a) => a.health === 'ready');
    setAgentId((cur) => (cur && ready.some((a) => a.id === cur) ? cur : preferredAgentId(ready)));
  }, [open, agents]);

  const changeSource = (next: BulkSource) => {
    setSource(next);
    setTemplate(DEFAULT_BULK_TEMPLATE[next]);
    setRemoved(new Set());
  };

  const openRefs = useMemo(() => {
    const m = new Set<string>();
    for (const s of Object.values(sessions)) if (s.workItemRef && !isTerminal(s.state)) m.add(s.workItemRef);
    return m;
  }, [sessions]);
  const takenBranches = useMemo(() => Object.values(sessions).filter((s) => !isTerminal(s.state) && s.branch).map((s) => s.branch!), [sessions]);
  const workspaceLive = Object.values(sessions).filter((s) => isLive(s.state)).length;
  useEffect(() => {
    if (!open) return;
    void attempt(() => host.call('sessions.slots', {})).then((r) => {
      if (!r) return;
      setCap(r.cap);
      setLiveCount(r.live);
    });
  }, [open, workspaceLive]);

  const candidates = useMemo(() => {
    if (source === 'work-items')
      return workItems.map((i) => ({
        key: i.ref,
        title: i.title.slice(0, 200) || i.ref,
        values: workItemValues(i),
        branch: workItemBranch(i.ref, i.title),
        workItem: { ref: i.ref, url: i.url, acceptance: acceptanceOf(i.description) },
        busy: openRefs.has(i.ref),
      }));
    return parseTaskList(tasksText).map((t, n) => ({ key: `task:${n + 1}`, title: t.slice(0, 200), values: { task: t }, branch: taskBranch(t), task: t, busy: false }));
  }, [source, workItems, tasksText, openRefs]);

  const planned: Planned[] = useMemo(() => {
    const kept = candidates.filter((c) => !removed.has(c.key));
    const branches = uniqueBranches(
      kept.map((c) => c.branch),
      takenBranches,
    );
    return kept.map((c, i) => {
      const { values, ...rest } = c;
      return { ...rest, branch: branches[i]!, prompt: renderTemplate(template, values) };
    });
  }, [candidates, removed, template, takenBranches]);

  const unknown = unknownPlaceholders(template, source);
  const empty = planned.filter((p) => !p.prompt);
  const n = planned.length;
  const disabledReason = !workspaceId
    ? 'Open a repository first.'
    : n === 0
      ? source === 'tasks'
        ? 'Write at least one task, one per line.'
        : 'Choose at least one work item.'
      : n > BULK_LIMIT
        ? `A bulk start takes at most ${BULK_LIMIT} items. Remove ${n - BULK_LIMIT} to go on.`
        : unknown.length
          ? `The template uses ${unknown.map((u) => `{${u}}`).join(', ')}, which ${unknown.length === 1 ? 'is' : 'are'} not filled for ${source === 'tasks' ? 'tasks' : 'work items'}.`
          : empty.length
            ? `${empty.length === 1 ? 'One item has' : `${empty.length} items have`} an empty prompt.`
            : runWith === 'agent' && !agentId
              ? 'No agent is ready.'
              : runWith === 'workflow' && !workflow
                ? 'Choose a workflow.'
                : runWith === 'workflow' && stand.blocked
                  ? 'No ready agent can stand in for an agent this workflow names.'
                  : null;

  const start = async () => {
    if (disabledReason || !workspaceId) return;
    setBusy(true);
    const items: BulkItemInput[] = planned.map((p) => ({
      key: p.key,
      title: p.title,
      prompt: p.prompt,
      ...(runWith === 'agent' ? { branch: p.branch } : {}),
      ...(p.workItem ? { workItem: p.workItem } : {}),
      ...(p.task ? { task: p.task.slice(0, 2000) } : {}),
    }));
    const target =
      runWith === 'agent'
        ? { kind: 'agent' as const, agentId: agentId as AgentId, permissionProfile: profile, ...(baseRef.trim() && baseRef.trim() !== 'HEAD' ? { baseRef: baseRef.trim() } : {}) }
        : { kind: 'workflow' as const, workflowId, agentOverrides: stand.overrides };
    const run = await attempt(() => host.call('bulk.start', { workspaceId, source, target, items }));
    setBusy(false);
    if (!run) return;
    useBulk.getState().upsert(run);
    set({ bulkStart: null, tab: 'sessions' });
    const failed = run.items.filter((i) => i.status === 'failed').length;
    toast(`Bulk start: ${run.items.length - failed} started${failed ? `, ${failed} failed to start` : ''}. Progress is at the top of the sessions list.`);
  };

  const toggle = (setter: typeof setRemoved, key: string) =>
    setter((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const steps = workflow ? workflow.nodes.filter((s) => s.type !== 'loop' && s.type !== 'branch') : [];
  const noun = runWith === 'agent' ? (n === 1 ? 'session' : 'sessions') : n === 1 ? 'run' : 'runs';

  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && !busy && set({ bulkStart: null })}
      title="Start many"
      description="Each item gets its own session (or workflow run), worktree and branch, exactly as if started on its own. Nothing starts until you press Start."
      wide
      footer={
        <>
          {disabledReason ? <span className="mr-auto self-center text-ink-muted">{disabledReason}</span> : null}
          <Button disabled={busy} onClick={() => set({ bulkStart: null })}>
            Cancel
          </Button>
          <Button busy={busy} variant="primary" icon={<Play className="size-4" aria-hidden="true" />} disabled={!!disabledReason || busy} onClick={() => void start()}>
            {busy ? 'Starting…' : `Start ${n} ${noun}`}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-2">
            <span className="text-[12px] font-semibold text-ink-muted">Run with</span>
            <Tabs
              label="Run with"
              value={runWith}
              onChange={setRunWith}
              items={[
                { value: 'agent', label: 'Agent' },
                { value: 'workflow', label: 'Workflow' },
              ]}
            />
          </div>
          {!req?.workItems && !req?.tasks ? (
            <div className="flex items-center gap-2">
              <span className="text-[12px] font-semibold text-ink-muted">Items from</span>
              <Tabs
                label="Items from"
                value={source}
                onChange={changeSource}
                items={[
                  { value: 'work-items', label: 'Work items' },
                  { value: 'tasks', label: 'Task list' },
                ]}
              />
            </div>
          ) : null}
        </div>

        <p className="m-0 rounded-[var(--radius)] border border-accent/40 bg-accent-tint/40 p-3" role="status">
          {n > BULK_LIMIT ? `A bulk start takes at most ${BULK_LIMIT} items; this one has ${n}.` : capLine(runWith, n, cap, liveCount)}
        </p>

        <div className="grid gap-4 md:grid-cols-[1fr_280px]">
          <div className="flex min-w-0 flex-col gap-4">
            {source === 'tasks' ? (
              <Field label="Tasks, one per line" htmlFor="bulk-tasks" hint={`${parseTaskList(tasksText).length} task(s). Blank lines are ignored.`}>
                <textarea id="bulk-tasks" rows={5} value={tasksText} onChange={(e) => (setTasksText(e.target.value), setRemoved(new Set()))} className={cx(inputClass, 'py-2 font-mono')} />
              </Field>
            ) : !req?.workItems ? (
              <WorkItemPicker picked={workItems} onChange={setWorkItems} />
            ) : null}
            <Field
              label="Prompt template"
              htmlFor="bulk-template"
              hint={`Placeholders: ${BULK_PLACEHOLDERS[source].map((p) => `{${p}}`).join(' ')}${runWith === 'workflow' ? '. The filled text is the run’s {{workItem.description}}; the title is {{workItem.title}}.' : ''}`}
            >
              <textarea id="bulk-template" rows={4} value={template} onChange={(e) => setTemplate(e.target.value)} className={cx(inputClass, 'py-2 font-mono')} />
            </Field>
            {unknown.length ? (
              <p role="alert" className="m-0 text-attention">
                Not a placeholder for {source === 'tasks' ? 'tasks' : 'work items'}: {unknown.map((u) => `{${u}}`).join(', ')}. Fix it or remove it before starting.
              </p>
            ) : null}
            <section aria-label="Preview" className="flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <h3 className="m-0 text-[13px] font-semibold">Preview · {n}</h3>
                {removed.size ? (
                  <Button size="dense" variant="ghost" onClick={() => setRemoved(new Set())}>
                    Put back {removed.size} removed
                  </Button>
                ) : null}
              </div>
              <ul className="m-0 flex max-h-72 list-none flex-col gap-1.5 overflow-auto p-0">
                {planned.map((p) => {
                  const isOpen = expanded.has(p.key);
                  return (
                    <li key={p.key} className="rounded-[var(--radius)] border border-line bg-surface-sunken p-2">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          aria-expanded={isOpen}
                          onClick={() => toggle(setExpanded, p.key)}
                          className="flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-[var(--radius-small)] text-left"
                        >
                          {isOpen ? <ChevronDown className="size-4 shrink-0" aria-hidden="true" /> : <ChevronRight className="size-4 shrink-0" aria-hidden="true" />}
                          <span className="flex min-w-0 flex-col">
                            <span className="truncate font-semibold">{p.title}</span>
                            <span className="truncate font-mono text-[12px] text-ink-muted">{runWith === 'agent' ? p.branch : `${workflow?.name ?? 'Workflow'} run`}</span>
                          </span>
                        </button>
                        {p.busy ? <Badge tone="attention">Has a session in progress</Badge> : null}
                        {!p.prompt ? <Badge tone="attention">Empty prompt</Badge> : null}
                        <Button size="dense" variant="ghost" aria-label={`Remove ${p.title} from this start`} icon={<Trash2 className="size-4" aria-hidden="true" />} onClick={() => toggle(setRemoved, p.key)}>
                          Remove
                        </Button>
                      </div>
                      {isOpen ? <pre className="m-0 mt-2 max-h-48 overflow-auto font-mono text-[12px] whitespace-pre-wrap">{p.prompt || 'Nothing: the template filled to an empty prompt.'}</pre> : null}
                    </li>
                  );
                })}
              </ul>
            </section>
          </div>

          <div className="flex flex-col gap-4">
            {runWith === 'agent' ? (
              <>
                <Field label="Agent" htmlFor="bulk-agent">
                  <select id="bulk-agent" value={agentId} onChange={(e) => setAgentId(e.target.value as AgentId)} className={inputClass}>
                    {agents.filter((a) => a.health === 'ready').length === 0 ? <option value="">No agent is ready</option> : null}
                    {agents
                      .filter((a) => a.health === 'ready')
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.label}
                        </option>
                      ))}
                  </select>
                </Field>
                <Field label="Permission profile" htmlFor="bulk-profile" hint="Autonomous needs a sandboxed session; start those one at a time.">
                  <select id="bulk-profile" value={profile} onChange={(e) => setProfile(e.target.value as PermissionProfile)} className={inputClass}>
                    {PROFILES.map((p) => (
                      <option key={p} value={p}>
                        {PROFILE_LABELS[p]}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Base branch or commit" htmlFor="bulk-base">
                  <input id="bulk-base" value={baseRef} onChange={(e) => setBaseRef(e.target.value)} className={cx(inputClass, 'font-mono')} />
                </Field>
              </>
            ) : (
              <>
                <Field label="Workflow" htmlFor="bulk-workflow">
                  <select id="bulk-workflow" value={workflowId} onChange={(e) => setWorkflowId(e.target.value)} className={inputClass}>
                    {workflows.length === 0 ? <option value="">No runnable workflows</option> : null}
                    {workflows.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </select>
                </Field>
                {workflow ? (
                  <div className="flex flex-col gap-1">
                    <span className="text-[12px] font-semibold text-ink-muted">Steps</span>
                    <ol aria-label="Workflow steps" className="m-0 flex list-decimal flex-col gap-0.5 pl-5 text-[13px]">
                      {steps.map((s) => (
                        <li key={s.id}>
                          {s.title} <span className="text-ink-muted">· {s.type === 'gate' ? 'waits for your approval' : s.type}</span>
                        </li>
                      ))}
                    </ol>
                    <span className="text-[12px] text-ink-muted">Gates in every run still wait for you; nothing is approved for you.</span>
                  </div>
                ) : null}
                <AgentOverrideFields state={stand} />
              </>
            )}
          </div>
        </div>

      </div>
    </Modal>
  );
}

interface ListActions {
  /** The run this Sessions list is narrowed to. */
  filter: string | null;
  onFilter: (runId: string | null) => void;
  onOpen: (sessionId: string) => void;
}

/** CO-15: one card per bulk start at the top of the sessions list, every state in words. */
export function BulkRunCards(list: ListActions) {
  const runs = useBulkRuns();
  if (!runs.length) return null;
  return (
    <section aria-label="Bulk starts" className="flex flex-col gap-2">
      {runs.map((r) => (
        <BulkRunCard key={r.id} run={r} {...list} />
      ))}
    </section>
  );
}

/** Each item's progress, from the live session states and workflow runs. */
export function useBulkProgress(run: BulkRun): ItemProgress[] {
  const sessions = useStore((s) => s.sessions);
  const runs = useWorkflowRuns();
  return useMemo(
    () =>
      run.items.map((i) =>
        itemProgress(i, run.kind, {
          sessionState: (id) => sessions[id]?.state ?? null,
          run: (id) => runs[id] ?? null,
          runLine: (wf) => runProgress(wf).line,
        }),
      ),
    [run, sessions, runs],
  );
}

function BulkRunCard({ run, filter, onFilter, onOpen }: { run: BulkRun } & ListActions) {
  const progress = useBulkProgress(run);
  const set = useStore((s) => s.set);
  const [open, setOpen] = useState(false);
  const [working, setWorking] = useState<string | null>(null);
  const counts = bulkCounts(progress);
  const cancellable = progress.filter((p) => p.canCancel).length;
  const filtered = filter === run.id;

  const retry = async (key: string) => {
    setWorking(key);
    const next = await attempt(() => host.call('bulk.retry', { runId: run.id, key }));
    setWorking(null);
    if (next) useBulk.getState().upsert(next);
  };
  const cancel = async () => {
    setWorking('cancel');
    const next = await attempt(() => host.call('bulk.cancelQueued', { runId: run.id }));
    setWorking(null);
    if (next) useBulk.getState().upsert(next);
  };
  const dismiss = () => void attempt(() => host.call('bulk.dismiss', { runId: run.id }));

  return (
    <article aria-label={`Bulk start with ${run.targetLabel}`} className="flex flex-col gap-2 rounded-[var(--radius)] border border-accent/50 bg-accent-tint/30 p-2.5">
      <p className="m-0 font-semibold" role="status" aria-live="polite">
        {bulkHeadline(run, counts)}
      </p>
      <span className="text-[12px] text-ink-muted">
        {run.kind === 'agent' ? run.targetLabel : `Workflow: ${run.targetLabel}`} · {run.source === 'tasks' ? 'task list' : 'work items'}
      </span>
      <div className="flex flex-wrap gap-1.5">
        <Button size="dense" variant="ghost" aria-expanded={open} icon={open ? <ChevronDown className="size-4" aria-hidden="true" /> : <ChevronRight className="size-4" aria-hidden="true" />} onClick={() => setOpen((o) => !o)}>
          {open ? 'Hide items' : 'Show items'}
        </Button>
        <Button size="dense" variant="ghost" aria-pressed={filtered} onClick={() => onFilter(filtered ? null : run.id)}>
          {filtered ? 'Show all sessions' : 'Only these sessions'}
        </Button>
        {cancellable ? (
          <Button size="dense" busy={working === 'cancel'} disabled={working === 'cancel'} onClick={() => void cancel()}>
            Cancel {cancellable} queued
          </Button>
        ) : null}
        <Button size="dense" variant="ghost" aria-label="Dismiss this bulk start summary" onClick={dismiss}>
          Dismiss
        </Button>
      </div>
      {open ? (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {run.items.map((item, i) => {
            const p = progress[i]!;
            const target = p.sessionIds.at(-1);
            return (
              <li key={item.key} className="flex flex-col gap-1 rounded-[var(--radius-small)] border border-line bg-surface p-2">
                {/* PL-11: the session's mark and name once it exists; the item's title until then. */}
                {target && !item.runId ? (
                  <SessionLabel sessionId={target} fallback={item.title} nameClassName="font-semibold" />
                ) : (
                  <Tooltip label={item.title}><span className="truncate font-semibold">
                    {item.title}
                  </span></Tooltip>
                )}
                <span className={cx('text-[12px]', p.phase === 'failed' || p.phase === 'needs-you' ? 'text-attention' : 'text-ink-muted')}>{p.words}</span>
                <div className="flex flex-wrap gap-1.5">
                  {p.canRetry ? (
                    <Button size="dense" busy={working === item.key} disabled={working === item.key} icon={<RotateCcw className="size-4" aria-hidden="true" />} onClick={() => void retry(item.key)}>
                      Retry
                    </Button>
                  ) : null}
                  {item.runId ? (
                    <Button size="dense" variant="ghost" onClick={() => set({ tab: 'workflows', focusRunId: item.runId })}>
                      Open run
                    </Button>
                  ) : target && p.phase !== 'cancelled' ? (
                    <Button size="dense" variant="ghost" onClick={() => (onOpen(target), set({ tab: 'sessions' }))}>
                      Open session
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </article>
  );
}
