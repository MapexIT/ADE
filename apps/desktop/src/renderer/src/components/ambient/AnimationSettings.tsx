import { SectionLabel } from '@ade/ui';
import { useAnimations } from '../../lib/animations.ts';
import { Switch } from '../Switch.tsx';

/** PL-17: one switch for every lasting animation. It applies at once, so its effect shows behind the dialog. */
export function AnimationSettings() {
  const { on, set } = useAnimations();
  return (
    <section aria-label="Animations" className="mt-3 flex flex-col gap-2">
      <SectionLabel>Animations</SectionLabel>
      <div className="flex items-center justify-between gap-4">
        <label htmlFor="settings-animations">Page animations</label>
        <Switch id="settings-animations" checked={on} onCheckedChange={set} aria-describedby="settings-animations-hint" />
      </div>
      <p id="settings-animations-hint" className="m-0 text-[12px] text-ink-muted">
        The small animation beside every page title, the lights on the Git graph, and the light around a session while its agent works. All on or all off, at once. They stay still when your system asks for less motion.
      </p>
    </section>
  );
}
