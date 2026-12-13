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
