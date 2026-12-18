import { useLayoutEffect, type DependencyList, type RefObject } from 'react';

/**
 * Top bar fit: every page tab and every top-bar control stays visible at any window width (960 px up). The bar
 * steps through levels until its content fits, and `styles.css` says what each level hides (`data-fit` on the
 * header, `data-fit-hide` / `data-fit-sr` / `data-fit-tight` / `data-fit-tab` on its parts):
 *
 * 0. Everything, the page names included.
 * 1. The right-hand controls are icons (plus their counts); the wordmark goes. The agent pulse always stays.
 * 2. Page tabs are icons only (the More menu keeps its word until level 4); the Search word goes.
 * 3. Tighter gaps; the names of the user's own pages go (their icons are letters, PL-19).
 * 4. The workspace switcher is its icon only; of the user's own pages only the open one is a tab; the page tabs and the right-hand buttons are narrower.
 * 5. The page tabs and the right-hand buttons are narrower still (HI-16 made 16 tabs, which level 4 fits only above
 *    about 990 px).
 *
 * Words that go are still the controls' accessible names and are in their tooltips.
 */
export const FIT_MAX = 5;

/** The smallest level at which `fits(level)` holds; `fits` applies the level and measures. FIT_MAX if none does. */
export function fitLevel(fits: (level: number) => boolean, max = FIT_MAX): number {
  for (let level = 0; level < max; level++) if (fits(level)) return level;
  return max;
}

/** True when the element shows all its content (1 px for sub-pixel rounding). */
export const showsAll = (el: HTMLElement) => el.scrollWidth <= el.clientWidth + 1;

/**
 * Keeps `data-fit` on the header at the smallest level that fits. Runs before paint, again whenever the header, the
 * nav or its right-hand group changes size, and when `deps` change (the page, counts), so nothing ever scrolls out of view.
 */
export function useTopBarFit(header: RefObject<HTMLElement | null>, nav: RefObject<HTMLElement | null>, right: RefObject<HTMLElement | null>, deps: DependencyList) {
  useLayoutEffect(() => {
    const h = header.current;
    const n = nav.current;
    if (!h || !n) return;
    const apply = () => {
      const level = fitLevel((l) => {
        h.dataset.fit = String(l);
        return showsAll(n) && showsAll(h);
      });
      h.dataset.fit = String(level);
    };
    apply();
    let frame = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(apply);
    });
    ro.observe(h);
    if (right.current) ro.observe(right.current);
    // The nav fills what the controls beside it leave (UI-R8), so a control appearing on the left (the remote
    // connection button, HI-17) resizes only the nav: watch it too. Levels change the tabs, not the nav's box.
    ro.observe(n);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
