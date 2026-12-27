import { LOOP_LIMITS, type LoopChoices, type LoopRun, type LoopStep } from '@ade/contracts';
import { recipeProblems, recipeWarnings } from '@ade/session-core';
import { Button, Skeleton } from '@ade/ui';
import { Eye, Hammer, ListChecks, TerminalSquare, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { host } from '../../lib/bridge.ts';
import { newStep, pickAgents } from '../../lib/loop-recipes.ts';
import { attempt } from '../../lib/store.ts';
import { Modal } from '../Modal.tsx';
import { StepEditor } from './StepEditor.tsx';

const KINDS = [
  ['work', 'worker', Hammer],
  ['review', 'reviewer', Eye],
  ['check', 'check', TerminalSquare],
  ['backlog', 'backlog', ListChecks],
] as const;

/** The steps of a round in order, with adding, moving and removing. */
export function StepList({ steps, choices, onChange }: { steps: LoopStep[]; choices: LoopChoices; onChange: (change: (s: LoopStep[]) => LoopStep[]) => void }) {
  const [added, setAdded] = useState<string | null>(null);
  return (
    <>
      <ol className="m-0 flex list-none flex-col gap-2 p-0">
        {steps.map((s, i) => (
          <StepEditor
            key={s.id}
            step={s}
            index={i}
            count={steps.length}
            choices={choices}
            focus={s.id === added}
            onChange={(next) => onChange((all) => all.map((x) => (x.id === s.id ? next : x)))}
            onMove={(by) => onChange((all) => all.toSpliced(i, 1).toSpliced(i + by, 0, s))}
            onRemove={() => onChange((all) => all.filter((x) => x.id !== s.id))}
          />
        ))}
      </ol>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Add a step">
        {KINDS.map(([kind, word, Icon]) => (
          <Button
            key={kind}
            size="dense"
            icon={<Icon className="size-4" aria-hidden="true" />}
            disabled={steps.length >= LOOP_LIMITS.steps}
            onClick={() => {
              const step = newStep(kind, steps, pickAgents(choices.agents)[kind === 'review' ? 1 : 0]);
              setAdded(step.id);
              onChange((all) => [...all, step]);
            }}
          >
            Add {word}
          </Button>
        ))}
      </div>
    </>
  );
}

export const Warnings = ({ list }: { list: readonly string[] }) =>
  list.map((w) => (
    <p key={w} className="m-0 flex items-start gap-2 text-[13px] text-ink">
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-accent-soft" aria-hidden="true" />
      {w}
    </p>
  ));

/** PL-22: other CLIs, steps or checks for the rounds to come of a paused loop. The work so far stays. */
export function ChangeStepsDialog({ run, onClose }: { run: LoopRun; onClose: () => void }) {
  const [choices, setChoices] = useState<LoopChoices | null>(null);
  const [steps, setSteps] = useState(run.recipe.steps);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void attempt(async () => {
      const c = await host.call('loops.choices', { workspaceId: run.workspaceId });
      if (live) setChoices(c);
    });
    return () => {
      live = false;
    };
  }, [run.workspaceId]);
  const measures = steps.some((s) => s.kind === 'check' && s.metric);
  const next = { ...run.recipe, steps, keep: measures ? run.recipe.keep : ('always' as const) };
  const problem = steps.find((s) => !s.name.trim()) ? 'Every step needs a name.' : recipeProblems(next)[0];
  const save = () =>
    void attempt(async () => {
      setBusy(true);
      try {
        await host.call('loops.change', { runId: run.id, steps });
        onClose();
      } finally {
        setBusy(false);
      }
    });
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      wide
      title="Change the steps"
      description="The next round uses these. The work so far, the notes and the limits stay."
      footer={
        <>
          <span role="status" className="mr-auto text-[13px] text-ink">
            {problem}
          </span>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" busy={busy} disabled={!!problem || !choices} onClick={save}>
            Save steps
          </Button>
        </>
      }
    >
      {choices ? (
        <div className="flex flex-col gap-3">
          <StepList steps={steps} choices={choices} onChange={setSteps} />
          <Warnings list={recipeWarnings(next)} />
        </div>
      ) : (
        <Skeleton label="Reading your CLIs and checks" lines={4} />
      )}
    </Modal>
  );
}
