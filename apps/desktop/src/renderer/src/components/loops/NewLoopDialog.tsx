import { LOOP_LIMITS, LoopRecipe as LoopRecipeSchema, type LoopChoices, type LoopRecipe, type LoopRun, type LoopStep } from '@ade/contracts';
import { recipeProblems, recipeWarnings } from '@ade/session-core';
import { Button, cx, Skeleton } from '@ade/ui';
import { ArrowLeft, Bookmark, Eye, Gauge, ListChecks, Play, Repeat2, Shapes, TerminalSquare, Timer, Trash2, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { host } from '../../lib/bridge.ts';
import { buildRecipe, clisOf, planWords, RECIPES, type RecipeId } from '../../lib/loop-recipes.ts';
import { agentLabel } from '../../lib/format.ts';
import { forgetRecipe, savedRecipes, saveRecipe } from '../../lib/loop-saved.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { inputClass, Modal } from '../Modal.tsx';
import { NumberInput } from './NumberInput.tsx';
import { StepList, Warnings } from './StepList.tsx';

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

function NumberField({ label: text, optional, ...rest }: { label: string; value: number | null; min: number; max: number; onChange: (n: number | null) => void; optional?: boolean; whole?: boolean }) {
  return (
    <label className={cx(label, 'w-40')}>
      {text}
      <NumberInput label={text} optional={optional} placeholder={optional ? 'No limit' : undefined} {...rest} />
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
  const [saved, setSaved] = useState<LoopRecipe[]>([]);
  /** What the draft was made from, so opening the same again finds it as it was left. */
  const origin = useRef<RecipeId | LoopRecipe | null>(null);
  const goal = useRef('');
  const id = useId();
  const begin = (source: RecipeId | LoopRecipe, c: LoopChoices) => {
    origin.current = source;
    setKind(typeof source === 'string' ? source : 'custom');
    // A goal already written goes along to another recipe.
    const made = typeof source === 'string' ? buildRecipe(source, c) : structuredClone(source);
    setRecipe({ ...made, goal: made.goal || goal.current });
  };

  useEffect(() => {
    if (!open) return;
    let live = true;
    setFailed(null);
    host.call('loops.choices', { workspaceId }).then(
      (c) => {
        if (!live) return;
        setChoices(c);
        if (from && from !== origin.current) begin(from, c);
      },
      (err: Error) => live && setFailed(err.message),
    );
    void savedRecipes().then((r) => live && setSaved(r), () => undefined);
    return () => {
      live = false;
    };
  }, [open, workspaceId, from]);
  const reset = () => {
    origin.current = null;
    setRecipe(null);
  };
  useEffect(() => {
    reset();
    goal.current = '';
  }, [workspaceId]);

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
        reset();
        goal.current = '';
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
            <Button variant="ghost" icon={<ArrowLeft className="size-4" aria-hidden="true" />} onClick={() => {
                goal.current = recipe.goal;
                reset();
              }}
            >
              Other recipes
            </Button>
            <Button
              variant="ghost"
              icon={<Bookmark className="size-4" aria-hidden="true" />}
              disabled={!recipe.name.trim()}
              onClick={() =>
                void attempt(async () => {
                  setSaved(await saveRecipe(recipe));
                  useStore.getState().toast(`Saved "${recipe.name.trim()}" under Other recipes, for every repository.`);
                })
              }
            >
              Save as recipe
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
        <div className="flex flex-col gap-5">
          <RecipeCards onPick={(r) => begin(r, choices)} />
          {saved.length ? (
            <section aria-labelledby={`${id}-saved`} className="flex flex-col gap-2">
              <h3 id={`${id}-saved`} className="m-0 text-[13px] font-semibold text-ink">
                Yours
              </h3>
              <ul className="m-0 flex list-none flex-col p-0">
                {saved.map((r) => (
                  <li key={r.name} className="flex items-center gap-2 border-t border-line first:border-t-0">
                    <button type="button" onClick={() => begin(r, choices)} className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-[var(--radius-small)] px-2 text-left hover:bg-surface-raised">
                      <span className="truncate font-semibold text-ink">{r.name}</span>
                      <span className="min-w-0 flex-1 truncate text-[12px] text-ink-muted">
                        {r.steps.map((s) => s.name).join(', ')} · {clisOf(r).map(agentLabel).join(', ')}
                      </span>
                    </button>
                    <Button size="dense" variant="ghost" aria-label={`Delete the recipe ${r.name}`} icon={<Trash2 className="size-4" aria-hidden="true" />} onClick={() => void attempt(async () => setSaved(await forgetRecipe(r.name)))}>
                      Delete
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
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
            <StepList steps={recipe.steps} choices={choices} onChange={setSteps} />
          </Group>

          <Group title="When to stop and ask">
            <div className="flex flex-wrap gap-3">
              <NumberField whole label="Rounds at most" value={recipe.stop.rounds} min={1} max={LOOP_LIMITS.rounds} onChange={(n) => setStop({ rounds: n ?? 1 })} />
              <NumberField whole label="Minutes at most" value={recipe.stop.minutes} min={1} max={LOOP_LIMITS.minutes} onChange={(n) => setStop({ minutes: n ?? 1 })} />
              <NumberField whole label="Rounds without progress" value={recipe.stop.stuck} min={1} max={20} onChange={(n) => setStop({ stuck: n ?? 1 })} />
              <NumberField whole label="Tokens at most" optional value={recipe.stop.tokens} min={1} max={1_000_000_000} onChange={(n) => setStop({ tokens: n })} />
              <NumberField label="US dollars at most" optional value={recipe.stop.costUsd} min={0.01} max={10_000} onChange={(n) => setStop({ costUsd: n })} />
              <NumberField whole label="Minutes from start to start" value={recipe.everyMinutes} min={0} max={1440} onChange={(n) => set({ everyMinutes: n ?? 0 })} />
            </div>
            <p className="m-0 text-[12px] text-ink-muted">Tokens and dollars count what the CLIs report; not all of them do, and tokens read from a cache are left out. With 0 minutes from start to start, the next round begins at once. A loop pauses at a limit and asks you.</p>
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
              <input type="checkbox" className="size-4 accent-[var(--accent)]" disabled={recipe.keep !== 'better' && !recipe.steps.some((s) => s.kind === 'check' && s.metric)} checked={recipe.keep === 'better'} onChange={(e) => set({ keep: e.target.checked ? 'better' : 'always' })} />
              Take a round back when it does not improve the number
            </label>
            <label className="flex min-h-6 items-center gap-2 text-[13px]">
              <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={recipe.lessons} onChange={(e) => set({ lessons: e.target.checked })} />
              Tell the agents this repository’s lessons
            </label>
          </Group>

          <div className="flex flex-col gap-2 rounded-[var(--radius)] border border-line bg-surface-sunken/60 px-3 py-2 text-[13px]" data-testid="loop-plan">
            <p className="m-0 text-ink">{planWords(recipe)} The loop starts from your last commit; changes you have not committed are not in it.</p>
            <Warnings list={warnings} />
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
