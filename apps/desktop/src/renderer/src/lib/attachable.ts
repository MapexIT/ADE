import type { AttachableFiles, AttachScope } from '@ade/contracts';
import { useEffect, useMemo, useState } from 'react';
import { host } from './bridge.ts';

export interface AttachableList {
  /** The worktree's files first, then those only in the user's checkout. */
  paths: string[];
  /** The paths that are only in the user's checkout. */
  checkout: ReadonlySet<string>;
  /** False while the full list is still being read; `paths` may already hold what Git knows. */
  ready: boolean;
  truncated: boolean;
}

/**
 * ST-03: the files a message in this session can attach, read again each time `active` turns on. Ignored folders take
 * a moment to walk, so what Git knows is shown until the full list is there.
 */
export function useAttachable({ sessionId, root, scope, active }: { sessionId: string; root: string | null; scope: AttachScope; active: boolean }): AttachableList {
  const key = `${sessionId} ${scope}`;
  const [full, setFull] = useState<{ key: string; list: AttachableFiles } | null>(null);
  const [quick, setQuick] = useState<{ key: string; files: string[] } | null>(null);
  useEffect(() => {
    if (!active || !root) return;
    let live = true;
    const done = (list: AttachableFiles) => live && setFull({ key, list });
    void host.call('files.attachable', { sessionId, scope }).then(done, () => done({ files: [], checkout: [], truncated: false }));
    if (scope === 'all') {
      void host
        .call('files.list', { root })
        .then((f) => live && setQuick({ key, files: f.filter((x) => !x.isDir).map((x) => x.path) }))
        .catch(() => undefined);
    }
    return () => {
      live = false;
    };
  }, [active, key, root, scope, sessionId]);
  return useMemo(() => {
    const known = quick?.key === key ? quick.files : [];
    if (full?.key !== key) return { paths: known, checkout: new Set<string>(), ready: false, truncated: false };
    // The full list is kept for some seconds by the host; a file made since is in the quick one.
    const paths = [...new Set([...known, ...full.list.files, ...full.list.checkout])];
    const here = new Set(known);
    return { paths, checkout: new Set(full.list.checkout.filter((p) => !here.has(p))), ready: true, truncated: full.list.truncated };
  }, [full, quick, key]);
}
