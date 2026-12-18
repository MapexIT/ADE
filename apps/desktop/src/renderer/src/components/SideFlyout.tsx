import { motion, useReducedMotion } from 'motion/react';
import type { ReactNode, Ref } from 'react';
import { panelWidth } from '../lib/peek.ts';
import { useWindowWidth } from '../lib/window-width.ts';
import { peekMotion } from './peek/motion.ts';

/**
 * The flyout on the right, over the page: Peek (PL-09) and the Sentinel's activity (CO-17). Below the top bar, not
 * modal, focusable itself. Put it in an `AnimatePresence`, so it slides out too.
 */
export function SideFlyout({ id, label, docked = false, beside = false, ref, children }: { id: string; label: string; docked?: boolean; /** Left of a docked Peek instead of over it. */ beside?: boolean; ref?: Ref<HTMLElement>; children: ReactNode }) {
  const reduce = !!useReducedMotion();
  const width = panelWidth(useWindowWidth());
  return (
    <motion.aside
      ref={ref}
      id={id}
      role="complementary"
      aria-label={label}
      tabIndex={-1}
      {...peekMotion(reduce).panel}
      style={{ width, right: beside ? 'var(--peek-dock, 0px)' : 0 }}
      className={
        'fixed top-13 bottom-0 z-30 flex flex-col border-l border-line bg-surface outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset ' +
        (docked ? '' : 'shadow-[var(--shadow-pop)]')
      }
    >
      {children}
    </motion.aside>
  );
}
