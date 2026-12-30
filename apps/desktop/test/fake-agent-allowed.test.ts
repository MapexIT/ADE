import { describe, expect, it } from 'vitest';
import { dropFakeAgent, fakeAgentAllowed } from '../src/main/fake-agent.ts';

describe('the fake agent', () => {
  it('is in development builds', () => {
    expect(fakeAgentAllowed(false, {})).toBe(true);
  });

  it('is not in an installed ADE, whatever its environment says, except while it checks its own installation', () => {
    expect(fakeAgentAllowed(true, {})).toBe(false);
    expect(fakeAgentAllowed(true, { ADE_ENABLE_FAKE_AGENT: '1' })).toBe(false);
    expect(fakeAgentAllowed(true, { ADE_SMOKE_TEST_RESULT: 'r.json' })).toBe(false);
    expect(fakeAgentAllowed(true, { ADE_SMOKE_TEST_RESULT: 'r.json', ADE_ENABLE_FAKE_AGENT: '1' })).toBe(true);
  });

  it('is not inherited from the terminal ADE was started in', () => {
    const env: NodeJS.ProcessEnv = { ADE_FAKE_AGENT_ENTRY: 'fake.js', ADE_FAKE_STAND_INS: 'codex', ADE_FAKE_PROBE: 'p.json', PATH: '/bin' };
    dropFakeAgent(env);
    expect(env).toEqual({ PATH: '/bin' });
  });
});
