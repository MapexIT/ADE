import { AGENT_LABELS, SentinelSettings as Schema, type AgentId, type SentinelSettings } from '@ade/contracts';
import { SectionLabel } from '@ade/ui';
import { useEffect } from 'react';
import { useStore } from '../../lib/store.ts';
import { inputClass } from '../Modal.tsx';

export interface SentinelDraft extends SentinelSettings {
  /** PL-18 */
  alwaysOn: boolean;
}

/** Reads the stored values; anything that does not fit becomes the default (Claude Code, comments on, always on off). */
export function readSentinelDraft(value: unknown, alwaysOn: unknown): SentinelDraft {
  const parsed = Schema.safeParse(value ?? {});
  return { ...(parsed.success ? parsed.data : Schema.parse({})), alwaysOn: alwaysOn === true };
}

const PROFILES: { value: SentinelSettings['permissionProfile']; label: string }[] = [
  { value: 'auto-edit', label: 'Edit files in its worktree, ask for everything else' },
  { value: 'ask', label: 'Ask before every edit and command' },
  { value: 'read-only', label: 'Read only: answer, but change nothing' },
];

/** CO-17 and PL-18: Settings, Sentinel. Saved with the dialog's Save button. */
export function SentinelSettingsSection({ value, onChange }: { value: SentinelDraft; onChange: (next: SentinelDraft) => void }) {
  const agents = useStore((s) => s.agents);
  const section = useStore((s) => s.settingsSection);
  const set = useStore((s) => s.set);
  // Opened from the Sentinel page: start here.
  useEffect(() => {
    if (section !== 'sentinel') return;
    const part = document.getElementById('settings-sentinel');
    part?.scrollIntoView({ block: 'start' });
    part?.focus({ preventScroll: true });
    set({ settingsSection: null });
  }, [section, set]);
  // The chosen CLI stays in the list when it is not installed (any more), and says so.
  const choices = agents.filter((a) => a.health !== 'not-installed' || a.id === value.agentId);
  const listed = choices.some((a) => a.id === value.agentId) ? choices : [{ id: value.agentId, label: AGENT_LABELS[value.agentId], health: 'ready' as const }, ...choices];
  return (
    <section className="flex flex-col gap-3">
      <SectionLabel>Sentinel</SectionLabel>
      <label htmlFor="set-sentinel-agent" className="flex flex-col gap-1.5">
        CLI for new sessions
        <select id="set-sentinel-agent" value={value.agentId} onChange={(e) => onChange({ ...value, agentId: e.target.value as AgentId })} className={inputClass}>
          {listed.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}
              {a.health === 'not-installed' ? ' (not installed)' : ''}
            </option>
          ))}
        </select>
      </label>
      <label htmlFor="set-sentinel-profile" className="flex flex-col gap-1.5">
        What it may do without asking
        <select id="set-sentinel-profile" value={value.permissionProfile} onChange={(e) => onChange({ ...value, permissionProfile: e.target.value as SentinelSettings['permissionProfile'] })} className={inputClass}>
          {PROFILES.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label}
            </option>
          ))}
        </select>
        <span className="text-[12px] text-ink-muted">A question it has waits in Needs you. Pushing to a pull request and landing are always your buttons.</span>
      </label>
      <label className="flex min-h-11 items-start gap-2">
        <input type="checkbox" checked={value.comments} onChange={(e) => onChange({ ...value, comments: e.target.checked })} className="mt-1 size-5 accent-[var(--accent)]" />
        <span>
          Comment on watched items
          <span className="block text-[12px] text-ink-muted">When people on the item should get an answer, ADE posts it from your account and signs it: (Created by @you + ADE Sentinel + the CLI).</span>
        </span>
      </label>
      <label className="flex min-h-11 items-start gap-2">
        <input type="checkbox" checked={value.alwaysOn} onChange={(e) => onChange({ ...value, alwaysOn: e.target.checked })} className="mt-1 size-5 accent-[var(--accent)]" />
        <span>
          Always on
          <span className="block text-[12px] text-ink-muted">Closing the window only hides it, and leaves the taskbar too. ADE keeps running behind its icon in the system tray, under the up arrow on Windows; open or quit it from there.</span>
        </span>
      </label>
    </section>
  );
}
