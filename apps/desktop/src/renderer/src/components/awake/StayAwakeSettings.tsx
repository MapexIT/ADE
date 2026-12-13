import { StayAwakeSettings as Schema, type StayAwakeMode, type StayAwakeSettings } from '@ade/contracts';
import { SectionLabel } from '@ade/ui';

const OPTIONS: { value: StayAwakeMode; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'working', label: 'While working' },
  { value: 'working-or-waiting', label: 'While working or waiting for you' },
];

export const defaultStayAwake = (): StayAwakeSettings => Schema.parse({});

/** Reads a stored value, falling back to the default (While working, also on battery). */
export function parseStayAwake(value: unknown): StayAwakeSettings {
  const parsed = Schema.safeParse(value ?? {});
  return parsed.success ? parsed.data : defaultStayAwake();
}

/** PL-16: Settings > General. Saved with the dialog's Save button. */
export function StayAwakeSettingsSection({ value, onChange }: { value: StayAwakeSettings; onChange: (next: StayAwakeSettings) => void }) {
  return (
    <section className="flex flex-col gap-3">
      <SectionLabel>General</SectionLabel>
      <fieldset className="m-0 flex flex-col gap-1 border-0 p-0" aria-describedby="set-awake-hint">
        <legend className="mb-1 p-0">Keep this computer awake while agents work</legend>
        {OPTIONS.map((o) => (
          <label key={o.value} className="flex min-h-9 items-center gap-2">
            <input type="radio" name="set-awake-mode" value={o.value} checked={value.mode === o.value} onChange={() => onChange({ ...value, mode: o.value })} className="size-4 accent-[var(--accent)]" />
            {o.label}
          </label>
        ))}
        <span id="set-awake-hint" className="block text-[12px] text-ink-muted">
          Working means starting, working or queued. Closing the lid may still put this computer to sleep. The display can still turn off.
        </span>
      </fieldset>
      <label className="flex min-h-11 items-start gap-2">
        <input
          type="checkbox"
          checked={value.notOnBattery}
          disabled={value.mode === 'off'}
          onChange={(e) => onChange({ ...value, notOnBattery: e.target.checked })}
          className="mt-1 size-5 accent-[var(--accent)]"
        />
        <span>
          Not on battery
          <span className="block text-[12px] text-ink-muted">Let the computer sleep as usual while it runs on battery. ADE tells you once when it lets go for this reason.</span>
        </span>
      </label>
    </section>
  );
}
