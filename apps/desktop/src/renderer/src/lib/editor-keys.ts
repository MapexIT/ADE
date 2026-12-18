/** The keys of a keyboard event that the editor's shortcuts look at. */
export interface EditorKey {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/**
 * ED-01: what a key press means to the editor (`editor.save` is Ctrl S, `editor.goto` is Ctrl P), or null. The Sessions
 * page stays mounted while another page is shown, so a hidden editor answers nothing: otherwise Ctrl S on the Plan
 * page would also save the open file, and Ctrl Shift P (the Plan page) would open Go to file. Ctrl Shift S is the
 * Scorecard. While a dialog is open the keys are the dialog's.
 */
export function editorKeyAction(e: EditorKey, ctx: { visible: boolean; dialogOpen: boolean }): 'save' | 'goto' | null {
  if (!ctx.visible || ctx.dialogOpen) return null;
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return null;
  const key = e.key.toLowerCase();
  return key === 's' ? 'save' : key === 'p' ? 'goto' : null;
}

/** Whether an element is laid out (not inside a `hidden` page or a collapsed panel). */
export const isShown = (el: HTMLElement | null): boolean => !!el && el.getClientRects().length > 0;

const BOM = '\uFEFF';
/**
 * A file's text without its byte order mark, and the mark. Monaco keeps the mark out of the text it compares with, so
 * a text given to it with one never matches and would be put in again on every key.
 */
export const splitBom = (text: string): { bom: string; text: string } => (text.startsWith(BOM) ? { bom: BOM, text: text.slice(1) } : { bom: '', text });

/** What the editor reads back from Monaco: its line ends as they are. */
export const editorText = (ed: { getValue(options?: { preserveBOM: boolean; lineEnding: string }): string }): string => ed.getValue({ preserveBOM: true, lineEnding: '' });

/**
 * Why `files.read` failed, for the editor: null when the file simply does not exist yet (follow mode opens files the
 * agent has not written), otherwise the host's reason in words (too large, outside every worktree, a folder).
 */
export function readFailure(err: unknown): string | null {
  const message = err instanceof Error ? err.message : String(err);
  if (/ENOENT|no such file/i.test(message)) return null;
  if (/EISDIR/i.test(message)) return 'This is a folder, not a file.';
  return message || 'ADE could not open this file.';
}
