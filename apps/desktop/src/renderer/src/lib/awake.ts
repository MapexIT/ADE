import type { AwakeStatus } from '@ade/contracts';
import { useEffect } from 'react';
import { create } from 'zustand';
import { main, onMain } from './bridge.ts';

/** PL-16: the stay-awake hold as main reports it (what the OS really gives, not what ADE asked for). */
export const useAwake = create<{ status: AwakeStatus | null; put(status: AwakeStatus): void }>((set) => ({
  status: null,
  put: (status) => set({ status }),
}));

let following = false;

/** Loads the hold once and follows main's `awake.changed` reports. */
export function useAwakeStatus(): AwakeStatus | null {
  const status = useAwake((s) => s.status);
  useEffect(() => {
    if (following) return;
    following = true;
    onMain('awake.changed', (s) => useAwake.getState().put(s));
    void main('main.awake.status', {})
      .then((s) => useAwake.getState().put(s))
      .catch(() => undefined);
  }, []);
  return status;
}
