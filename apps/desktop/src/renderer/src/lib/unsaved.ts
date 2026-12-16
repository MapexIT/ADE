/**
 * PL-05, ED-01, PL-08: the work that only lives in this window (editor text, a plan draft) until it is saved. The
 * editor and the Plan page register what is unsaved here; closing the window, quitting ADE, leaving the Plan page and
 * switching workspace ask first. Main is told the names, so a close or quit waits for the renderer's answer.
 */

export type UnsavedKind = 'file' | 'plan' | 'workflow';

export interface UnsavedItem {
  /** One entry per source: `editor`, `plan`, `workflow`. */
  id: string;
  kind: UnsavedKind;
  /** The file name, or the title of the plan or workflow. */
  name: string;
  /** Saves it; resolves true when saved. Null when it cannot be saved as it is (a plan with problems). */
  save: (() => Promise<boolean>) | null;
  /** Forgets the changes, so leaving no longer asks. */
  discard?: () => void;
}

/** Files first, then plans, each in the order they were registered. Pure. */
export function unsavedItems(sources: Iterable<UnsavedItem>): UnsavedItem[] {
  const all = [...sources];
  return (['file', 'plan', 'workflow'] as const).flatMap((kind) => all.filter((i) => i.kind === kind));
}

/** How an item is named in words: a file by its name, a plan as `the plan "Title"`. Pure. */
export function unsavedLabel(item: Pick<UnsavedItem, 'kind' | 'name'>): string {
  if (item.kind === 'file') return item.name;
  return `the ${item.kind} "${item.name.trim() || `Untitled ${item.kind}`}"`;
}

/** Joins names as English prose: `a`, `a and b`, `a, b and c`. Pure. */
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** `You have unsaved changes in a.ts and the plan "Checkout".` Pure. */
export function unsavedSummary(items: Pick<UnsavedItem, 'kind' | 'name'>[]): string {
  return `You have unsaved changes in ${joinNames(items.map(unsavedLabel))}.`;
}

/** Save all is offered only when every item can be saved. Pure. */
export function canSaveAll(items: Pick<UnsavedItem, 'save'>[]): boolean {
  return items.length > 0 && items.every((i) => i.save !== null);
}

/** What a state change leaves: the Plan or Workflows page, the workspace, or nothing that drops a draft. Pure. */
export function leavesPlan(current: { tab: string; workspaceId: string | null }, next: { tab?: string; workspaceId?: string | null }): 'page' | 'workspace' | null {
  if (next.workspaceId !== undefined && next.workspaceId !== current.workspaceId) return 'workspace';
  if ((current.tab === 'plan' || current.tab === 'workflows') && next.tab !== undefined && next.tab !== current.tab) return 'page';
  return null;
}

/** Saves each item in turn; stops at the first that does not save (it says why itself). */
export async function saveAll(items: UnsavedItem[]): Promise<boolean> {
  for (const item of items) {
    if (!item.save || !(await item.save().catch(() => false))) return false;
  }
  return true;
}

// ------------------------------------------------------------------------------------------------- registry

const sources = new Map<string, UnsavedItem>();
const listeners = new Set<(items: UnsavedItem[]) => void>();

/** Registers (or, with null, clears) what one source has unsaved. */
export function setUnsaved(id: string, item: Omit<UnsavedItem, 'id'> | null): void {
  const had = sources.has(id);
  if (item) sources.set(id, { ...item, id });
  else sources.delete(id);
  if (!item && !had) return;
  const now = listUnsaved();
  for (const l of listeners) l(now);
}

export function listUnsaved(kind?: UnsavedKind): UnsavedItem[] {
  const all = unsavedItems(sources.values());
  return kind ? all.filter((i) => i.kind === kind) : all;
}

export function onUnsavedChange(listener: (items: UnsavedItem[]) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
