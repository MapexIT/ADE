import type { TrialState } from '@ade/contracts';
import { create } from 'zustand';
import { host } from './bridge.ts';

/**
 * RV-26 Try in checkout: the active trial per workspace, reloaded when the host says it changed. The banner and
 * Review read it; every change to the checkout goes through a press that calls the host.
 */
interface TrialStore {
  trials: Record<string, TrialState | null>;
  load(workspaceId: string): Promise<void>;
}

export const useTrial = create<TrialStore>((set) => ({
  trials: {},
  async load(workspaceId) {
    const { trial } = await host.call('trial.get', { workspaceId });
    set((s) => ({ trials: { ...s.trials, [workspaceId]: trial } }));
  },
}));

/** A trial started, moved to another turn or stopped: reload that workspace's trial. */
export function followTrial(): () => void {
  return host.on('trial.changed', ({ workspaceId }) => void useTrial.getState().load(workspaceId).catch(() => undefined));
}

/** "turn 3", or "its latest state" for a session with no ended turn. */
export const turnWords = (turnNumber: number | null) => (turnNumber === null ? 'its latest state' : `turn ${turnNumber}`);

/** "3 files", "1 file". */
export const fileWords = (n: number) => (n === 1 ? '1 file' : `${n} files`);
