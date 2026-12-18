import { House } from 'lucide-react';

/** PL-20: the small mark on the home page's tab and menu item. Its words are in the tab's name ("…, home page"). */
export function HomeMark() {
  return <House data-testid="home-mark" className="relative size-3 shrink-0 text-accent-soft" aria-hidden="true" />;
}
