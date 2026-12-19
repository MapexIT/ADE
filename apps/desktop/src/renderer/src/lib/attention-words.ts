import type { AttentionStatus } from '@ade/contracts';

/** AP-17: a delivery time as the clock shows it ("14:30"). */
export function deliveryTime(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** AP-17: the chip's words, "Next delivery 14:30, 6 held"; null while attention windows are off. */
export function attentionChipText(status: AttentionStatus | null): string | null {
  if (!status || status.minutes <= 0 || !status.nextAt) return null;
  return `Next delivery ${deliveryTime(status.nextAt)}, ${status.held} held`;
}

/** AP-17: the choices in Settings, General. */
export function attentionChoiceLabel(minutes: number): string {
  return minutes <= 0 ? 'Off' : minutes === 60 ? 'Every hour' : minutes === 120 ? 'Every 2 hours' : `Every ${minutes} minutes`;
}
