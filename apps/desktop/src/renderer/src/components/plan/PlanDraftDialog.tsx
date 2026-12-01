import { Sparkles } from 'lucide-react';
import { AGENT_LABELS, type AgentId, type PlanDraft, type PlanFile } from '@ade/contracts';
import { Button, cx } from '@ade/ui';
import { useEffect, useMemo, useState } from 'react';
import { host } from '../../lib/bridge.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { Field, inputClass, Modal } from '../Modal.tsx';
import { preferredAgentId } from '../../lib/default-agent.ts';

/**
 * PL-08 Draft with an agent: the goal goes to one agent once, read-only (every permission request is refused). A
 * valid reply opens as an unsaved draft; otherwise the raw reply is shown with why it is not a plan.
 */
export function PlanDraftDialog({ workspaceId, open, onClose, onDraft }: { workspaceId: string; open: boolean; onClose: () => void; onDraft: (plan: PlanFile) => void }) {
  const agents = useStore((s) => s.agents);
  const ready = useMemo(() => agents.filter((a) => a.health === 'ready'), [agents]);
  const [goal, setGoal] = useState('');
  const [agentId, setAgentId] = useState<AgentId | ''>('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<PlanDraft | null>(null);

  useEffect(() => {
    if (!open) return;
    setResult(null);
    setBusy(false);
  }, [open]);
  useEffect(() => {
    setAgentId((cur) => (cur && ready.some((a) => a.id === cur) ? cur : preferredAgentId(ready)));
  }, [ready]);

  const ask = async () => {
    if (!agentId || !goal.trim()) return;
    setBusy(true);
    setResult(null);
    const draft = await attempt(() => host.call('plans.draft', { workspaceId, agentId, goal: goal.trim() }));
    setBusy(false);
    if (!draft) return;
    if (draft.plan) {
      onDraft(draft.plan);
      onClose();
      return;
    }
    setResult(draft);
  };

  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && !busy && onClose()}
      title="Draft a plan with an agent"
      description="The agent reads your goal once, read-only: it cannot change anything. Its plan opens as an unsaved draft; nothing is saved until you press Save."
      wide
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" busy={busy} disabled={!agentId || !goal.trim()} onClick={() => void ask()} icon={<Sparkles className="size-4" aria-hidden="true" />}>
            Ask for a plan
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Goal" htmlFor="plan-draft-goal" hint="What the whole plan should achieve. The agent splits it into tasks with paths and checks.">
          <textarea id="plan-draft-goal" value={goal} onChange={(e) => setGoal(e.target.value)} rows={6} className={cx(inputClass, 'py-2')} />
        </Field>
        <Field label="Agent" htmlFor="plan-draft-agent">
          <select id="plan-draft-agent" value={agentId} onChange={(e) => setAgentId(e.target.value as AgentId)} className={inputClass}>
            {!ready.length ? <option value="">No agent is ready</option> : null}
            {ready.map((a) => (
              <option key={a.id} value={a.id}>
                {AGENT_LABELS[a.id]}
              </option>
            ))}
          </select>
        </Field>
        {result ? (
          <section aria-label="Reply that is not a plan" className="flex flex-col gap-2 rounded-[var(--radius)] border border-danger-line bg-danger-tint p-3">
            <p className="m-0 font-semibold text-danger">The reply is not a valid plan.</p>
            <ul className="m-0 flex flex-col gap-1 pl-5 text-ink">
              {result.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
            <pre className="m-0 max-h-60 overflow-auto rounded-[var(--radius-small)] bg-surface-sunken p-2 font-mono text-[12px] whitespace-pre-wrap text-ink-muted">{result.reply || 'The agent sent no reply.'}</pre>
          </section>
        ) : null}
      </div>
    </Modal>
  );
}
