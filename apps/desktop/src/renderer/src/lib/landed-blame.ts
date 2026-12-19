import { AGENT_LABELS, type AgentId, type BlameMatch, type LandedBlame, type LandedBlameLine, type LandedOrigin } from '@ade/contracts';

/** RV-28: the words of Blame after landing. Pure, so the dialog's wording is tested without a window. */

export const MATCH_WORDS: Record<BlameMatch, string> = {
  commit: 'Matched by commit: this is the commit ADE made when it landed',
  'patch-id': 'Matched by patch-id: a commit with the same changes as the landing (squash, rebase or cherry-pick)',
  'line-content': 'Matched by line content: the landing added exactly this line',
  several: 'More than one ADE landing added exactly this line, so none is named',
  none: 'Not from an ADE session',
};

/** Short form for the gutter. */
export const MATCH_SHORT: Record<BlameMatch, string> = {
  commit: 'by commit',
  'patch-id': 'by patch-id',
  'line-content': 'by line content',
  several: 'several landings',
  none: 'Not from an ADE session',
};

export const agentName = (id: string) => AGENT_LABELS[id as AgentId] ?? id;

/** The turn of a landed line in words: "Turn 3", "You", "Not reported as an edit", "Turn unknown". */
export function turnWords(o: LandedOrigin | null): string {
  if (!o || o.turnIndex === null) return o?.kind === 'user' ? 'You' : 'Turn unknown';
  if (o.kind === 'user') return 'You';
  return o.kind === 'unreported' ? `Turn ${o.turnIndex + 1}, not reported as an edit` : `Turn ${o.turnIndex + 1}`;
}

/** Whether a line starts a new block in the gutter: another commit, landing, turn or kind of match than the line before. */
export function startsGroup(lines: readonly LandedBlameLine[], i: number): boolean {
  const a = lines[i - 1];
  const b = lines[i]!;
  return !a || a.hash !== b.hash || a.landing !== b.landing || a.origin !== b.origin || a.match !== b.match;
}

/** One line for the top of the dialog: how many lines came from ADE sessions, and from how many landings. */
export function blameSummary(b: LandedBlame): string {
  const from = b.lines.filter((l) => l.landing !== null).length;
  const several = b.lines.filter((l) => l.match === 'several').length;
  if (!b.lines.length) return 'The file is empty.';
  const lines = `${from} of ${b.lines.length} ${b.lines.length === 1 ? 'line' : 'lines'} from ADE sessions`;
  const landings = b.landings.length ? ` · ${b.landings.length} ${b.landings.length === 1 ? 'landing' : 'landings'}` : '';
  const shared = several ? ` · ${several} added by more than one landing` : '';
  return `${lines}${landings}${shared}${b.truncated ? ` · first ${b.lines.length} lines only` : ''}`;
}

/** The gutter text of a line: who and when, or why there is no session. */
export function gutterWords(b: LandedBlame, l: LandedBlameLine): string {
  if (l.landing === null) return MATCH_SHORT[l.match];
  const landing = b.landings[l.landing]!;
  const origin = l.origin === null ? null : (landing.origins[l.origin] ?? null);
  return `${landing.sessionTitle} · ${agentName(landing.agentId)} · ${turnWords(origin)}`;
}
