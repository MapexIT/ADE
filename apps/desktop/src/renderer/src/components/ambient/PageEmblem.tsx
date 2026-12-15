import { useReducedMotion } from 'motion/react';
import type { ReactNode } from 'react';
import { useAnimations } from '../../lib/animations.ts';
import type { Tab } from '../../lib/store.ts';
import { EMBLEMS } from './emblems.ts';
import { SceneCanvas } from './SceneCanvas.tsx';

/**
 * PL-17: the page's own small animation, beside its title. The page's plain icon takes its place when animations are
 * off or the system asks for less motion. Decoration only: the title says which page it is.
 */
export function PageEmblem({ tab, icon }: { tab: Tab; icon?: ReactNode }) {
  const on = useAnimations((a) => a.on);
  const still = useReducedMotion();
  if (!on || still) return icon ?? null;
  return (
    <span aria-hidden="true" className="relative -my-px block h-10 w-16 shrink-0 overflow-hidden rounded-md border border-line bg-surface-sunken">
      <SceneCanvas scene={EMBLEMS[tab]} testId="page-emblem" />
    </span>
  );
}
