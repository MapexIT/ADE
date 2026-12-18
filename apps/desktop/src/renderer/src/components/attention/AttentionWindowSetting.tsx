import { ATTENTION_WINDOW_CHOICES } from '@ade/contracts';
import { attentionChoiceLabel } from '../../lib/attention-words.ts';
import { Field, inputClass } from '../Modal.tsx';

/** AP-17: Settings > General, attention windows. Saved with the dialog's Save button. */
export function AttentionWindowSetting({ value, onChange }: { value: number; onChange: (next: number) => void }) {
  return (
    <Field
      label="Attention windows"
      htmlFor="set-attention-window"
      hint="Hold notifications that do not need you right away (finished sessions, pull request and review updates, notices, Sentinel) and deliver them together as one summary on the clock, for example at :00 and :30. Approvals, questions, failures and anything that stops an agent still come at once. Separate from muting."
    >
      <select id="set-attention-window" value={value} onChange={(e) => onChange(Number(e.target.value))} className={inputClass}>
        {ATTENTION_WINDOW_CHOICES.map((m) => (
          <option key={m} value={m}>
            {attentionChoiceLabel(m)}
          </option>
        ))}
      </select>
    </Field>
  );
}
