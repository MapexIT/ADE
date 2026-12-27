import { LOOP_LIMITS, LoopRecipe as LoopRecipeSchema, type LoopChoices, type LoopRecipe, type LoopRun, type LoopStep } from '@ade/contracts';
import { recipeProblems, recipeWarnings } from '@ade/session-core';
import { Button, cx, Skeleton } from '@ade/ui';
import { ArrowLeft, Eye, Gauge, Hammer, ListChecks, Play, Repeat2, Shapes, TerminalSquare, Timer, TriangleAlert, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { host } from '../../lib/bridge.ts';
import { buildRecipe, clisOf, newStep, pickAgents, planWords, RECIPES, type RecipeId } from '../../lib/loop-recipes.ts';
import { attempt } from '../../lib/store.ts';
import { inputClass, Modal } from '../Modal.tsx';
import { StepEditor } from './StepEditor.tsx';

export const RECIPE_ICONS: Record<RecipeId, LucideIcon> = { checks: TerminalSquare, reviewed: Eye, backlog: ListChecks, number: Gauge, interval: Timer, custom: Shapes };

const field = `${inputClass} min-h-9`;
const label = 'flex flex-col gap-1 text-[12px] text-ink-muted';

/** The recipes as cards; used by the dialog and the empty page. */
export function RecipeCards({ onPick }: { onPick: (id: RecipeId) => void }) {
  return (
    <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0 sm:grid-cols-2 lg:grid-cols-3">
      {RECIPES.map((r) => {
        const Icon = RECIPE_ICONS[r.id];
        return (
          <li key={r.id}>
            <button
              type="button"
              onClick={() => onPick(r.id)}
              className="flex h-full w-full flex-col items-start gap-2 rounded-[var(--radius-card)] border border-line bg-surface p-4 text-left shadow-[var(--shadow-soft)] transition-[border-color,background-color] duration-[var(--motion)] ease-[var(--ease)] hover:border-accent/60 hover:bg-accent-tint/50"
            >
              <span className="flex items-center gap-2 text-[14px] font-semibold text-ink">
                <Icon className="size-4 text-accent-soft" aria-hidden="true" />
                {r.title}
              </span>
              <span className="text-[13px] text-ink-muted">{r.line}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function NumberField({ label: text, value, min, max, onChange, optional, step = 1 }: { label: string; value: number | null; min: number; max: number; onChange: (n: number | null) => void; optional?: boolean; step?: number | 'any' }) {
  return (
    <label className={cx(label, 'w-40')}>
      {text}
      <input
        type="number"
        className={field}
        min={min}
        max={max}
        step={step}
        placeholder={optional ? 'No limit' : undefined}
        value={value ?? ''}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (optional && (e.target.value === '' || !(n > 0))) return onChange(null);
          onChange(Math.min(max, Math.max(min, step === 1 ? Math.round(n || min) : n)));
        }}
      />
    </label>
  );
}

const Group = ({ title, children }: { title: string; children: ReactNode }) => (
  <fieldset className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
    <legend className="mb-2 text-[13px] font-semibold text-ink">{title}</legend>
    {children}
  </fieldset>
);

/**
 * PL-22: the New loop dialog. A recipe first, then the goal, the steps with their CLIs, and when to stop. What the user
 * wrote stays when the dialog is closed by mistake; it says what the loop may spend before it starts.
 */
export function NewLoopDialog({ workspaceId, open, from, onOpenChange, onStarted }: { workspaceId: string; open: boolean; /** Open at a recipe, or with the recipe of an earlier loop. */ from: RecipeId | LoopRecipe | null; onOpenChange: (open: boolean) => void; onStarted: (run: LoopRun) => void }) {
  const [choices, setChoices] = useState<LoopChoices | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [recipe, setRecipe] = useState<LoopRecipe | null>(null);
  const [kind, setKind] = useState<RecipeId>('custom');
  const [busy, setBusy] = useState(false);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    let live = true;
    setFailed(null);
    host.call('loops.choices', { workspaceId }).then(
      (c) => {
        if (!live) return;
        setChoices(c);
        if (typeof from === 'string') {
          setKind(from);
          setRecipe(buildRecipe(from, c));
        } else if (from) {
          setKind('custom');
          setRecipe(structuredClone(from));
        }
      },
      (err: Error) => live && setFailed(err.message),
    );
    return () => {
      live = false;
    };
  }, [open, workspaceId, from]);
  useEffect(() => setRecipe(null), [workspaceId]);

  const set = (over: Partial<LoopRecipe>) => setRecipe((r) => (r ? { ...r, ...over } : r));
  const setStop = (over: Partial<LoopRecipe['stop']>) => setRecipe((r) => (r ? { ...r, stop: { ...r.stop, ...over } } : r));
  const setSteps = (change: (s: LoopStep[]) => LoopStep[]) => setRecipe((r) => (r ? { ...r, steps: change(r.steps) } : r));

  const parsed = recipe ? LoopRecipeSchema.safeParse(recipe) : null;
  const missing = recipe && choices ? clisOf(recipe).flatMap((a) => choices.agents.filter((c) => c.agentId === a && c.reason)).map((c) => `${c.label} ${c.reason === 'not installed' ? 'is not installed' : c.reason}.`) : [];
  const noFull = recipe && choices && recipe.permissionProfile === 'autonomous' && !choices.sandboxAvailable ? choices.agents.filter((a) => recipe.steps.some((s) => s.kind === 'work' && s.agents.some((x) => x.agentId === a.agentId)) && !a.fullAccess).map((a) => a.label) : [];
  const problems = !recipe
    ? []
    : [
        ...(recipe.goal.trim() ? [] : ['Say what the loop should reach.']),
        ...recipeProblems(recipe),
        ...missing,
        ...(noFull.length ? [`${noFull.join(' and ')} cannot run Autonomous without a sandbox.`] : []),
        ...(recipe.permissionProfile === 'autonomous' && !choices?.sandboxAvailable && !recipe.fullAccess ? ['Confirm full access, or choose another permission.'] : []),
      ];
  const blocked = problems[0] ?? (parsed && !parsed.success ? (parsed.error.issues[0]?.message ?? 'Something is missing.') : null);
  const warnings = recipe ? recipeWarnings(recipe) : [];

  const start = () =>
    void attempt(async () => {
      if (!parsed?.success) return;
      setBusy(true);
      try {
        const run = await host.call('loops.start', { workspaceId, recipe: parsed.data });
        setRecipe(null);
        onStarted(run);
        onOpenChange(false);
      } finally {
        setBusy(false);
      }
    });

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      wide
      icon={<Repeat2 className="size-5 text-accent-soft" aria-hidden="true" />}
      title={recipe ? 'New loop' : 'What kind of loop?'}
      description={recipe ? 'Rounds repeat until the goal shows or a limit is reached. Every agent works in its own worktree, and nothing lands by itself.' : 'Start from a recipe. Everything in it can be changed.'}
      footer={
        recipe ? (
          <div className="flex w-full flex-wrap items-center justify-end gap-2">
            <Button variant="ghost" icon={<ArrowLeft className="size-4" aria-hidden="true" />} onClick={() => setRecipe(null)}>
              Other recipes
            </Button>
            <span className="mr-auto min-w-0 flex-1 text-[13px] text-ink" role="status">
              {blocked}
            </span>
            <Button variant="primary" icon={<Play className="size-4" aria-hidden="true" />} disabled={!!blocked} busy={busy} onClick={start} data-testid="loop-start">
              Start loop
            </Button>
          </div>
        ) : null
      }
    >
      {failed ? <p className="m-0 text-ink">The CLIs could not be read: {failed}</p> : null}
      {!choices && !failed ? <Skeleton label="Reading your CLIs and checks" lines={5} /> : null}
      {choices && !recipe ? (
        <RecipeCards
          onPick={(r) => {
            setKind(r);
            setRecipe(buildRecipe(r, choices));
          }}
        />
      ) : null}
      {choices && recipe ? (
        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-3">
            <label className={label}>
              Goal
              <textarea autoFocus rows={4} maxLength={8000} className={inputClass} placeholder={RECIPES.find((r) => r.id === kind)!.goal} value={recipe.goal} onChange={(e) => set({ goal: e.target.value })} />
            </label>
            <label className={cx(label, 'max-w-sm')}>
              Name
              <input className={field} maxLength={100} value={recipe.name} onChange={(e) => set({ name: e.target.value })} />
            </label>
          </div>

          <Group title="One round">
            <ol className="m-0 flex list-none flex-col gap-2 p-0">
              {recipe.steps.map((s, i) => (
                <StepEditor
                  key={s.id}
                  step={s}
                  index={i}
                  count={recipe.steps.length}
                  choices={choices}
                  onChange={(next) => setSteps((all) => all.map((x) => (x.id === s.id ? next : x)))}
                  onMove={(by) => setSteps((all) => all.toSpliced(i, 1).toSpliced(i + by, 0, s))}
                  onRemove={() => setSteps((all) => all.filter((x) => x.id !== s.id))}
                />
              ))}
            </ol>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Add a step">
              {(
                [
                  ['work', 'Worker', Hammer],
                  ['review', 'Reviewer', Eye],
                  ['check', 'Check', TerminalSquare],
                  ['backlog', 'Backlog', ListChecks],
                ] as const
              ).map(([k, word, Icon]) => (
                <Button key={k} size="dense" icon={<Icon className="size-4" aria-hidden="true" />} disabled={recipe.steps.length >= LOOP_LIMITS.steps} onClick={() => setSteps((all) => [...all, newStep(k, all, pickAgents(choices.agents)[k === 'review' ? 1 : 0])])}>
                  Add {word.toLowerCase()}
                </Button>
              ))}
            </div>
          </Group>

          <Group title="When to stop and ask">
            <div className="flex flex-wrap gap-3">
              <NumberField label="Rounds at most" value={recipe.stop.rounds} min={1} max={LOOP_LIMITS.rounds} onChange={(n) => setStop({ rounds: n ?? 1 })} />
              <NumberField label="Minutes at most" value={recipe.stop.minutes} min={1} max={LOOP_LIMITS.minutes} onChange={(n) => setStop({ minutes: n ?? 1 })} />
              <NumberField label="Rounds without progress" value={recipe.stop.stuck} min={1} max={20} onChange={(n) => setStop({ stuck: n ?? 1 })} />
              <NumberField label="Tokens at most" optional value={recipe.stop.tokens} min={1} max={1_000_000_000} onChange={(n) => setStop({ tokens: n })} />
              <NumberField label="US dollars at most" optional step="any" value={recipe.stop.costUsd} min={0.01} max={10_000} onChange={(n) => setStop({ costUsd: n })} />
              <NumberField label="Minutes from start to start" value={recipe.everyMinutes} min={0} max={1440} onChange={(n) => set({ everyMinutes: n ?? 0 })} />
            </div>
            <p className="m-0 text-[12px] text-ink-muted">Tokens and dollars count what the CLIs report; not all of them do. With 0 minutes from start to start, the next round begins at once. A loop pauses at a limit and asks you.</p>
          </Group>

          <Group title="Safety">
            <label className={cx(label, 'max-w-sm')}>
              What workers may do
              <select aria-label="What workers may do" className={field} value={recipe.permissionProfile} aria-describedby={`${id}-profile`} onChange={(e) => set({ permissionProfile: e.target.value as LoopRecipe['permissionProfile'], fullAccess: false })}>
                <option value="ask">Ask before each action</option>
                <option value="auto-edit">Edit files, ask for the rest</option>
                <option value="autonomous">Autonomous{choices.sandboxAvailable ? '' : ' (not sandboxed here)'}</option>
              </select>
            </label>
            <p id={`${id}-profile`} className="m-0 text-[12px] text-ink-muted">
              {recipe.permissionProfile === 'autonomous' ? (choices.sandboxAvailable ? 'Workers do not ask. The host sandbox contains them.' : 'Workers do not ask, and no sandbox contains them on this machine.') : 'When an agent asks for something your rules do not allow, the loop waits in Needs you until you answer. Its clock runs on.'} Reviewers can only read.
            </p>
            {recipe.permissionProfile === 'autonomous' && !choices.sandboxAvailable ? (
              <label className="flex items-start gap-2 text-[13px] font-semibold text-ink">
                <input type="checkbox" className="mt-0.5 size-4 accent-[var(--accent)]" checked={recipe.fullAccess} onChange={(e) => set({ fullAccess: e.target.checked })} />
                Give the workers full access to this machine for the whole loop
              </label>
            ) : null}
            <label className={label}>
              Protected files, one pattern per line
              <textarea rows={3} className={`${inputClass} font-mono`} spellCheck={false} value={recipe.protect.join('\n')} onChange={(e) => set({ protect: e.target.value.split('\n').slice(0, LOOP_LIMITS.protect) })} onBlur={() => set({ protect: recipe.protect.map((p) => p.trim()).filter(Boolean) })} />
              <span>ADE puts these back before the checks run, so no agent can pass by changing a test. New files are allowed.</span>
            </label>
            <label className="flex min-h-6 items-center gap-2 text-[13px]">
              <input type="checkbox" className="size-4 accent-[var(--accent)]" disabled={!recipe.steps.some((s) => s.kind === 'check' && s.metric)} checked={recipe.keep === 'better'} onChange={(e) => set({ keep: e.target.checked ? 'better' : 'always' })} />
              Take a round back when it does not improve the number
            </label>
            <label className="flex min-h-6 items-center gap-2 text-[13px]">
              <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={recipe.lessons} onChange={(e) => set({ lessons: e.target.checked })} />
              Tell the agents this repository’s lessons
            </label>
          </Group>

          <div className="flex flex-col gap-2 rounded-[var(--radius)] border border-line bg-surface-sunken/60 px-3 py-2 text-[13px]" data-testid="loop-plan">
            <p className="m-0 text-ink">{planWords(recipe)} The loop starts from your last commit; changes you have not committed are not in it.</p>
            {warnings.map((w) => (
              <p key={w} className="m-0 flex items-start gap-2 text-ink">
                <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-accent-soft" aria-hidden="true" />
                {w}
              </p>
            ))}
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
