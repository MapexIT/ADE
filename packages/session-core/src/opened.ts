/**
 * WA-01: opening a conversation at its end. The whole timeline is kept as an outline (every item, its key and its
 * place), so counts, steps, receipts and jumps to an older item stay right, but what weighs most in an older item is
 * left out until the timeline comes near it. What was said stays whole.
 */
import type { PromptBlock, SessionEvent } from '@ade/contracts';
import { activityFrom, type Activity } from './observe.ts';
import { projectSession, type SessionView, type TimelineItem } from './projection.ts';
import { stepsFrom, type StepFold } from './steps.ts';

/** The newest items, which are always whole: more than any list of the latest ones shows. */
export const WHOLE_ITEMS = 120;
/** Less text than this is not worth fetching again. */
export const LIGHT_TEXT = 400;

export interface OpenedSession {
  view: SessionView;
  activity: Activity;
  steps: StepFold;
  /** Messages and thoughts stored whole, as `type messageId`: a late chunk of one must not be added again. */
  stored: string[];
}

export const storedKey = (type: 'agent.message' | 'agent.thought', messageId: string) => `${type}\u0000${messageId}`;

/** An attachment shows as its name; its text or picture is never drawn from here. */
const lightBlock = (b: PromptBlock): PromptBlock => (b.type === 'resource' && b.text.length > LIGHT_TEXT ? { ...b, text: '' } : b.type === 'image' && b.data.length > LIGHT_TEXT ? { ...b, data: '' } : b);

/** The item without its heavy part, or the same item when it is light, still changing, or already without. */
function outline(item: TimelineItem): TimelineItem {
  switch (item.kind) {
    case 'tool-call': {
      if (item.elided || item.status === 'pending' || item.status === 'in_progress') return item;
      const size = item.content.reduce((n, c) => n + (c.type === 'text' ? c.text.length : c.type === 'diff' ? c.newText.length + (c.oldText?.length ?? 0) : 0), 0);
      return size > LIGHT_TEXT ? { ...item, content: [], elided: true } : item;
    }
    case 'command':
      return !item.elided && !item.running && item.output.length > LIGHT_TEXT ? { ...item, output: '', elided: true } : item;
    case 'agent-thought':
      return !item.elided && !item.streaming && item.text.length > LIGHT_TEXT ? { ...item, text: '', elided: true } : item;
    case 'user': {
      const content = item.content.map(lightBlock);
      return content.some((b, i) => b !== item.content[i]) ? { ...item, content } : item;
    }
    default:
      return item;
  }
}

/** Leaves the heavy parts out of all but the newest `whole` items. The same array when there is nothing to leave out. */
export function outlineItems(items: TimelineItem[], whole = WHOLE_ITEMS): TimelineItem[] {
  let out: TimelineItem[] | null = null;
  for (let i = 0; i < items.length - whole; i++) {
    const light = outline(items[i]!);
    if (light !== items[i]) (out ??= items.slice())[i] = light;
  }
  return out ?? items;
}

export const isElided = (item: TimelineItem | undefined): boolean => !!item && 'elided' in item && item.elided === true;

/** Puts fetched items in the places still without their heavy part; an item that changed meanwhile keeps its news. */
export function fillItems(items: TimelineItem[], full: readonly TimelineItem[]): TimelineItem[] {
  const byKey = new Map(full.map((i) => [i.key, i]));
  let out: TimelineItem[] | null = null;
  items.forEach((item, i) => {
    const whole = isElided(item) ? byKey.get(item.key) : undefined;
    if (whole) (out ??= items.slice())[i] = whole;
  });
  return out ?? items;
}

/** The keys without their heavy part from `first` to `last` and `ahead` further on both sides, when one is close by. */
export function keysToFill(items: readonly TimelineItem[], first: number, last: number, ahead: number): string[] {
  const near = (margin: number) => items.slice(Math.max(0, first - margin), last + margin + 1).filter(isElided);
  // Asked for in stretches: not a request for every row that comes near.
  return near(Math.ceil(ahead / 2)).length ? near(ahead).map((i) => i.key) : [];
}

/** Everything the window needs to show a conversation, from its stored events. `view` is the whole fold of them. */
export function openedSession(events: readonly SessionEvent[], view: SessionView = projectSession(events)): OpenedSession {
  return {
    view: { ...view, items: outlineItems(view.items) },
    activity: activityFrom(events),
    steps: stepsFrom(events),
    stored: events.flatMap((e) => (e.type === 'agent.message' || e.type === 'agent.thought' ? [storedKey(e.type, e.messageId)] : [])),
  };
}
