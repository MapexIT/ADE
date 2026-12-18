/** A load behind a value the Settings footer Save writes, named by the setting it reads. */
export interface SettingLoad {
  key: string;
  done: Promise<unknown>;
}

/**
 * Waits for every load, failed ones too, and names the settings that could not be read. Save leaves those alone, so a
 * failed read never writes the default shown in its place over what is stored.
 */
export async function unreadSettings(loads: readonly SettingLoad[]): Promise<Set<string>> {
  const results = await Promise.allSettled(loads.map((l) => l.done));
  return new Set(loads.filter((_, i) => results[i]!.status === 'rejected').map((l) => l.key));
}
