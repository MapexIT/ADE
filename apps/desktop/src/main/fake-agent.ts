/** Variables that hand the host a fake agent, or a real agent's name with the fake one behind it. */
const FAKE_AGENT_VARIABLES = ['ADE_FAKE_AGENT_ENTRY', 'ADE_FAKE_STAND_INS', 'ADE_FAKE_PROBE'];

/**
 * Whether this ADE has the fake agent: always in a development build, never in an installed one, whatever its
 * environment says. The one exception is the installation's own check (M5-T07), which shows no window to use and exits.
 */
export function fakeAgentAllowed(packaged: boolean, env: NodeJS.ProcessEnv): boolean {
  return !packaged || (!!env.ADE_SMOKE_TEST_RESULT && env.ADE_ENABLE_FAKE_AGENT === '1');
}

/** An installed ADE started from a terminal of a development build inherits its variables: they are taken out. */
export function dropFakeAgent(env: NodeJS.ProcessEnv): void {
  for (const name of FAKE_AGENT_VARIABLES) delete env[name];
}
