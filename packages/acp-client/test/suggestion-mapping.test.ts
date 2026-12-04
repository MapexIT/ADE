import type { SessionUpdate } from '@agentclientprotocol/sdk';
import { describe, expect, it } from 'vitest';
import { mapSessionUpdate, promptSuggestionTexts } from '../src/mapping.ts';

/** ST-11: ACP's unstable `prompt_suggestions_update`, as claude-agent-acp 0.109 sends it. */
describe('prompt suggestions', () => {
  it('maps each suggested prompt to its text, most likely first', () => {
    const update = {
      sessionUpdate: 'prompt_suggestions_update',
      suggestions: [{ prompt: [{ type: 'text', text: 'Run the tests' }] }, { prompt: [{ type: 'text', text: 'Commit ' }, { type: 'text', text: 'it' }] }],
    } as unknown as SessionUpdate;
    expect(mapSessionUpdate(update, 'm')).toEqual([{ type: 'prompt.suggestions', suggestions: ['Run the tests', 'Commit it'] }]);
  });

  it('withdraws with an empty list and skips entries it cannot read', () => {
    expect(mapSessionUpdate({ sessionUpdate: 'prompt_suggestions_update', suggestions: [] } as unknown as SessionUpdate, 'm')).toEqual([{ type: 'prompt.suggestions', suggestions: [] }]);
    expect(promptSuggestionTexts({ suggestions: [null, { prompt: 'x' }, { prompt: [{ type: 'image', data: '' }] }, { prompt: [{ type: 'text', text: '  ' }] }, { prompt: [{ type: 'text', text: 'ok' }] }] })).toEqual(['ok']);
    expect(promptSuggestionTexts({})).toEqual([]);
  });
});
