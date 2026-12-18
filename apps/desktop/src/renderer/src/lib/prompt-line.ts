/** SM-24: what is typed at a shell's prompt, read from the terminal's own screen. */

interface LineLike {
  readonly isWrapped: boolean;
  translateToString(trimRight?: boolean, start?: number, end?: number): string;
}
export interface PromptTerminal {
  readonly cols: number;
  readonly parser: { registerOscHandler(id: number, handler: (data: string) => boolean): { dispose(): void } };
  registerMarker(offset?: number): { readonly line: number; readonly isDisposed: boolean; dispose(): void } | undefined;
  readonly buffer: { readonly active: { readonly type: 'normal' | 'alternate'; readonly baseY: number; readonly cursorY: number; readonly cursorX: number; getLine(y: number): LineLike | undefined } };
}

/**
 * Follows a terminal's prompts through the marks ADE's shell integration prints (OSC 133;B after the prompt, 133;C when
 * a command starts). `read` gives the command line up to the cursor, or null while there is no prompt.
 */
export function followPrompt(term: PromptTerminal): { read(): string | null; dispose(): void } {
  let marker: ReturnType<PromptTerminal['registerMarker']>;
  let column = 0;
  const forget = () => {
    marker?.dispose();
    marker = undefined;
  };
  const osc = term.parser.registerOscHandler(133, (data) => {
    // A smart terminal's shell ends each mark with `;n=<nonce>` (hunt 7).
    if (/^B(;|$)/.test(data)) {
      marker?.dispose();
      marker = term.registerMarker(0);
      column = term.buffer.active.cursorX;
    } else if (/^[ACD]/.test(data)) forget();
    return false;
  });
  return {
    read() {
      const b = term.buffer.active;
      if (!marker || marker.isDisposed || marker.line < 0 || b.type === 'alternate') return null;
      const row = b.baseY + b.cursorY;
      // The cursor is above the prompt only while the shell redraws.
      if (row < marker.line || (row === marker.line && b.cursorX < column)) return null;
      let text = '';
      for (let y = marker.line; y <= row; y++) {
        const line = b.getLine(y);
        if (!line) return null;
        text += line.translateToString(false, y === marker.line ? column : 0, y === row ? b.cursorX : term.cols);
      }
      return text;
    },
    dispose() {
      osc.dispose();
      forget();
    },
  };
}
