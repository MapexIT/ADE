import { git } from '@ade/git';
import { sentinelEnv } from '@ade/session-core';

/** Who refused, in the timeline and the audit log. */
export const SENTINEL_REFUSED = 'sentinel:never-merges';

/** CO-17: the environment that keeps a Sentinel session's CLI from merging and pushing, for the repository it is in. */
export async function neverMergeEnv(cwd: string): Promise<Record<string, string>> {
  const read = async (key: string) =>
    (await git(['config', '--get-regexp', `^remote\\..*\\.${key}$`], { cwd }).catch(() => '')).split(/\r?\n/).flatMap((line) => {
      const value = line.slice(line.indexOf(' ') + 1).trim();
      return line.includes(' ') && value ? [value] : [];
    });
  const [urls, pushUrls] = await Promise.all([read('url'), read('pushurl')]);
  return sentinelEnv({ urls, pushUrls });
}
