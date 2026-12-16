import { useReducedMotion } from 'motion/react';
import { useMemo } from 'react';
import { useAnimations } from '../../lib/animations.ts';
import { phaseAtWork } from '../../lib/at-work.ts';
import { useStore } from '../../lib/store.ts';
import { doing, minds, type Doing } from './minds.ts';
import { SceneCanvas } from './SceneCanvas.tsx';

export function useMindsShown() {
  const on = useAnimations((a) => a.on);
  return !useReducedMotion() && on;
}

/**
 * PL-17: the Sessions page's animation, at the foot of its list. One mind at rest when no agent works, and one for each
 * agent at work, which shows whether it thinks, writes or uses a tool. The line under it gives the number in words.
 */
export function SessionMinds() {
  const key = useStore((s) =>
    Object.values(s.sessions)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .flatMap((x) => phaseAtWork(s, x) ?? [])
      .map(doing)
      .join(),
  );
  const agents = useMemo(() => (key ? (key.split(',') as Doing[]) : []), [key]);
  const scene = useMemo(() => minds(agents), [agents]);
  return (
    <div data-testid="session-minds" data-minds={agents.length} className="flex h-28 shrink-0 flex-col border-t border-line bg-surface-sunken">
      <div className="relative min-h-0 flex-1">
        <SceneCanvas scene={scene} testId="page-emblem" />
      </div>
      <p className="m-0 pb-2 text-center text-[12px] text-ink-muted">{agents.length ? `At work: ${agents.length}` : 'At rest'}</p>
    </div>
  );
}
