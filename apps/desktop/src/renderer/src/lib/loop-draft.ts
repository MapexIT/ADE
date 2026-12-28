import type { LoopRecipe } from '@ade/contracts';
import { create } from 'zustand';
import type { RecipeId } from './loop-recipes.ts';

/** PL-22: the loop being made in each workspace. It stays when the user looks at another loop or another page. */
export interface LoopDraft {
  recipe: LoopRecipe | null;
  /** What it was made from; a recipe of the user's own counts as custom. */
  kind: RecipeId;
  /** Kept while the user looks at other recipes. */
  goal: string;
}
const EMPTY: LoopDraft = { recipe: null, kind: 'custom', goal: '' };

export const useLoopDrafts = create<{ drafts: Record<string, LoopDraft>; change: (workspaceId: string, over: (d: LoopDraft) => Partial<LoopDraft>) => void }>((set) => ({
  drafts: {},
  change: (workspaceId, over) =>
    set((s) => {
      const d = s.drafts[workspaceId] ?? EMPTY;
      return { drafts: { ...s.drafts, [workspaceId]: { ...d, ...over(d) } } };
    }),
}));

export const useLoopDraft = (workspaceId: string) => useLoopDrafts((s) => s.drafts[workspaceId] ?? EMPTY);

/** A goal already written goes along to another recipe. */
export const withRecipe = (recipe: LoopRecipe, kind: RecipeId) => (d: LoopDraft) => ({ kind, recipe: { ...structuredClone(recipe), goal: recipe.goal || d.recipe?.goal || d.goal } });
export const withoutRecipe = (d: LoopDraft) => ({ recipe: null, goal: d.recipe?.goal ?? d.goal });
