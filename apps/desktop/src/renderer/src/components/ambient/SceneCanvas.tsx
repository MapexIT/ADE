import { cx } from '@ade/ui';
import { useEffect, useRef } from 'react';
import { makePen, type Scene } from './pen.ts';

/** 30 frames a second is smooth at these speeds and half the work. */
const FRAME_MS = 1000 / 30 - 2;
/** A large canvas of soft shapes needs no more pixels than this, whatever the screen has. A small one is drawn sharp. */
const MAX_SCALE = 1.5;
const SMALL = 400;
const STILL = '(prefers-reduced-motion: reduce)';

/**
 * Plays a scene over its container for as long as it is mounted. Clicks go through it and a screen reader does not see
 * it. It draws nothing under reduced motion, and no frames while the window or the container is hidden.
 */
export function SceneCanvas({ scene, testId, className, width, smooth = false }: { scene: Scene; testId: string; className?: string; /** The width the scene is drawn for; it is scaled to the canvas. Without it, the scene gets the real size. */ width?: number; /** Every frame of the screen, for lights that move fast. */ smooth?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  // Read on every frame, so a scene can change without a new canvas or a jump.
  const playing = useRef(scene);
  useEffect(() => {
    playing.current = scene;
  }, [scene]);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    // From the root: a canvas in a hidden panel is not in the document, and has no styles of its own there.
    const style = getComputedStyle(document.documentElement);
    const pen = makePen(ctx, { soft: style.getPropertyValue('--accent').trim(), ink: style.getPropertyValue('--ink').trim() });
    const still = window.matchMedia(STILL);
    const size = () => {
      const zoom = width ? canvas.clientWidth / width : 1;
      pen.w = canvas.clientWidth / (zoom || 1);
      pen.h = canvas.clientHeight / (zoom || 1);
      const screen = window.devicePixelRatio || 1;
      const scale = canvas.clientWidth <= SMALL ? Math.max(2, screen) : Math.min(MAX_SCALE, screen);
      canvas.width = Math.round(canvas.clientWidth * scale);
      canvas.height = Math.round(canvas.clientHeight * scale);
      ctx.setTransform(scale * zoom, 0, 0, scale * zoom, 0, 0);
    };
    let frame = 0;
    let last = 0;
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      if ((!smooth && now - last < FRAME_MS) || !pen.w || !pen.h) return;
      last = now;
      pen.t = now / 1000;
      ctx.clearRect(0, 0, pen.w, pen.h);
      playing.current(pen);
    };
    const start = () => {
      cancelAnimationFrame(frame);
      canvas.dataset.moving = String(!still.matches);
      if (still.matches) ctx.clearRect(0, 0, pen.w, pen.h);
      else frame = requestAnimationFrame(tick);
    };
    size();
    start();
    const observer = new ResizeObserver(size);
    observer.observe(canvas);
    still.addEventListener('change', start);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      still.removeEventListener('change', start);
    };
  }, [width, smooth]);
  return <canvas ref={ref} aria-hidden="true" data-testid={testId} className={cx('ade-fade-in pointer-events-none absolute inset-0 size-full', className)} />;
}
