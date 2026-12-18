import type { AttentionStatus } from '@ade/contracts';
import { create } from 'zustand';
import { host } from './bridge.ts';

/** AP-17: the attention windows as the host has them; null until the first answer. */
export const useAttention = create<{ status: AttentionStatus | null }>(() => ({ status: null }));

/** Whether attention windows are on (then the notifications drawer is in use even while unmuted). */
export const useAttentionOn = () => useAttention((s) => (s.status?.minutes ?? 0) > 0);

/** Starts following the attention windows; returns the unsubscribe. */
export function followAttention(): () => void {
  void host.call('attention.status', {}).then(
    (status) => useAttention.setState({ status }),
    () => undefined,
  );
  return host.on('attention.changed', (status) => useAttention.setState({ status }));
}

/** "Deliver now": everything held comes at once. */
export async function deliverNow(): Promise<void> {
  const status = await host.call('attention.deliver', {});
  useAttention.setState({ status });
}
