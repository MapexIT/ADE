/** PL-18: Settings > General. Saved with the dialog's Save button. */
export function AlwaysOnSetting({ value, onChange }: { value: boolean; onChange: (next: boolean) => void }) {
  return (
    <label className="flex min-h-11 items-start gap-2">
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} className="mt-1 size-5 accent-[var(--accent)]" />
      <span>
        Always on
        <span className="block text-[12px] text-ink-muted">Closing the window only hides it, and leaves the taskbar too. ADE keeps running behind its icon in the system tray, under the up arrow on Windows; open or quit it from there.</span>
      </span>
    </label>
  );
}
