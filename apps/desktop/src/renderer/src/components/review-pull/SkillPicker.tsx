import { SearchX } from 'lucide-react';
import type { ReviewChoice } from '@ade/session-core';
import { Button, cx, Waiting } from '@ade/ui';
import { useState } from 'react';
import { NO_SKILL } from '../../lib/review-pull.ts';

function Row({ value, name, source, description, chosen, onChoose }: { value: string; name: string; source: string; description: string; chosen: boolean; onChoose: () => void }) {
  return (
    <label className={cx('flex min-h-11 items-start gap-2 rounded-[var(--radius)] border px-3 py-2', chosen ? 'border-accent bg-accent-tint' : 'border-line')}>
      <input type="radio" name="review-skill" value={value} checked={chosen} onChange={onChoose} className="mt-0.5 size-4 shrink-0 accent-[var(--accent)]" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-semibold break-words">{name}</span>
        <span className="text-[12px] text-ink-muted">{source}</span>
        {description ? <span className="line-clamp-2 text-[12px] text-ink-muted">{description}</span> : null}
      </span>
    </label>
  );
}

/**
 * AP-14: which skill reviews the pull request. Only what the chosen agent can use is listed; when none of it reviews
 * code the list says so, and points to Skills. "No skill" is always the user's own choice.
 */
export function SkillPicker({ agent, choices, chosen, onChoose, onOpenSkills }: { agent: string; choices: ReviewChoice[] | null; chosen: string | null; onChoose: (key: string) => void; onOpenSkills: () => void }) {
  const [all, setAll] = useState(false);
  const reviews = choices?.filter((c) => c.review) ?? [];
  const others = choices?.filter((c) => !c.review) ?? [];
  // A chosen skill stays listed even when it does not read as a review skill.
  const shown = [...reviews, ...others.filter((c) => all || c.key === chosen)];
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0">
      <legend className="mb-1.5 text-[12px] font-semibold text-ink-muted">Review skill</legend>
      {choices === null ? <Waiting>Looking for skills…</Waiting> : null}
      {choices && !reviews.length ? (
        <div role="status" data-testid="no-review-skill" className="flex items-start gap-2 rounded-[var(--radius)] border border-attention-line bg-attention-tint p-3">
          <SearchX className="mt-0.5 size-4 shrink-0 text-attention" aria-hidden="true" />
          <div className="flex min-w-0 flex-1 flex-col items-start gap-2">
            <span>
              <span className="font-semibold">No review skill for {agent}.</span> ADE looked in this repository, your library and the folders {agent} reads.
            </span>
            <Button size="dense" onClick={onOpenSkills}>
              Open Skills to add one
            </Button>
          </div>
        </div>
      ) : null}
      {choices ? (
        <div className="flex max-h-72 flex-col gap-1.5 overflow-auto">
          {shown.map((c) => (
            <Row key={c.key} value={c.key} name={c.name} source={c.source} description={c.description} chosen={chosen === c.key} onChoose={() => onChoose(c.key)} />
          ))}
          <Row value={NO_SKILL} name="No skill" source="Asks for a review in plain words" description="" chosen={chosen === NO_SKILL} onChoose={() => onChoose(NO_SKILL)} />
        </div>
      ) : null}
      {others.length ? (
        <label className="flex min-h-9 items-center gap-2 text-[12px] text-ink-muted">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} className="size-4 accent-[var(--accent)]" />
          Show every skill ({others.length} more)
        </label>
      ) : null}
    </fieldset>
  );
}
