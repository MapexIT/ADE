import { OWN_PAGE_NAME_MAX, ownPageKey, type OwnPage } from '@ade/contracts';
import { PAGES } from './pages.ts';

/** PL-19: why a page cannot have this name, or null when it can. Names are compared without case or extra spaces. Pure. */
export function pageNameProblem(name: string, pages: readonly OwnPage[], exceptId: string | null = null): string | null {
  const key = ownPageKey(name);
  if (!key) return 'Give the page a name.';
  if (name.trim().length > OWN_PAGE_NAME_MAX) return `Use at most ${OWN_PAGE_NAME_MAX} characters.`;
  const system = PAGES.find((p) => ownPageKey(p.title) === key);
  if (system) return `${system.title} is one of ADE's own pages. Choose another name.`;
  const taken = pages.find((p) => p.id !== exceptId && ownPageKey(p.name) === key);
  return taken ? `You already have a page called ${taken.name}.` : null;
}

/** The letter on a page's icon. Pure. */
export const pageLetter = (name: string) => (Array.from(name.trim())[0] ?? '?').toLocaleUpperCase();
