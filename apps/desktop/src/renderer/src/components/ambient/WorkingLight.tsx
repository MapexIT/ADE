import type { Session } from '@ade/contracts';
import { useAnimations } from '../../lib/animations.ts';
import { phaseAtWork } from '../../lib/at-work.ts';
import { useStore } from '../../lib/store.ts';
import { SceneCanvas } from './SceneCanvas.tsx';
import { working } from './working.ts';

/**
 * WA-20: light round the session while its agent works. The state badge and the Now strip say the same in words. It
 * stops while the agent waits for the user, because then nothing works.
 */
export function WorkingLight({ session }: { session: Session }) {
  const on = useAnimations((a) => a.on);
  const busy = useStore((s) => phaseAtWork(s, session) !== null);
  return on && busy ? <SceneCanvas scene={working} testId="working-light" className="z-10 opacity-90" /> : null;
}
