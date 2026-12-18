import type { TimelineItem } from '@ade/session-core';

/** WA-17: how a turn's final answer is labelled, from the turn's stop reason. */
export interface FinalAnswerMark {
  /** The turn ended normally ("Final answer"), or stopped for another reason ("Last answer · stopped: cancelled"). */
  label: string;
  /** The text the copy button copies. */
  text: string;
  /** The newest answer of the session; only this one is lit. */
  latest: boolean;
}

const STOP_WORDS: Record<string, string> = {
  max_tokens: 'reached the output limit',
  max_turn_requests: 'reached the request limit',
  refusal: 'the agent refused',
  cancelled: 'cancelled',
  crashed: 'the agent stopped unexpectedly',
  interrupted: 'ADE was closed',
};

export function finalAnswerLabel(stopReason: string): string {
  if (stopReason === 'end_turn') return 'Final answer';
  return `Last answer · stopped: ${STOP_WORDS[stopReason] ?? stopReason}`;
}

/**
 * WA-17: the final answer of every ended turn, by item key. A turn's items run from its turn divider to the next one;
 * its final answer is the last agent message in that range, once the turn has a stop reason and the message is no
 * longer streaming. A turn with no agent message (only tool calls) has none. A replayed user message (SR-10, SM-23)
 * starts an exchange of its own, which ended where the agent kept it, so a replayed reply never takes the answer of
 * the turn before it. Pure, so it is unit-tested.
 */
export function finalAnswers(items: readonly TimelineItem[]): Map<string, FinalAnswerMark> {
  const marks = new Map<string, FinalAnswerMark>();
  let stopReason: string | null = null;
  let last: Extract<TimelineItem, { kind: 'agent-message' }> | null = null;
  const close = () => {
    if (stopReason !== null && last && !last.streaming && last.text.trim()) marks.set(last.key, { label: finalAnswerLabel(stopReason), text: last.text.trim(), latest: false });
  };
  for (const item of items) {
    if (item.kind === 'turn') {
      close();
      stopReason = item.stopReason;
      last = null;
    } else if (item.kind === 'agent-message') {
      last = item;
    } else if (item.kind === 'user' && item.replayed) {
      close();
      stopReason = 'end_turn';
      last = null;
    } else if (item.kind === 'fresh-start') {
      // A fresh start begins another agent conversation; nothing before it belongs to the next turn.
      close();
      stopReason = null;
      last = null;
    }
  }
  close();
  const newest = [...marks.keys()].at(-1);
  if (newest !== undefined) marks.set(newest, { ...marks.get(newest)!, latest: true });
  return marks;
}
