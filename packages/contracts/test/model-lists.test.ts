import { describe, expect, it } from 'vitest';
import { editModels, modelListEdit, ModelLists, tidyModelLists, withModelList, type AgentOption } from '../src/index.ts';

const listed = [
  { id: 'a', name: 'A' },
  { id: 'b', name: 'B' },
];

describe('ST-09 model lists of your own', () => {
  it('hides and adds, keeps the one in use, and gives way once the CLI lists an added model itself', () => {
    const edit = { added: [{ id: 'c', name: 'Mine' }, { id: 'b', name: 'My B' }, { id: 'd', name: '' }], hidden: ['a'] };
    expect(editModels(listed, edit)).toEqual([{ id: 'b', name: 'B' }, { id: 'c', name: 'Mine' }, { id: 'd', name: 'd' }]);
    expect(editModels(listed, edit, 'a').map((m) => m.id)).toEqual(['a', 'b', 'c', 'd']);
    // A CLI that shows an added model only by its id, while it runs, takes the user's name for it.
    expect(editModels([{ id: 'c', name: 'c' }], edit)[0]).toEqual({ id: 'c', name: 'Mine' });
  });

  it('changes only the model setting and keeps descriptions', () => {
    const effort: AgentOption = { id: 'effort', name: 'Effort', description: null, category: 'thought_level', value: 'a', choices: [{ value: 'a', name: 'A', description: null, group: null }] };
    const model: AgentOption = { id: 'model', name: 'Model', description: null, category: 'model', value: 'b', choices: [{ value: 'b', name: 'B', description: 'Best', group: 'G' }] };
    const [e, m] = withModelList([effort, model], { added: [{ id: 'c', name: '' }], hidden: ['a'] });
    expect(e).toBe(effort);
    expect(m!.choices).toEqual([{ value: 'b', name: 'B', description: 'Best', group: 'G' }, { value: 'c', name: 'c', description: null, group: null }]);
  });

  it('tidies what was typed, refuses ids a CLI cannot take, and reads nothing from a damaged setting', () => {
    expect(tidyModelLists({ codex: { added: [{ id: ' x ', name: ' X ' }, { id: 'x', name: '' }, { id: ' ', name: 'n' }], hidden: [] }, opencode: { added: [], hidden: [] } })).toEqual({ codex: { added: [{ id: 'x', name: 'X' }], hidden: [] } });
    expect(ModelLists.safeParse({ codex: { added: [{ id: 'two words', name: '' }], hidden: [] } }).success).toBe(false);
    expect(ModelLists.safeParse({ opencode: { added: [{ id: 'no-provider', name: '' }], hidden: [] } }).success).toBe(false);
    expect(ModelLists.safeParse({ opencode: { added: [{ id: 'openrouter/a/b', name: '' }], hidden: [] } }).success).toBe(true);
    expect(modelListEdit('nonsense', 'codex')).toEqual({ added: [], hidden: [] });
  });
});
