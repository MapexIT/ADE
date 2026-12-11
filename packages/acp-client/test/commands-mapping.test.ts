import type { SessionUpdate } from '@agentclientprotocol/sdk';
import { describe, expect, it } from 'vitest';
import { mapSessionUpdate } from '../src/mapping.ts';

/** ST-04: ACP's `available_commands_update`; an unstructured input's hint is kept for the command picker. */
describe('available commands', () => {
  it('keeps name, description and the input hint when there is one', () => {
    const update: SessionUpdate = {
      sessionUpdate: 'available_commands_update',
      availableCommands: [
        { name: 'compact', description: 'Clear history but keep a summary', input: { hint: 'optional focus for the summary' } },
        { name: 'review', description: 'Review the changes', input: null },
        { name: 'init', description: 'Write a CLAUDE.md' },
      ],
    };
    expect(mapSessionUpdate(update, 'm')).toEqual([
      {
        type: 'commands.available',
        commands: [
          { name: 'compact', description: 'Clear history but keep a summary', hint: 'optional focus for the summary' },
          { name: 'review', description: 'Review the changes' },
          { name: 'init', description: 'Write a CLAUDE.md' },
        ],
      },
    ]);
  });
});
