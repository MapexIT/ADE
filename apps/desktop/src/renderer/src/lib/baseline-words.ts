import type { BaselineCheck } from '@ade/contracts';
import { elapsed } from './format.ts';

/** RV-20: the words of the baseline lines in Review. Pure, so they are unit tested. */

/** The progress line while a base run is queued or running; empty when idle. */
export function progressLine(check: Pick<BaselineCheck, 'state' | 'name'>, waiting: boolean): string {
  switch (check.state) {
    case 'queued':
      return waiting ? 'Waiting for another base run' : `Waiting to run ${check.name} on the base`;
    case 'setup':
      return 'Preparing a copy of the base (setup)...';
    case 'running':
      return `Running ${check.name} on the base...`;
    case 'idle':
      return '';
  }
}

/** When the result was made, and for whom when it is reused: "Checked 2 h 5 min ago for another session". */
export function reuseLine(base: NonNullable<BaselineCheck['base']>, now?: string): string {
  return `Checked ${elapsed(base.checkedAt, now)} ago${base.fromSessionId ? ' for another session' : ''}`;
}
