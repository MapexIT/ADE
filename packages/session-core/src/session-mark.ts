import { MarkFill, MarkShape, type Session, type SessionIdentity } from '@ade/contracts';
import { isTerminal } from './state-machine.ts';

/**
 * PL-11 Session identity. Pure functions: which mark a new session gets, the two-letter monogram, the short name a
 * session shows, and the disambiguator when two live sessions would show the same name. Colour hue never carries
 * identity (the palette is black, white and violet), so a mark is a silhouette plus a fill plus letters.
 */

export interface Mark {
  shape: MarkShape;
  fill: MarkFill;
}

export const MARK_SHAPES: readonly MarkShape[] = MarkShape.options;
export const MARK_FILLS: readonly MarkFill[] = MarkFill.options;

/** Every shape and fill, fills outermost: all solid shapes first, then outlines, then halves. 24 in all. */
export const MARK_COMBOS: readonly Mark[] = MARK_FILLS.flatMap((fill) => MARK_SHAPES.map((shape) => ({ shape, fill })));

const key = (m: Mark) => `${m.shape}/${m.fill}`;

/** FNV-1a, so the same seed always starts at the same shape. */
export function hashSeed(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * The mark for a new session, given the marks of the workspace's other live sessions. While a shape and fill pair is
 * free, a free pair is chosen, preferring a shape no live session uses (so up to eight sessions differ by silhouette
 * alone). When all 24 are taken, the least used pair is reused. The seed (the session id) only rotates where the
 * search starts, so the result is stable for the same inputs.
 */
export function assignMark(taken: readonly Mark[], seed: string): Mark {
  const start = hashSeed(seed) % MARK_SHAPES.length;
  const order = MARK_FILLS.flatMap((fill) => MARK_SHAPES.map((_, i) => ({ shape: MARK_SHAPES[(start + i) % MARK_SHAPES.length]!, fill })));
  const pairUse = new Map<string, number>();
  const shapeUse = new Map<MarkShape, number>();
  for (const m of taken) {
    pairUse.set(key(m), (pairUse.get(key(m)) ?? 0) + 1);
    shapeUse.set(m.shape, (shapeUse.get(m.shape) ?? 0) + 1);
  }
  const free = order.filter((m) => !pairUse.has(key(m)));
  if (free.length) {
    let best = free[0]!;
    for (const m of free) if ((shapeUse.get(m.shape) ?? 0) < (shapeUse.get(best.shape) ?? 0)) best = m;
    return best;
  }
  let best = order[0]!;
  for (const m of order) if ((pairUse.get(key(m)) ?? 0) < (pairUse.get(key(best)) ?? 0)) best = m;
  return best;
}

/** A work item reference as people say it: `#12` for a GitHub issue, `sc-1234` as it is. */
export function shortWorkItemRef(ref: string): string {
  const hash = ref.lastIndexOf('#');
  return hash >= 0 ? ref.slice(hash) : ref;
}

const REF_TOKEN = /^(#?\d+|[a-z]{1,6}-\d+)$/i;

/** Two letters from a name: the first letters of its first two words, or the first two of a single word. A leading work item reference is skipped. */
export function monogram(name: string): string {
  const words = name.split(/[^\p{L}\p{N}#-]+/u).map((w) => w.replace(/^[-#]+|[-#]+$/g, '')).filter(Boolean);
  const meaningful = words.length > 1 && REF_TOKEN.test(words[0]!) ? words.slice(1) : words;
  const letters = (w: string) => [...w.replace(/[^\p{L}\p{N}]/gu, '')];
  const first = meaningful[0] ? letters(meaningful[0]) : [];
  const second = meaningful[1] ? letters(meaningful[1]) : [];
  const out = second.length ? `${first[0] ?? ''}${second[0]}` : first.slice(0, 2).join('');
  return (out || 'S').toLocaleUpperCase();
}

export const SESSION_NAME_SHOWN = 48;

/** Cuts a long name at a word boundary with an ellipsis. */
export function clipName(text: string, max = SESSION_NAME_SHOWN): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

type Named = Pick<Session, 'id' | 'title' | 'branch' | 'workItemRef' | 'state' | 'createdAt'> & { identity?: SessionIdentity | undefined };

/**
 * The name a session shows before disambiguation: the user's own name if they renamed it; else the work item
 * (`sc-1234 Fix login`); else the title, which is the first line of the first prompt unless a title was given;
 * else the branch.
 */
export function baseSessionName(s: Named): string {
  if (s.identity?.name) return clipName(s.identity.name);
  const title = s.title.trim();
  const generic = !title || title === 'New session';
  if (s.workItemRef) {
    const ref = shortWorkItemRef(s.workItemRef);
    const rest = generic ? '' : title.toLowerCase().startsWith(ref.toLowerCase()) ? title.slice(ref.length).trim() : title;
    return clipName(rest ? `${ref} ${rest}` : ref);
  }
  if (!generic) return clipName(title);
  if (s.branch) return clipName(s.branch.replace(/^agent\//, ''));
  return 'New session';
}

/**
 * The name the user gave a session, else the title it started with. For text about one session on its own (a message, a
 * list on another page) where the work item and the number behind a shared name would only be in the way.
 */
export const givenTitle = (s: Pick<Session, 'title'> & { identity?: SessionIdentity | undefined }): string => s.identity?.name ?? s.title;

/** `givenTitle` for a session that may not be loaded, so a caller can fall back with `??`. */
export const maybeTitle = (s: Parameters<typeof givenTitle>[0] | null | undefined): string | undefined => (s ? givenTitle(s) : undefined);

/**
 * Names for a set of sessions, by id. When two live (not landed or discarded) sessions would show the same name, the
 * later ones get " (2)", " (3)" in the order they were created. Ended sessions keep their plain name.
 */
export function distinctNames(sessions: readonly Named[]): Map<string, string> {
  const out = new Map<string, string>();
  const groups = new Map<string, Named[]>();
  for (const s of sessions) {
    const name = baseSessionName(s);
    out.set(s.id, name);
    if (isTerminal(s.state)) continue;
    const k = name.toLocaleLowerCase();
    groups.set(k, [...(groups.get(k) ?? []), s]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const sorted = [...group].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    sorted.forEach((s, i) => {
      if (i > 0) out.set(s.id, `${out.get(s.id)!} (${i + 1})`);
    });
  }
  return out;
}

/** What every view shows for a session: its mark, its monogram and its distinct name. */
export interface ResolvedIdentity extends Mark {
  name: string;
  monogram: string;
  /** True when the user named the session themselves. */
  custom: boolean;
}

/** The mark of a session that has none stored yet (before the host's backfill has reached it). */
export const fallbackMark = (sessionId: string): Mark => assignMark([], sessionId);

export function resolveIdentities(sessions: readonly Named[]): Map<string, ResolvedIdentity> {
  const names = distinctNames(sessions);
  const out = new Map<string, ResolvedIdentity>();
  for (const s of sessions) {
    const mark = s.identity ?? fallbackMark(s.id);
    const name = names.get(s.id)!;
    out.set(s.id, { shape: mark.shape, fill: mark.fill, name, monogram: monogram(baseSessionName(s)), custom: !!s.identity?.name });
  }
  return out;
}

/** The marks the live sessions of one workspace hold, for `assignMark`. */
export function liveMarks(sessions: readonly (Pick<Session, 'workspaceId' | 'state'> & { identity?: SessionIdentity | undefined; id: string })[], workspaceId: string, except?: string): Mark[] {
  return sessions
    .filter((s) => s.workspaceId === workspaceId && !isTerminal(s.state) && s.id !== except)
    .map((s) => s.identity ?? fallbackMark(s.id));
}
