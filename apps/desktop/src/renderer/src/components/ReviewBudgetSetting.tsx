import { MAX_REVIEW_BUDGET_MINUTES, MIN_REVIEW_BUDGET_MINUTES, type ReviewBudgetMode } from '@ade/contracts';
import { SectionLabel } from '@ade/ui';
import { Field, inputClass } from './Modal.tsx';

/** What the minutes field holds while typed: checked against the schema on Save. */
export interface ReviewBudgetDraft {
  mode: ReviewBudgetMode;
  minutes: string;
}

const MODES: { id: ReviewBudgetMode; label: string; hint: string }[] = [
  { id: 'off', label: 'Off', hint: 'The Sessions page still says how much review is waiting.' },
  { id: 'warn', label: 'Warn', hint: 'The Sessions page says when the review waiting is over the budget.' },
  {
    id: 'hold',
    label: 'Hold new sessions',
    hint: 'Over the budget, a new session you start waits as Queued until the review is within the budget again, or you press Start anyway. Messages to a session, workflow runs and Sentinel never wait.',
  },
];

/** PL-21: Settings > Agent limits, the review budget. One for every workspace; saved with the dialog's Save button. */
export function ReviewBudgetSetting({ value, onChange }: { value: ReviewBudgetDraft; onChange: (next: ReviewBudgetDraft) => void }) {
  return (
    <section aria-label="Review budget" className="flex flex-col gap-3">
      <SectionLabel>Review budget</SectionLabel>
      <p className="m-0 text-[12px] text-ink-muted">
        How much review you let wait, in minutes: the changed lines of finished sessions you have not marked reviewed, read at your own rate. ADE learns
        the rate on this computer from the time you spend on Review and the lines you mark reviewed; nothing leaves the computer.
      </p>
      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="mb-1 p-0 text-[13px] font-semibold">When the review waiting is over the budget</legend>
        {MODES.map((m) => (
          <label key={m.id} className="flex min-h-11 items-start gap-2">
            <input
              type="radio"
              name="review-budget-mode"
              value={m.id}
              checked={value.mode === m.id}
              onChange={() => onChange({ ...value, mode: m.id })}
              data-testid={`review-budget-mode-${m.id}`}
              className="mt-1 size-5 accent-[var(--accent)]"
            />
            <span>
              {m.label}
              <span className="block text-[12px] text-ink-muted">{m.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <Field label="Review budget (minutes)" htmlFor="set-review-budget" hint={`From ${MIN_REVIEW_BUDGET_MINUTES} to ${MAX_REVIEW_BUDGET_MINUTES}. Applies to each workspace on its own.`}>
        <input
          id="set-review-budget"
          type="number"
          min={MIN_REVIEW_BUDGET_MINUTES}
          max={MAX_REVIEW_BUDGET_MINUTES}
          step={1}
          value={value.minutes}
          onChange={(e) => onChange({ ...value, minutes: e.target.value })}
          className={inputClass}
        />
      </Field>
    </section>
  );
}
