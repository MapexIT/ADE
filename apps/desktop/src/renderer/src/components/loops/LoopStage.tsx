import { cx } from '@ade/ui';
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ringScale } from '../../lib/loop-ring.ts';

/** The inner size of an element and the height of the window, kept up to date. */
export function useBox<T extends HTMLElement>(): [RefObject<T | null>, { w: number; h: number; window: number }] {
  const ref = useRef<T>(null);
  const [box, setBox] = useState({ w: 0, h: 0, window: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const next = { w: el.clientWidth, h: el.clientHeight, window: window.innerHeight };
      setBox((b) => (b.w === next.w && b.h === next.h && b.window === next.window ? b : next));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      watch.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);
  return [ref, box];
}

/** Gives the ring all the room its column has left. */
export function RingRoom({ children }: { children: (scale: number) => ReactNode }) {
  const [ref, box] = useBox<HTMLDivElement>();
  return (
    <div ref={ref} className="flex min-h-[405px] w-full flex-1 items-center justify-center">
      {children(ringScale(box.w, box.h))}
    </div>
  );
}

/**
 * PL-22: the ring with what belongs to it. A wide window has the ring in the middle and an equal column on each side; a
 * smaller one keeps the ring in place on the left and stacks the columns on the right.
 */
export function LoopColumns({ before, ring, after, centred = false }: { before: ReactNode; ring: ReactNode; after: ReactNode; /** Short columns stand in the middle of a wide window. */ centred?: boolean }) {
  const side = (content: ReactNode, place: string, inner: string) => (
    <div className={cx('min-w-0 @min-[1400px]:row-span-1 @min-[1400px]:row-start-1 @min-[1400px]:flex @min-[1400px]:h-full @min-[1400px]:flex-col @min-[1400px]:overflow-y-auto', place)}>
      <div className={cx('mx-auto flex w-full max-w-3xl flex-col gap-6 px-5', inner, centred && '@min-[1400px]:my-auto')}>{content}</div>
    </div>
  );
  return (
    <div className="@container-size min-h-0 flex-1">
      <div className="grid h-full grid-cols-[minmax(492px,5fr)_minmax(0,6fr)] grid-rows-[auto_1fr] overflow-y-auto @min-[1400px]:grid-cols-[minmax(0,1fr)_minmax(492px,1.25fr)_minmax(0,1fr)] @min-[1400px]:grid-rows-[minmax(0,1fr)] @min-[1400px]:overflow-hidden">
        {side(before, 'col-start-2 row-start-1 @min-[1400px]:col-start-1', 'pt-5 pb-6 @min-[1400px]:pb-5')}
        <div className="ade-loop-stage sticky top-0 col-start-1 row-span-2 row-start-1 flex h-[100cqh] flex-col items-center gap-3 overflow-x-hidden overflow-y-auto border-r border-line px-2 py-4 @min-[1400px]:static @min-[1400px]:col-start-2 @min-[1400px]:row-span-1 @min-[1400px]:border-l">{ring}</div>
        {side(after, 'col-start-2 row-start-2 @min-[1400px]:col-start-3', 'pb-5 @min-[1400px]:pt-5')}
      </div>
    </div>
  );
}
