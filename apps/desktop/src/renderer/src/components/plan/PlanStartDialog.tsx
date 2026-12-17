import { Play } from 'lucide-react';
import { AGENT_LABELS, type AgentId, type PermissionProfile, type PlanStartPreview, type PlanStartTask } from '@ade/contracts';
import { Button, cx, Waiting } from '@ade/ui';
import { useEffect, useMemo, useState } from 'react';
import { host } from '../../lib/bridge.ts';
import { PROFILE_LABELS } from '../../lib/format.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { Field, inputClass, Modal } from '../Modal.tsx';
import { preferredAgentId } from '../../lib/default-agent.ts';

/** Autonomous needs a sandbox the plan cannot promise for every task, so it is not offered here. */
const PROFILES: { id: PermissionProfile; hint: string }[] = [
  { id: 'ask', hint: 'Ask before edits and commands.' },
  { id: 'auto-edit', hint: 'File edits are approved automatically; commands still ask.' },
  { id: 'read-only', hint: 'Edits and commands are refused automatically.' },
];

export interface StartRequest {
  path: string;
  taskIds: string[];
  /** Set for Start wave: the dialog lists every ready task of the wave. */
  wave: number | null;
}

/**
 * PL-08 Start task and Start wave. Shows the agent (with the Scorecard's history in the task's area, never a
 * ranking), the permission profile, the base and the prompt built from the task, editable. Nothing starts until
 * the user confirms; each task becomes an ordinary session.
 */
