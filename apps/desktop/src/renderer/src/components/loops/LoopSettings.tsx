import { LOOP_LIMITS, type LoopChoices, type LoopRecipe } from '@ade/contracts';
import { cx } from '@ade/ui';
import { useId, type ReactNode } from 'react';
import { inputClass } from '../Modal.tsx';
import { NumberInput } from './NumberInput.tsx';

const field = `${inputClass} min-h-9`;
const label = 'flex flex-col gap-1 text-[12px] text-ink-muted';

function NumberField({ label: text, optional, ...rest }: { label: string; value: number | null; min: number; max: number; onChange: (n: number | null) => void; optional?: boolean; whole?: boolean }) {
  return (
    <label className={cx(label, 'min-w-0 justify-end')}>
      {text}
      <NumberInput label={text} optional={optional} placeholder={optional ? 'No limit' : undefined} {...rest} />
    </label>
  );
}

export const Group = ({ title, children }: { title: string; children: ReactNode }) => (
  <fieldset className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0 @container/settings">
    <legend className="mb-2 text-[13px] font-semibold text-ink">{title}</legend>
    {children}
  </fieldset>
);

/** PL-22: when a loop stops and asks, and what its agents may do. */
export function LoopSettings({ recipe, choices, set }: { recipe: LoopRecipe; choices: LoopChoices; set: (over: Partial<LoopRecipe>) => void }) {
  const id = useId();
  const setStop = (over: Partial<LoopRecipe['stop']>) => set({ stop: { ...recipe.stop, ...over } });
  return (
    <>
      <Group title="When to stop and ask">
        <div className="grid grid-cols-2 gap-3 @min-[440px]/settings:grid-cols-3">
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
        <label className={label}>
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
          <textarea rows={3} className={`${inputClass} font-mono [@container_(min-height:800px)]:min-h-[14cqh]`} spellCheck={false} value={recipe.protect.join('\n')} onChange={(e) => set({ protect: e.target.value.split('\n').slice(0, LOOP_LIMITS.protect) })} onBlur={() => set({ protect: recipe.protect.map((p) => p.trim()).filter(Boolean) })} />
          <span>ADE puts these back before the checks run, so no agent can pass by changing a test. New files are allowed.</span>
        </label>
        <label className="flex min-h-6 items-center gap-2 text-[13px]">
          <input type="checkbox" className="size-4 accent-[var(--accent)]" disabled={recipe.keep !== 'better' && !recipe.steps.some((s) => s.kind === 'check' && s.metric)} checked={recipe.keep === 'better'} onChange={(e) => set({ keep: e.target.checked ? 'better' : 'always' })} />
          Take a round back when it does not improve the number
        </label>
        <label className="flex min-h-6 items-center gap-2 text-[13px]">
          <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={recipe.lessons} onChange={(e) => set({ lessons: e.target.checked })} />
          Tell the agents the lessons that apply here
        </label>
      </Group>
    </>
  );
}
