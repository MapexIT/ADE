import type { Session } from '@ade/contracts';
import { isBusy } from '@ade/session-core';
import { useAnimations } from '../../lib/animations.ts';
import { useStore } from '../../lib/store.ts';
import { SceneCanvas } from './SceneCanvas.tsx';
import { SCENES, working } from './scenes.ts';

/** PL-17: the open page's own moving background, faint enough to read through. Decoration only. */
export function PageAmbient() {
  const tab = useStore((s) => s.tab);
  const on = useAnimations((a) => a.on);
  return on ? <SceneCanvas key={tab} scene={SCENES[tab]} testId="page-ambient" className="z-10 opacity-55" /> : null;
}

/**
 * WA-20: light round the session while its agent works, on top of the page's background. The state badge and the Now
 * strip say the same in words. It stops while the agent waits for the user, because then nothing works.
 */
export function WorkingLight({ session }: { session: Session }) {
  const on = useAnimations((a) => a.on);
  const busy = useStore((s) => {
    const phase = s.activity[session.id]?.phase;
    return (session.state === 'working' && !!phase && isBusy(phase)) || !!s.views[session.id]?.reasoningRunId;
  });
  return on && busy ? <SceneCanvas scene={working} testId="working-light" className="z-10 opacity-90" /> : null;
}
