import { GITHUB_CHECK_CHOICES } from '@ade/contracts';
import { Field, inputClass } from './Modal.tsx';

/** AP-16: Settings > General, how often ADE checks GitHub. Saved with the dialog's Save button. */
export function GitHubCheckSetting({ value, onChange }: { value: number; onChange: (next: number) => void }) {
  // A stored value that is not one of the choices still shows as itself.
  const choices = (GITHUB_CHECK_CHOICES as readonly number[]).includes(value) ? GITHUB_CHECK_CHOICES : [...GITHUB_CHECK_CHOICES, value].sort((a, b) => a - b);
  return (
    <Field
      label="Check GitHub for pull request updates"
      htmlFor="set-github-check"
      hint="How often ADE asks GitHub for review requests, new reviews on your pull requests, and your pull requests being merged, closed or having their checks fail or pass. Each change is a notification. Shorter is closer to live and uses more of your GitHub request allowance."
    >
      <select id="set-github-check" value={value} onChange={(e) => onChange(Number(e.target.value))} className={inputClass}>
        {choices.map((m) => (
          <option key={m} value={m}>
            {m === 1 ? 'Every minute' : `Every ${m} minutes`}
          </option>
        ))}
      </select>
    </Field>
  );
}
