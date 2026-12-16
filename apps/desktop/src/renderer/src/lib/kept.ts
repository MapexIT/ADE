import { useCallback, useState } from 'react';

const kept = new Map<string, unknown>();
/** Enough for every request that can be open at once; the oldest goes first. */
const LIMIT = 200;

/**
 * State that outlives its component, under `key`. The timeline takes cards off the page as they scroll out of view, and
 * what was chosen or typed on one must still be there when it scrolls back.
 */
export function useKept<T>(key: string, initial: () => T): [T, (next: T | ((prev: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => (kept.has(key) ? (kept.get(key) as T) : initial()));
  const set = useCallback(
    (next: T | ((prev: T) => T)) =>
      setValue((prev) => {
        const v = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
        kept.delete(key);
        kept.set(key, v);
        if (kept.size > LIMIT) kept.delete(kept.keys().next().value!);
        return v;
      }),
    [key],
  );
  return [value, set];
}
