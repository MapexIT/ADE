import { LoopRecipe } from '@ade/contracts';
import { z } from 'zod';
import { host } from './bridge.ts';

/** PL-22: recipes the user saved, for every repository. Kept in the settings, newest first. */
const KEY = 'loop.recipes';
const Saved = z.array(LoopRecipe.extend({ goal: z.string().max(8000) }));

export async function savedRecipes(): Promise<LoopRecipe[]> {
  const { value } = await host.call('settings.get', { key: KEY });
  return Saved.safeParse(value).data ?? [];
}

/** One with the same name is replaced. */
export async function saveRecipe(recipe: LoopRecipe): Promise<LoopRecipe[]> {
  const list = [recipe, ...(await savedRecipes()).filter((r) => r.name !== recipe.name)].slice(0, 30);
  await host.call('settings.set', { key: KEY, value: list });
  return list;
}

export async function forgetRecipe(name: string): Promise<LoopRecipe[]> {
  const list = (await savedRecipes()).filter((r) => r.name !== name);
  await host.call('settings.set', { key: KEY, value: list });
  return list;
}
