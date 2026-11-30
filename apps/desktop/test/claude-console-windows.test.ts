import { describe, expect, it } from 'vitest';
import { agentSettingsEnv } from '../src/host/session-service.ts';

describe('Claude Code console windows on Windows', () => {
  it('turns off Claude Code background tasks only for Claude Code on Windows, when the setting is on', () => {
    expect(agentSettingsEnv('claude-code', true, 'win32')).toEqual({ CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' });
    expect(agentSettingsEnv('claude-code', false, 'win32')).toEqual({});
    expect(agentSettingsEnv('claude-code', true, 'linux')).toEqual({});
    expect(agentSettingsEnv('codex', true, 'win32')).toEqual({});
  });
});
