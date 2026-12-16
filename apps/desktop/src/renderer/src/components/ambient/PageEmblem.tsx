import { cx } from '@ade/ui';
import { useReducedMotion } from 'motion/react';
import type { ReactNode } from 'react';
import { useAnimations } from '../../lib/animations.ts';
import { EMBLEM, EMBLEMS, type EmblemTab } from './emblems.ts';
import { SceneCanvas } from './SceneCanvas.tsx';

/**
 * PL-17: the page's own small animation. Each page has it in a different place, next to what it is about. `large` is for
 * the foot of a side column, where there is room. `icon` takes its place when animations are off or the system asks for
 * less motion. Decoration only: clicks go through it and nothing is said by it alone.
 */
export function PageEmblem({ tab, icon, large, framed, className }: { tab: EmblemTab; icon?: ReactNode; large?: boolean; framed?: boolean; className?: string }) {
  const on = useAnimations((a) => a.on);
  const still = useReducedMotion();
  if (!on || still) return icon ?? null;
  return (
    <span
      aria-hidden="true"
      className={cx(
        // 1 px out on both sides, so it never makes a 56 px bar taller.
        'pointer-events-none relative -my-px block shrink-0 overflow-hidden',
        large ? 'h-[70px] w-28' : 'h-10 w-16',
        framed && 'rounded-md border border-line bg-surface-sunken',
        className,
      )}
    >
      <SceneCanvas scene={EMBLEMS[tab]} testId="page-emblem" width={EMBLEM.w} />
    </span>
  );
}