export function PlanStartDialog({ workspaceId, request, onClose }: { workspaceId: string; request: StartRequest | null; onClose: () => void }) {
  const agents = useStore((s) => s.agents);
  const ready = useMemo(() => agents.filter((a) => a.health === 'ready'), [agents]);
  const [previews, setPreviews] = useState<PlanStartPreview[] | null>(null);
  const [agentFor, setAgentFor] = useState<Record<string, AgentId>>({});
  const [profile, setProfile] = useState<PermissionProfile>('ask');
  const [base, setBase] = useState('HEAD');
  const [onTop, setOnTop] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const single = request && request.wave === null ? (previews?.[0] ?? null) : null;

  useEffect(() => {
    if (!request) return;
    let live = true;
    setPreviews(null);
    setAgentFor({}); // T1 of another plan, or with another agent since, is not the T1 chosen for before
    setBusy(false);
    setBase('HEAD');
    setProfile('ask');
    void attempt(() => host.call('plans.startPreview', { workspaceId, path: request.path, taskIds: request.taskIds })).then((p) => {
      if (!live) return;
      const list = p ?? [];
      setPreviews(list);
      const first = list[0];
      setOnTop(!!first && !first.startable && !!first.onTop);
      setPrompt(first ? (!first.startable && first.onTopPrompt ? first.onTopPrompt : first.prompt) : '');
    });
    return () => {
      live = false;
    };
  }, [workspaceId, request]);

  // Each task gets its own agent, else the default: Claude Code when it is ready.
  useEffect(() => {
    if (!previews) return;
    const fallback = preferredAgentId(ready) || undefined;
    setAgentFor((prev) => {
      const next: Record<string, AgentId> = {};
      for (const p of previews) {
        const own = p.agentId && ready.some((a) => a.id === p.agentId) ? p.agentId : null;
        const keep = prev[p.taskId] && ready.some((a) => a.id === prev[p.taskId]) ? prev[p.taskId] : null;
        const chosen = keep ?? own ?? fallback;
        if (chosen) next[p.taskId] = chosen;
      }
      return next;
    });
  }, [previews, ready]);

  const startable = (previews ?? []).filter((p) => p.startable || (single && onTop && p.onTop));
  const missingAgent = startable.some((p) => !agentFor[p.taskId]);

  const start = async () => {
    if (!request || !previews) return;
    const tasks: PlanStartTask[] = startable.map((p) => ({
      taskId: p.taskId,
      agentId: agentFor[p.taskId]!,
      profile,
      prompt: single ? prompt : p.prompt,
      ...(single && onTop && p.onTop ? { onTopOf: p.onTop.sessionId } : {}),
      ...(single && !onTop && base.trim() && base.trim() !== 'HEAD' ? { baseRef: base.trim() } : {}),
    }));
    setBusy(true);
    const res = await attempt(() => host.call('plans.start', { workspaceId, path: request.path, tasks }));
    setBusy(false);
    if (!res) return;
    useStore.getState().toast(res.started.length === 1 ? `Started ${res.started[0]!.taskId}.` : `Started ${res.started.length} tasks.`, 'info');
    if (res.failed?.length) useStore.getState().toast(`Not as planned: ${res.failed.map((f) => `${f.taskId}, ${f.error}`).join('; ')}`, 'danger');
    onClose();
  };

  const title = request?.wave ? `Start wave ${request.wave}` : single ? `Start ${single.taskId}: ${single.title}` : 'Start task';
  return (
    <Modal
      open={!!request}
      onOpenChange={(o) => !o && onClose()}
      title={title}
      wide
      description={
        request?.wave
          ? 'Each ready task starts as its own session after this one confirmation. Tasks over the concurrency cap wait as Queued.'
          : 'The task starts as an ordinary session, with its paths as the fence.'
      }
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" busy={busy} disabled={!previews || !startable.length || missingAgent || (!!single && !prompt.trim())} onClick={() => void start()} icon={<Play className="size-4" aria-hidden="true" />}>
            {request?.wave ? `Start ${startable.length} ${startable.length === 1 ? 'task' : 'tasks'}` : 'Start task'}
          </Button>
        </>
      }
    >
      {!previews ? (
        <Waiting>Building the prompt…</Waiting>
      ) : single ? (
        <div className="flex flex-col gap-4">
          {!single.startable && !single.onTop ? <p className="m-0 font-semibold text-danger">{single.reason}</p> : null}
          <AgentPicker preview={single} agentId={agentFor[single.taskId]} onChange={(a) => setAgentFor((m) => ({ ...m, [single.taskId]: a }))} />
          <ProfilePicker value={profile} onChange={setProfile} />
          {single.onTop ? (
            <label className="flex min-h-11 items-center gap-2">
              <input
                type="checkbox"
                checked={onTop}
                disabled={single.startable === false && !single.onTop}
                onChange={(e) => {
                  setOnTop(e.target.checked);
                  setPrompt(e.target.checked && single.onTopPrompt ? single.onTopPrompt : single.prompt);
                }}
                className="size-5 accent-[var(--accent)]"
              />
              Start on top of {single.onTop.taskId}&apos;s result (not landed yet: land {single.onTop.taskId} first)
            </label>
          ) : null}
          <Field label="Base branch or commit" htmlFor="plan-base" hint={onTop && single.onTop ? `${single.onTop.taskId}'s last checkpoint, as Fork uses it.` : undefined}>
            <input id="plan-base" value={onTop && single.onTop ? single.onTop.checkpoint.slice(0, 12) : base} disabled={onTop} onChange={(e) => setBase(e.target.value)} className={cx(inputClass, 'font-mono')} />
          </Field>
          <Field label="Prompt" htmlFor="plan-prompt" hint="Built from the task's brief, paths and checks. Edit it before starting.">
            <textarea id="plan-prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={10} className={cx(inputClass, 'py-2 font-mono text-[12px]')} />
          </Field>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <ProfilePicker value={profile} onChange={setProfile} />
          <ul aria-label="Tasks in this wave" className="m-0 flex list-none flex-col gap-2 p-0">
            {previews.map((p) => (
              <li key={p.taskId} className="flex flex-col gap-1.5 rounded-[var(--radius)] border border-line p-2">
                <span className="flex items-center gap-2">
                  <span className="font-mono text-[12px] text-ink-muted">{p.taskId}</span>
                  <span className="font-semibold">{p.title}</span>
                  {!p.startable ? <span className="ml-auto text-[12px] text-ink-muted">Not started: {p.reason}</span> : null}
                </span>
                {p.startable ? <AgentPicker preview={p} agentId={agentFor[p.taskId]} onChange={(a) => setAgentFor((m) => ({ ...m, [p.taskId]: a }))} compact /> : null}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Modal>
  );
}

function ProfilePicker({ value, onChange }: { value: PermissionProfile; onChange: (p: PermissionProfile) => void }) {
  return (
    <Field label="Permission profile" htmlFor="plan-profile" hint={PROFILES.find((p) => p.id === value)?.hint}>
      <select id="plan-profile" value={value} onChange={(e) => onChange(e.target.value as PermissionProfile)} className={inputClass}>
        {PROFILES.map((p) => (
          <option key={p.id} value={p.id}>
            {PROFILE_LABELS[p.id]}
          </option>
        ))}
      </select>
    </Field>
  );
}

/** The agents that are ready, with the Scorecard's facts for the task's area under the choice. */
function AgentPicker({ preview, agentId, onChange, compact }: { preview: PlanStartPreview; agentId: AgentId | undefined; onChange: (a: AgentId) => void; compact?: boolean }) {
  const agents = useStore((s) => s.agents).filter((a) => a.health === 'ready');
  const id = `plan-agent-${preview.taskId}`;
  const hint = preview.hints.find((h) => h.agentId === agentId)?.text;
  return (
    <Field label={compact ? `Agent for ${preview.taskId}` : 'Agent'} htmlFor={id} hint={hint ? `From the Scorecard: ${hint}` : 'Fewer than five ended sessions in this area for this agent, so no history is shown.'}>
      <select id={id} value={agentId ?? ''} onChange={(e) => onChange(e.target.value as AgentId)} className={inputClass}>
        {!agents.length ? <option value="">No agent is ready</option> : null}
        {agents.map((a) => (
          <option key={a.id} value={a.id}>
            {AGENT_LABELS[a.id]}
            {preview.agentId === a.id ? ' (named in the plan)' : ''}
          </option>
        ))}
      </select>
    </Field>
  );
}
