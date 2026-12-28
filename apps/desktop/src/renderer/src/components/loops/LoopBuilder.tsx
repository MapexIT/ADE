import { LoopRecipe as LoopRecipeSchema, type LoopChoices, type LoopRecipe, type LoopRun } from '@ade/contracts';
import { recipeProblems, recipeWarnings } from '@ade/session-core';
import { Button, cx, SectionLabel, Skeleton } from '@ade/ui';
import { ArrowLeft, Bookmark, ChevronRight, Play, Trash2 } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useEffect, useId, useMemo, useState } from 'react';
import { useAnimations } from '../../lib/animations.ts';
import { host } from '../../lib/bridge.ts';
import { agentLabel } from '../../lib/format.ts';
import { useLoopDraft, useLoopDrafts, withoutRecipe, withRecipe } from '../../lib/loop-draft.ts';
import { buildRecipe, clisOf, planWords, RECIPES } from '../../lib/loop-recipes.ts';
import { forgetRecipe, savedRecipes, saveRecipe } from '../../lib/loop-saved.ts';
import { pageIn } from '../../lib/motion.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { inputClass } from '../Modal.tsx';
import { DesignerAdd, DesignerRing, DesignerStep, useDesigner, Warnings } from './LoopDesigner.tsx';
import { LoopRing, MiniRing, recipeNodes, Rolling } from './LoopRing.tsx';
import { Group, LoopSettings } from './LoopSettings.tsx';
import { LoopColumns, RingRoom } from './LoopStage.tsx';

const label = 'flex flex-col gap-1 text-[12px] text-ink-muted';
const TOUR_MS = 3600;

/**
 * PL-22: making a loop. The ring keeps its place: it shows the recipe under the pointer, the steps fly to their
 * places when one is chosen, and then it is the editor. The user's own loop starts empty.
 */
export function LoopBuilder({ workspaceId, onBack, onStarted }: { workspaceId: string; /** To the loops there are; null when there are none. */ onBack: (() => void) | null; onStarted: (run: LoopRun) => void }) {
  const [choices, setChoices] = useState<LoopChoices | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [saved, setSaved] = useState<LoopRecipe[]>([]);
  const [busy, setBusy] = useState(false);
  const { recipe, kind } = useLoopDraft(workspaceId);
  const { change } = useLoopDrafts.getState();
  const id = useId();

  useEffect(() => {
    let live = true;
    host.call('loops.choices', { workspaceId }).then(
      (c) => live && setChoices(c),
      (err: Error) => live && setFailed(err.message),
    );
    void savedRecipes().then((r) => live && setSaved(r), () => undefined);
    return () => {
      live = false;
    };
  }, [workspaceId]);

  const set = (over: Partial<LoopRecipe>) => change(workspaceId, (d) => (d.recipe ? { recipe: { ...d.recipe, ...over } } : {}));
  const designer = useDesigner(recipe?.steps ?? [], choices, (f) => change(workspaceId, (d) => (d.recipe ? { recipe: { ...d.recipe, steps: f(d.recipe.steps) } } : {})));

  const parsed = recipe ? LoopRecipeSchema.safeParse(recipe) : null;
  const problems = recipe && choices ? startProblems(recipe, choices) : [];
  const blocked = problems[0] ?? (parsed && !parsed.success ? (parsed.error.issues[0]?.message ?? 'Something is missing.') : null);

  const start = () =>
    void attempt(async () => {
      if (!parsed?.success) return;
      setBusy(true);
      try {
        const run = await host.call('loops.start', { workspaceId, recipe: parsed.data });
        change(workspaceId, () => ({ recipe: null, goal: '' }));
        onStarted(run);
      } finally {
        setBusy(false);
      }
    });

  if (!choices || !designer) return <div className="p-4">{failed ? <p className="m-0 text-ink">The CLIs could not be read: {failed}</p> : <Skeleton label="Reading your CLIs and checks" lines={5} />}</div>;

  return (
    <section aria-label="New loop" className="flex min-h-0 flex-1 flex-col">
      {recipe ? (
        <LoopColumns
          key="maker"
          ring={
            <>
              <RingRoom>{(scale) => <DesignerRing designer={designer} rounds={recipe.stop.rounds} scale={scale} />}</RingRoom>
              <DesignerAdd designer={designer} />
            </>
          }
          before={
            <motion.div variants={pageIn} initial="initial" animate="animate" className="flex flex-col gap-6">
              <div className="flex flex-col gap-3">
                <label className={label}>
                  Goal
                  <textarea autoFocus rows={3} maxLength={8000} className={cx(inputClass, 'py-2 text-[15px] [@container_(min-height:800px)]:min-h-[18cqh]')} placeholder={RECIPES.find((r) => r.id === kind)!.goal} value={recipe.goal} onChange={(e) => set({ goal: e.target.value })} />
                </label>
                <label className={label}>
                  Name
                  <input className={`${inputClass} min-h-9`} maxLength={100} value={recipe.name} onChange={(e) => set({ name: e.target.value })} />
                </label>
              </div>
              <Group title={designer.steps.length ? `Step ${designer.steps.findIndex((s) => s.id === designer.selected) + 1} of ${designer.steps.length}` : 'Steps'}>
                <DesignerStep designer={designer} />
              </Group>
            </motion.div>
          }
          after={
            <motion.div variants={pageIn} initial="initial" animate="animate" className="flex flex-col gap-6">
              <LoopSettings recipe={recipe} choices={choices} set={set} />
              <div className="flex flex-col gap-2 rounded-[var(--radius)] border border-line bg-surface-sunken/60 px-3 py-2 text-[13px]" data-testid="loop-plan">
                <p className="m-0 text-ink">{planWords(recipe)} The loop starts from your last commit; changes you have not committed are not in it.</p>
                {recipe.steps.length ? <Warnings list={recipeWarnings(recipe)} /> : null}
              </div>
            </motion.div>
          }
        />
      ) : (
        <Picker
          choices={choices}
          saved={saved}
          onPick={(r, k) => change(workspaceId, withRecipe(r, k))}
          onForget={(name) => void attempt(async () => setSaved(await forgetRecipe(name)))}
        />
      )}
      {recipe || onBack ? (
        <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-line bg-surface px-4 py-2.5">
          {onBack ? (
            <Button size="dense" variant="ghost" icon={<ArrowLeft className="size-4" aria-hidden="true" />} onClick={onBack}>
              Your loops
            </Button>
          ) : null}
          {recipe ? (
            <>
              <Button size="dense" variant="ghost" onClick={() => change(workspaceId, withoutRecipe)}>
                Other recipes
              </Button>
              <Button
                size="dense"
                variant="ghost"
                icon={<Bookmark className="size-4" aria-hidden="true" />}
                disabled={!recipe.name.trim() || !recipe.steps.length}
                onClick={() =>
                  void attempt(async () => {
                    setSaved(await saveRecipe(recipe));
                    useStore.getState().toast(`Saved "${recipe.name.trim()}" with the recipes, for every repository.`);
                  })
                }
              >
                Save as recipe
              </Button>
              <span id={`${id}-blocked`} className="min-w-0 flex-1 text-right text-[13px] text-ink" role="status">
                {blocked}
              </span>
              <Button variant="primary" icon={<Play className="size-4" aria-hidden="true" />} disabled={!!blocked} aria-describedby={`${id}-blocked`} busy={busy} onClick={start} data-testid="loop-start">
                Start loop
              </Button>
            </>
          ) : null}
        </footer>
      ) : null}
    </section>
  );
}

