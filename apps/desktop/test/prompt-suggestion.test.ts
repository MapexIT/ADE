import { describe, expect, it } from 'vitest';
import { offeredSuggestion } from '../src/renderer/src/lib/prompt-suggestion.ts';

describe('ST-11: the suggestion offered in the chat box', () => {
  it('offers the first suggestion only while the box is empty', () => {
    expect(offeredSuggestion(['Run the tests', 'Commit'], '')).toBe('Run the tests');
    expect(offeredSuggestion(['Run the tests'], 'R')).toBeNull();
    expect(offeredSuggestion([], '')).toBeNull();
    expect(offeredSuggestion(undefined, '')).toBeNull();
    expect(offeredSuggestion([' ', 'Second'], '')).toBe('Second');
  });
});
