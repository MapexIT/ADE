/** WA-02: lines of each side an inline diff shows at most; the rest is counted and left to the review view. */
export const INLINE_DIFF_LINES = 40;

export interface InlineDiffLines {
  removed: string[];
  added: string[];
  /** Changed lines left out of the card. */
  hidden: number;
}

/**
 * WA-02: what an edit tool call's inline diff shows: the lines that changed (the common prefix and suffix trimmed),
 * at most `INLINE_DIFF_LINES` of each side, and how many changed lines were left out. Pure, so it is unit-tested.
 */
export function inlineDiffLines(oldText: string | null, newText: string, limit = INLINE_DIFF_LINES): InlineDiffLines {
  const oldLines = (oldText ?? '').split('\n');
  const newLines = newText.split('\n');
  let start = 0;
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) start++;
  let endOld = oldLines.length - 1;
  let endNew = newLines.length - 1;
  while (endOld >= start && endNew >= start && oldLines[endOld] === newLines[endNew]) {
    endOld--;
    endNew--;
  }
  const removed = oldText === null ? [] : oldLines.slice(start, endOld + 1);
  const added = newLines.slice(start, endNew + 1);
  return { removed: removed.slice(0, limit), added: added.slice(0, limit), hidden: Math.max(0, removed.length - limit) + Math.max(0, added.length - limit) };
}