/** What keeps a loop from starting, the first thing first. */
function startProblems(recipe: LoopRecipe, choices: LoopChoices): string[] {
  const missing = clisOf(recipe)
    .flatMap((a) => choices.agents.filter((c) => c.agentId === a && c.reason))
    .map((c) => `${c.label} ${c.reason === 'not installed' ? 'is not installed' : c.reason}.`);
  const open = recipe.permissionProfile === 'autonomous' && !choices.sandboxAvailable;
  const cannot = open ? choices.agents.filter((a) => recipe.steps.some((s) => s.kind === 'work' && s.agents.some((x) => x.agentId === a.agentId)) && !a.fullAccess).map((a) => a.label) : [];
  return [
    ...(recipe.steps.length ? [] : ['Put a worker on the ring first.']),
    ...(recipe.goal.trim() ? [] : ['Say what the loop should reach.']),
    ...recipeProblems(recipe),
    ...missing,
    ...(cannot.length ? [`${cannot.join(' and ')} cannot run Autonomous without a sandbox.`] : []),
    ...(open && !recipe.fullAccess ? ['Confirm full access, or choose another permission.'] : []),
  ];
}

/** The recipes beside the ring that shows them. Until the user points at one, the ring goes through them by itself. */
function Picker({ choices, saved, onPick, onForget }: { choices: LoopChoices; saved: LoopRecipe[]; onPick: (r: LoopRecipe, kind: (typeof RECIPES)[number]['id']) => void; onForget: (name: string) => void }) {
  const all = useMemo(
    () => [...RECIPES.map((r) => ({ key: r.id as string, kind: r.id, title: r.title, line: r.line, own: false, recipe: buildRecipe(r.id, choices) })), ...saved.map((r) => ({ key: `saved:${r.name}`, kind: 'custom' as const, title: r.name, line: `${r.steps.map((s) => s.name).join(', ')} · ${clisOf(r).map(agentLabel).join(', ')}`, own: true, recipe: r }))],
    [choices, saved],
  );
  const [shown, setShown] = useState('custom');
  const [touring, setTouring] = useState(true);
  const still = useReducedMotion();
  const moving = useAnimations((a) => a.on) && !still;
  useEffect(() => {
    if (!touring || !moving) return;
    const t = setInterval(() => setShown((k) => RECIPES[(RECIPES.findIndex((r) => r.id === k) + 1) % RECIPES.length]!.id), TOUR_MS);
    return () => clearInterval(t);
  }, [touring, moving]);
  const at = all.find((r) => r.key === shown) ?? all[0]!;
  const show = (key: string) => {
    setTouring(false);
    setShown(key);
  };
  const rounds = at.recipe.stop.rounds;
  const row = (r: (typeof all)[number]) => (
    <li key={r.key} className="flex items-center gap-1" onPointerEnter={() => show(r.key)} onFocus={() => show(r.key)}>
      <button
        type="button"
        onClick={() => onPick(r.recipe, r.kind)}
        className={cx(
          'group flex min-w-0 flex-1 items-center gap-3 rounded-[var(--radius-card)] border px-3 text-left transition-[border-color,background-color] duration-[var(--motion)] ease-[var(--ease)]',
          r.kind === 'custom' && !r.own ? 'min-h-20 py-3' : 'min-h-15 py-2',
          '@min-[1400px]:min-h-[clamp(5rem,14cqh,10rem)] @min-[1400px]:gap-4 @min-[1400px]:px-4',
          r.key === at.key ? 'border-accent/70 bg-accent-tint/70' : 'border-line bg-surface hover:bg-surface-raised',
        )}
      >
        <MiniRing steps={r.recipe.steps.length} live={r.key === at.key && moving} className="[@container_(min-width:1400px)_and_(min-height:800px)]:size-14" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className={cx('truncate font-semibold text-ink', r.kind === 'custom' && !r.own ? 'text-[16px]' : 'text-[14px]')}>{r.title}</span>
          <span className="text-[13px] text-ink-muted">{r.line}</span>
        </span>
        <ChevronRight className="size-4 shrink-0 text-ink-muted transition-transform duration-[var(--motion)] ease-[var(--ease)] group-hover:translate-x-0.5" aria-hidden="true" />
      </button>
      {r.own ? <Button size="icon" variant="ghost" aria-label={`Delete the recipe ${r.title}`} icon={<Trash2 className="size-4" aria-hidden="true" />} onClick={() => onForget(r.title)} /> : null}
    </li>
  );
  // Half of them on each side of the ring in a wide window; one list under the other in a smaller one.
  const half = Math.ceil(all.length / 2);
  const side = (part: typeof all, label: boolean) => (
    <>
      {part.some((r) => !r.own) ? <ul className="m-0 flex list-none flex-col gap-2 p-0">{part.filter((r) => !r.own).map(row)}</ul> : null}
      {part.some((r) => r.own) ? (
        <>
          {label ? <SectionLabel>Yours</SectionLabel> : null}
          <ul className="m-0 flex list-none flex-col gap-2 p-0">{part.filter((r) => r.own).map(row)}</ul>
        </>
      ) : null}
    </>
  );
  const intro = (className: string) => (
    <div className={cx('flex-col gap-1', className)}>
      <h2 className="m-0 text-[18px] font-semibold text-ink">Build a loop, or start from a recipe</h2>
      <p className="m-0 text-balance text-ink-muted">An agent works, something checks the result, and what was wrong goes into the next round. ADE runs the checks, keeps every round, and stops to ask you at a limit or when nothing moves.</p>
    </div>
  );
  return (
    <LoopColumns
      key="picker"
      centred
      ring={
        <>
          {intro('hidden max-w-xl shrink-0 pt-2 text-center @min-[1400px]:flex')}
          <RingRoom>
            {(scale) => (
              <LoopRing
                scale={scale}
                testId="loop-ring"
                nodes={recipeNodes(at.recipe.steps)}
                mode="idle"
                core={
                  at.recipe.steps.length ? (
                    <>
                      <span className="text-[12px] text-ink-muted">Up to</span>
                      <span className="text-[34px] leading-9 font-semibold text-ink tabular-nums">
                        <Rolling value={rounds} />
                      </span>
                      <span className="text-[12px] text-ink-muted">rounds</span>
                    </>
                  ) : (
                    <span className="px-3 text-[13px] font-semibold text-ink">Yours to build</span>
                  )
                }
              />
            )}
          </RingRoom>
          <div className="relative h-10 w-full shrink-0 text-center">
            <AnimatePresence mode="wait" initial={false}>
              <motion.p key={at.key} variants={pageIn} initial="initial" animate="animate" exit={{ opacity: 0 }} className="m-0 text-[14px] font-semibold text-ink @min-[1400px]:text-[16px]">
                {at.title}
              </motion.p>
            </AnimatePresence>
          </div>
        </>
      }
      before={
        <>
          {intro('flex @min-[1400px]:hidden')}
          {side(all.slice(0, half), true)}
        </>
      }
      after={<div className="flex flex-col gap-4 @max-[1400px]:-mt-4">{side(all.slice(half), !all.slice(0, half).some((r) => r.own))}</div>}
    />
  );
}
