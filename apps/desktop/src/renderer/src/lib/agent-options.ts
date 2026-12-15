import type { AgentOption } from '@ade/contracts';

/** WA-19: what the settings button says: the model, the effort, and any toggle that is on. Pure. */
export function optionSummary(options: readonly AgentOption[]): string[] {
  const named = (category: string) =>
    options.flatMap((o) => (o.category === category && typeof o.value === 'string' ? [o.choices.find((c) => c.value === o.value)?.name ?? o.value] : []));
  return [...named('model'), ...named('thought_level'), ...options.flatMap((o) => (o.value === true ? [o.name] : []))];
}
