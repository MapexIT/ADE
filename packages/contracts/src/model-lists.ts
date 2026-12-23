import { z } from 'zod';
import type { AgentOption } from './events.ts';

/**
 * ST-09: the user's changes to the models a CLI offers (Settings, CLIs). A CLI reports its own list; this adds models it
 * leaves out and hides ones the user does not want. Kept by agent id.
 */
export const MODEL_LISTS_SETTING = 'agents.models';
export const MAX_OWN_MODELS = 50;
/** The CLIs with a known way to run a model they do not list (docs/DECISIONS.md, "Model lists of your own"). */
export const OWN_MODEL_AGENTS = ['claude-code', 'codex', 'opencode'] as const;

export const OwnModel = z.object({
  /** The id the CLI takes, such as `claude-opus-5-6`; OpenCode wants `provider/model`. */
  id: z.string().regex(/^\S{1,200}$/, 'A model id has no spaces and at most 200 characters.'),
  /** What the list shows; empty shows the id. */
  name: z.string().trim().max(80, 'A model name has at most 80 characters.'),
});
export type OwnModel = z.infer<typeof OwnModel>;

export const ModelListEdit = z.object({ added: z.array(OwnModel).max(MAX_OWN_MODELS, `At most ${MAX_OWN_MODELS} models can be added.`), hidden: z.array(z.string().min(1).max(500)).max(2000) });
export type ModelListEdit = z.infer<typeof ModelListEdit>;
export const ModelLists = z.record(z.string().regex(/^[a-z][a-z-]{0,40}$/), ModelListEdit).refine((l) => (l.opencode?.added ?? []).every((m) => /^[^/]+\/.+/.test(m.id)), {
  message: 'An OpenCode model is written as provider/model.',
});
export type ModelLists = z.infer<typeof ModelLists>;

const NO_EDIT: ModelListEdit = { added: [], hidden: [] };

/** The stored change for one agent; none when nothing valid is stored. */
export function modelListEdit(raw: unknown, agentId: string): ModelListEdit {
  const parsed = ModelLists.safeParse(raw);
  return (parsed.success && Object.hasOwn(parsed.data, agentId) && parsed.data[agentId]) || NO_EDIT;
}

/** What was typed in Settings as it is stored: ids trimmed, rows without an id and repeats left out, empty lists dropped. */
export function tidyModelLists(lists: ModelLists): ModelLists {
  const out: ModelLists = {};
  for (const [agent, { added, hidden }] of Object.entries(lists)) {
    const byId = new Map<string, OwnModel>();
    for (const m of added) if (m.id.trim() && !byId.has(m.id.trim())) byId.set(m.id.trim(), { id: m.id.trim(), name: m.name.trim() });
    if (byId.size || hidden.length) out[agent] = { added: [...byId.values()], hidden: [...new Set(hidden)] };
  }
  return out;
}

/**
 * A CLI's list with the user's changes: hidden ones left out, except the one in use, then the added ones the CLI does not
 * list itself. Pure.
 */
export function editModels(models: readonly { id: string; name: string }[], edit: ModelListEdit, current: string | null = null): { id: string; name: string }[] {
  const names = new Map(edit.added.map((m) => [m.id, m.name]));
  const listed = models.filter((m) => m.id === current || !edit.hidden.includes(m.id)).map((m) => ({ ...m, name: (m.name === m.id && names.get(m.id)) || m.name }));
  return [...listed, ...edit.added.filter((a) => !models.some((m) => m.id === a.id)).map((a) => ({ id: a.id, name: a.name || a.id }))];
}

/** WA-19: an agent's settings with the user's changes to its model list. An agent without a model setting gets none. Pure. */
export function withModelList(options: readonly AgentOption[], edit: ModelListEdit): AgentOption[] {
  return options.map((o) => {
    if (o.category !== 'model' || typeof o.value !== 'string') return o;
    const known = new Map(o.choices.map((c) => [c.value, c]));
    const list = editModels(o.choices.map((c) => ({ id: c.value, name: c.name })), edit, o.value);
    return { ...o, choices: list.map((m) => ({ description: null, group: null, ...known.get(m.id), value: m.id, name: m.name })) };
  });
}
