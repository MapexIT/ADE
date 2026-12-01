/**
 * PL-09: the peek's motion values in one place, so they can move to shared presets later. All ease out and last
 * 120 to 200 ms; under reduced motion every duration is 0 and nothing moves (see `peekMotion`). The dock (pin,
 * unpin) has no motion: the page width changes in one step, so terminals and editors lay out once.
 */
export const PEEK_MOTION = {
  /** The side panel: the Scorecard evidence panel's values. */
  panel: { enter: { x: 24, duration: 0.16 }, exit: { x: 24, duration: 0.12 } },
  /** The body when the peek moves to another session: a fade, no movement, so walking a list does not slide. */
  body: { duration: 0.12 },
  chip: { scale: 0.96, enter: 0.12, exit: 0.12 },
  /** A Needs-you card arriving while the peek is open. */
  card: { y: -4, enter: 0.16, exit: 0.12 },
  ease: 'easeOut',
} as const;

/** The motion props for each element, with reduced motion applied. */
export function peekMotion(reduce: boolean) {
  const m = PEEK_MOTION;
  const t = (duration: number) => ({ duration: reduce ? 0 : duration, ease: m.ease });
  return {
    panel: {
      initial: { opacity: 0, x: reduce ? 0 : m.panel.enter.x },
      animate: { opacity: 1, x: 0, transition: t(m.panel.enter.duration) },
      exit: { opacity: 0, x: reduce ? 0 : m.panel.exit.x, transition: t(m.panel.exit.duration) },
    },
    body: { initial: { opacity: 0 }, animate: { opacity: 1, transition: t(m.body.duration) } },
    chip: {
      initial: { opacity: 0, scale: reduce ? 1 : m.chip.scale },
      animate: { opacity: 1, scale: 1, transition: t(m.chip.enter) },
      exit: { opacity: 0, transition: t(m.chip.exit) },
    },
    card: {
      initial: { opacity: 0, y: reduce ? 0 : m.card.y },
      animate: { opacity: 1, y: 0, transition: t(m.card.enter) },
      exit: { opacity: 0, transition: t(m.card.exit) },
    },
  };
}
