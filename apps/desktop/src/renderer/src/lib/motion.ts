import type { Transition, Variants } from 'motion/react';

/**
 * The one set of motion presets (docs/UI.md, Motion). Every Motion component in the renderer takes its timing from
 * here, and the CSS tokens in `packages/ui/src/tokens.css` (`--motion-fast`, `--motion`, `--motion-slow`, `--ease`)
 * carry the same values for CSS transitions. Everything stays inside 120 to 200 ms and eases out.
 *
 * Reduced motion: `MotionConfig reducedMotion="user"` in `main.tsx` turns transform and layout animations off for
 * people who ask for less motion; the CSS tokens drop to 0 ms under the same media query. Never animate streaming
 * text: animate an item once, when it appears.
 */
export const DURATION = { fast: 0.12, base: 0.16, slow: 0.2 } as const;

/** The same curve as `--ease`: a quick start that settles softly. */
export const EASE_OUT = [0.2, 0.8, 0.2, 1] as const;

export const transition = {
  fast: { duration: DURATION.fast, ease: EASE_OUT },
  base: { duration: DURATION.base, ease: EASE_OUT },
  slow: { duration: DURATION.slow, ease: EASE_OUT },
} satisfies Record<string, Transition>;

/** A page or pane arriving: fades in and rises 4 px. Transform only, so nothing around it moves. */
export const pageIn: Variants = {
  initial: { opacity: 0, y: 4 },
  animate: { opacity: 1, y: 0, transition: transition.base },
};

/** A plain fade, for panes and overlays that should not move. */
export const fade: Variants = {
  initial: { opacity: 0 },
  animate: { opacity: 1, transition: transition.base },
  exit: { opacity: 0, transition: transition.fast },
};

/** An item joining or leaving a list (toasts, the Needs-you inbox, cards). */
export const listItem: Variants = {
  initial: { opacity: 0, y: 6 },
  animate: { opacity: 1, y: 0, transition: transition.base },
  exit: { opacity: 0, scale: 0.98, transition: transition.fast },
};

/** A panel sliding in from the right edge (evidence and detail panes). */
export const slideIn: Variants = {
  initial: { opacity: 0, x: 24 },
  animate: { opacity: 1, x: 0, transition: transition.base },
  exit: { opacity: 0, x: 24, transition: transition.fast },
};

/** Layout changes (a list closing a gap, a pill moving between tabs). */
export const layoutTransition: Transition = transition.slow;

/** A bar or number growing to its value (progress, meters). Short, so a live value never lags behind. */
export const meter: Transition = transition.slow;

/** The steps on the ring of a loop (PL-22): the one place where things travel far, so they glide and settle. */
export const ringSpring: Transition = { type: 'spring', stiffness: 210, damping: 24, mass: 0.9 };
