/** ST-11: the agent's suggestion to show in an empty chat box, or null when there is none to offer. Pure. */
export function offeredSuggestion(suggestions: readonly string[] | undefined, text: string): string | null {
  if (text.length > 0) return null;
  return suggestions?.find((s) => s.trim()) ?? null;
}
