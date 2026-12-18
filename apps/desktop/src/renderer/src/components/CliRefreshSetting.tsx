import { CLI_STATUS_REFRESH_CHOICES } from '@ade/contracts';
import { Field, inputClass } from './Modal.tsx';
import { everyText } from '../lib/cli-page.ts';

/** ST-09: Settings > General, how often the CLIs page refreshes while it is open. Saved with the dialog's Save button. */
export function CliRefreshSetting({ value, onChange }: { value: number; onChange: (next: number) => void }) {
  // A stored value that is not one of the choices still shows as itself.
  const choices = (CLI_STATUS_REFRESH_CHOICES as readonly number[]).includes(value) ? CLI_STATUS_REFRESH_CHOICES : [...CLI_STATUS_REFRESH_CHOICES, value].sort((a, b) => a - b);
  return (
    <Field
      label="Refresh the CLIs page"
      htmlFor="set-cli-refresh"
      hint="While the CLIs page is open and ADE has focus, it refreshes each CLI's usage this often, and asks Codex and Claude Code for their plan limits. Nothing is asked while the page is closed or ADE is in the background."
    >
      <select id="set-cli-refresh" value={value} onChange={(e) => onChange(Number(e.target.value))} className={inputClass}>
        {choices.map((n) => (
          <option key={n} value={n}>
            {everyText(n)}
          </option>
        ))}
      </select>
    </Field>
  );
}
