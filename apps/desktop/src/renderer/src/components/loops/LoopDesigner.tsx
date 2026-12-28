import { LOOP_LIMITS, type LoopChoices, type LoopRun, type LoopStep } from '@ade/contracts';
import { recipeProblems, recipeWarnings } from '@ade/session-core';
import { Button, Skeleton } from '@ade/ui';
import { MousePointerClick, Plus, TriangleAlert } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState } from 'react';
import { host } from '../../lib/bridge.ts';
import { newStep, pickAgents } from '../../lib/loop-recipes.ts';
import { pageIn, transition } from '../../lib/motion.ts';
import { attempt } from '../../lib/store.ts';
import { Modal } from '../Modal.tsx';
import { KIND_ICONS, LoopRing, recipeNodes, Rolling } from './LoopRing.tsx';
import { StepEditor } from './StepEditor.tsx';

const KINDS = [
  ['work', 'worker'],
  ['review', 'reviewer'],
  ['check', 'check'],
  ['backlog', 'backlog'],
] as const;

export interface Designer {
  steps: LoopStep[];
  choices: LoopChoices;
  selected: string | null;
  added: string | null;
  select: (id: string) => void;
  add: (kind: LoopStep['kind']) => void;
  change: (step: LoopStep) => void;
  move: (id: string, to: number) => void;
  remove: (id: string) => void;
}

/** What can be done to the steps of a round, shared by the ring and the editor next to it. */
export function useDesigner(steps: LoopStep[], choices: LoopChoices | null, onChange: (change: (s: LoopStep[]) => LoopStep[]) => void): Designer | null {
  const [picked, setPicked] = useState<string | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  if (!choices) return null;
  const selected = steps.some((s) => s.id === picked) ? picked : (steps[0]?.id ?? null);
  return {
    steps,
    choices,
    selected,
    added,
    select: (id) => {
      setAdded(null);
      setPicked(id);
    },
    add: (kind) => {
      if (steps.length >= LOOP_LIMITS.steps) return;
      const step = newStep(kind, steps, pickAgents(choices.agents)[kind === 'review' ? 1 : 0]);
      setAdded(step.id);
      setPicked(step.id);
      onChange((all) => all.toSpliced(selected ? all.findIndex((s) => s.id === selected) + 1 : all.length, 0, step));
    },
    change: (step) => onChange((all) => all.map((x) => (x.id === step.id ? step : x))),
    move: (id, to) =>
      onChange((all) => {
        const step = all.find((s) => s.id === id);
        return step ? all.filter((s) => s.id !== id).toSpliced(to, 0, step) : all;
      }),
    remove: (id) => {
      const at = steps.findIndex((s) => s.id === id);
      setAdded(null);
      setPicked(steps[at + 1]?.id ?? steps[at - 1]?.id ?? null);
      onChange((all) => all.filter((s) => s.id !== id));
    },
  };
}

/** The ring as an editor: pick a step, drag it to another place, add one after it. */
export function DesignerRing({ designer: d, rounds, scale = 1 }: { designer: Designer; rounds: number; scale?: number }) {
  return (
    <LoopRing
      scale={scale}
      testId="loop-ring"
      nodes={recipeNodes(d.steps)}
      mode="idle"
      selected={d.selected}
      onPick={d.select}
      pickLabel={(n) => `Edit ${n.name}`}
      onReorder={d.move}
      core={
        d.steps.length ? (
          <>
            <span className="text-[12px] text-ink-muted">Up to</span>
            <span className="text-[34px] leading-9 font-semibold text-ink tabular-nums">
              <Rolling value={rounds} />
            </span>
            <span className="text-[12px] text-ink-muted">{rounds === 1 ? 'round' : 'rounds'}</span>
          </>
        ) : (
          <button type="button" onClick={() => d.add('work')} className="flex size-28 flex-col items-center justify-center gap-1 rounded-full text-[13px] font-semibold text-ink transition-colors duration-[var(--motion)] hover:bg-accent-tint">
            <Plus className="size-6 text-accent-soft" aria-hidden="true" />
            First worker
          </button>
        )
      }
    />
  );
}

/** What can be put on the ring, under it. */
export function DesignerAdd({ designer: d }: { designer: Designer }) {
  const after = d.steps.find((s) => s.id === d.selected);
  return (
    <div className="flex shrink-0 flex-col items-center gap-3">
      <div className="flex max-w-[460px] flex-wrap items-center justify-center gap-2" role="group" aria-label="Add a step">
        <span className="text-[12px] text-ink-muted" aria-hidden="true">
          Add
        </span>
        {KINDS.map(([kind, word]) => {
          const Icon = KIND_ICONS[kind];
          return (
            <Button key={kind} size="dense" aria-label={`Add ${word}`} icon={<Icon className="size-4" aria-hidden="true" />} disabled={d.steps.length >= LOOP_LIMITS.steps} onClick={() => d.add(kind)}>
              {word[0]!.toUpperCase() + word.slice(1)}
            </Button>
          );
        })}
      </div>
      <p className="m-0 min-h-4 text-center text-[12px] text-ink-muted">
        {d.steps.length >= LOOP_LIMITS.steps ? `A round has at most ${LOOP_LIMITS.steps} steps.` : after ? `A new step goes after ${after.name || 'the selected one'}. Drag a step to move it.` : 'A round runs clockwise from the top, then begins again.'}
      </p>
    </div>
  );
}

/** The selected step, with everything it can be told. */
export function DesignerStep({ designer: d }: { designer: Designer }) {
  const at = d.steps.findIndex((s) => s.id === d.selected);
  const step = d.steps[at];
  if (!step)
    return (
      <p className="m-0 flex items-center gap-3 rounded-[var(--radius-card)] border border-dashed border-line-strong p-4 text-[13px] text-ink-muted">
        <MousePointerClick className="size-5 shrink-0 text-accent-soft" aria-hidden="true" />
        Nothing on the ring yet. Add a worker, then what checks its work, in the order they should run.
      </p>
    );
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div key={step.id} variants={pageIn} initial="initial" animate="animate" exit={{ opacity: 0, transition: transition.fast }}>
        <StepEditor step={step} index={at} count={d.steps.length} choices={d.choices} focus={step.id === d.added} onChange={d.change} onMove={(by) => d.move(step.id, at + by)} onRemove={() => d.remove(step.id)} />
      </motion.div>
    </AnimatePresence>
  );
}

export const Warnings = ({ list }: { list: readonly string[] }) =>
  [...new Set(list)].map((w) => (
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
  const designer = useDesigner(steps, choices, setSteps);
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
      {designer ? (
        <div className="@container">
          <div className="flex flex-col items-center gap-4 @min-[800px]:flex-row @min-[800px]:items-start">
            <div className="flex shrink-0 flex-col items-center gap-3">
              <DesignerRing designer={designer} rounds={run.recipe.stop.rounds} />
              <DesignerAdd designer={designer} />
            </div>
            <div className="flex w-full min-w-0 flex-1 flex-col gap-4">
              <DesignerStep designer={designer} />
              <Warnings list={recipeWarnings(next)} />
            </div>
          </div>
        </div>
      ) : (
        <Skeleton label="Reading your CLIs and checks" lines={4} />
      )}
    </Modal>
  );
}
