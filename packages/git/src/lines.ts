/** HI-18: staging, unstaging or discarding single lines of one file's diff. Pure functions over Git's unified diff. */

export type DiffMark = ' ' | '+' | '-' | '\\';

export interface DiffHunk {
  oldStart: number;
  newStart: number;
  /** What Git prints after the second `@@`: the function or heading around the hunk. */
  header: string;
  /** `index` is the line's number in the whole patch; `\` marks "No newline at end of file". */
  lines: { index: number; mark: DiffMark; text: string }[];
}

export interface ParsedDiff {
  /** Everything before the first hunk. */
  head: string[];
  hunks: DiffHunk[];
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

/** Parses the diff of one file. The counts in a hunk's header say where it ends, so a line that looks like a header is content. */
export function parseDiff(patch: string): ParsedDiff {
  const all = patch.split('\n');
  if (all.at(-1) === '') all.pop();
  const head: string[] = [];
  const hunks: DiffHunk[] = [];
  let oldLeft = 0;
  let newLeft = 0;
  all.forEach((line, index) => {
    const m = oldLeft <= 0 && newLeft <= 0 ? HUNK.exec(line) : null;
    if (m) {
      oldLeft = Number(m[2] ?? 1);
      newLeft = Number(m[4] ?? 1);
      hunks.push({ oldStart: Number(m[1]), newStart: Number(m[3]), header: m[5]!.trim(), lines: [] });
      return;
    }
    const hunk = hunks.at(-1);
    if (!hunk) return void head.push(line);
    const mark = (line[0] ?? ' ') as DiffMark;
    if (mark === ' ' || mark === '-') oldLeft--;
    if (mark === ' ' || mark === '+') newLeft--;
    hunk.lines.push({ index, mark, text: line.slice(1) });
  });
  return { head, hunks };
}

/**
 * A patch with only the chosen lines. `reverse` is for a patch applied backwards (unstage, discard): Git then matches
 * the new side, so an unchosen `+` becomes context and an unchosen `-` goes; forwards it is the other way round.
 * Null when no chosen line is a change.
 */
export function partialPatch(patch: string, chosen: ReadonlySet<number>, reverse: boolean): string | null {
  const { head, hunks } = parseDiff(patch);
  const matched = reverse ? '+' : '-';
  const out: string[] = [];
  let shift = 0;
  for (const h of hunks) {
    const kept: { mark: ' ' | '+' | '-'; text: string; noNewline: string | null }[] = [];
    let oldCount = 0;
    let newCount = 0;
    let changes = 0;
    let dropped = false;
    for (const l of h.lines) {
      if (l.mark === '\\') {
        // "No newline" belongs to the line before it and goes when that line goes.
        const last = kept.at(-1);
        if (!dropped && last) last.noNewline = `\\${l.text}`;
        continue;
      }
      const mark = l.mark === ' ' || chosen.has(l.index) ? l.mark : l.mark === matched ? ' ' : null;
      dropped = mark === null;
      if (mark === null) continue;
      if (mark !== '+') oldCount++;
      if (mark !== '-') newCount++;
      if (mark !== ' ') changes++;
      kept.push({ mark, text: l.text, noNewline: null });
    }
    if (!changes) continue;
    const lines = withEnds(kept);
    // The side Git matches keeps its place; the other moves by what earlier hunks of this patch add or remove.
    const oldStart = reverse ? h.newStart - shift : h.oldStart;
    const newStart = reverse ? h.newStart : h.oldStart + shift;
    shift += newCount - oldCount;
    out.push(`@@ -${Math.max(oldCount ? 1 : 0, oldStart)},${oldCount} +${Math.max(newCount ? 1 : 0, newStart)},${newCount} @@`, ...lines);
  }
  if (!out.length) return null;
  const whole = hunks.every((h) => h.lines.every((l) => l.mark === ' ' || l.mark === '\\' || chosen.has(l.index)));
  return `${[...(whole ? head : partialHead(head)), ...out].join('\n')}\n`;
}

/**
 * The file's last line may lack a newline on one side only: once lines follow it there, it needs one, or they join. A
 * line both sides share is then written as its old form going and its new form coming.
 */
function withEnds(kept: readonly { mark: ' ' | '+' | '-'; text: string; noNewline: string | null }[]): string[] {
  const lastOld = kept.findLastIndex((l) => l.mark !== '+');
  const lastNew = kept.findLastIndex((l) => l.mark !== '-');
  return kept.flatMap(({ mark, text, noNewline }, i) => {
    if (noNewline === null) return [mark + text];
    const [inOld, inNew] = [i === lastOld, i === lastNew];
    if (mark !== ' ') return mark === '-' ? (inOld ? [`-${text}`, noNewline] : [`-${text}`]) : inNew ? [`+${text}`, noNewline] : [`+${text}`];
    if (inOld === inNew) return inOld ? [` ${text}`, noNewline] : [` ${text}`];
    return [`-${text}`, ...(inOld ? [noNewline] : []), `+${text}`, ...(inNew ? [noNewline] : [])];
  });
}

const EXTENDED = /^(new file mode|deleted file mode|index |old mode|new mode|similarity index|dissimilarity index|rename (from|to)|copy (from|to))/;

/** The header for a part of a new or deleted file: the file stays there on both sides, so both sides name it. */
function partialHead(head: readonly string[]): string[] {
  const from = head.find((l) => l.startsWith('--- '));
  const to = head.find((l) => l.startsWith('+++ '));
  const as = (line: string, side: 'a' | 'b') => line.replace(/^(?:---|\+\+\+) ("?)[ab]\//, (_m, q: string) => `${side === 'a' ? '---' : '+++'} ${q}${side}/`);
  return head
    .filter((l) => !EXTENDED.test(l))
    .map((l) => {
      if (l === '--- /dev/null' && to) return as(to, 'a');
      if (l === '+++ /dev/null' && from) return as(from, 'b');
      return l;
    });
}
