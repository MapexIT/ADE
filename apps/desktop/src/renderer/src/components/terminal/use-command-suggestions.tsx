import { catalogueFor, suggestions, type Suggestion } from '@ade/shell-integration/command-help';
import type { Terminal } from '@xterm/xterm';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { pty } from '../../lib/bridge.ts';
import { putTypedLine, useCommandHelpEnabled } from '../../lib/command-help.ts';
import { followPrompt } from '../../lib/prompt-line.ts';
import { useTerminals } from '../../lib/terminals.ts';
import { CommandSuggestions, type CursorSpot } from './CommandSuggestions.tsx';

interface Open {
  items: Suggestion[];
  /** -1: none yet, so Enter still runs the command as typed. */
  chosen: number;
  spot: CursorSpot;
}

/** SM-24: suggestions for one terminal. `suggest.current` is given the xterm once; `popup` is drawn over it. */
export function useCommandSuggestions(id: string): { suggest: { readonly current: (term: Terminal, el: HTMLElement) => { onKey(e: KeyboardEvent): boolean; dispose(): void } }; popup: ReactNode } {
  const enabled = useCommandHelpEnabled();
  const on = useRef(enabled);
  const [open, setOpen] = useState<Open | null>(null);
  const take = useRef<(index: number) => void>(() => undefined);
  const look = useRef<() => void>(() => undefined);
  useEffect(() => {
    on.current = enabled;
    look.current();
  }, [enabled]);

  const suggest = useRef((term: Terminal, el: HTMLElement) => {
    const prompt = followPrompt(term);
    let now: Open | null = null;
    /** The line Esc was pressed on: nothing is suggested until it changes. */
    let hidden: string | null = null;
    /**
     * No suggestions: after a move of the cursor back into the line (what follows it would be typed into a word), until
     * the line is empty or the cursor is at its end; after a look through the shell's history (Down belongs to it),
     * until something is typed.
     */
    let quiet: 'moved' | 'history' | null = null;
    let last = '';
    let frame = 0;
    const show = (next: Open | null) => {
      if (!next && !now) return;
      now = next;
      setOpen(next);
    };
    const update = () => {
      frame = 0;
      // A terminal can be shown on two pages; only the one in sight follows the typing.
      if (!el.checkVisibility()) return;
      const t = useTerminals.getState().terminals[id];
      const line = (on.current && t?.smart && !t.exited && prompt.read()) || '';
      const typed = line.trim() ? line : '';
      putTypedLine(id, typed);
      if (typed === last && now) return;
      const changed = typed !== last;
      last = typed;
      if (hidden !== null && typed !== hidden) hidden = null;
      if (!typed && quiet === 'moved') quiet = null;
      if (!typed || hidden !== null || quiet || !t) return show(null);
      if (!changed && !now) return;
      const items = suggestions(typed, catalogueFor(t.shell));
      const screen = el.querySelector('.xterm-screen')?.getBoundingClientRect();
      if (!items.length || !screen || document.activeElement !== term.textarea) return show(null);
      const box = el.getBoundingClientRect();
      const b = term.buffer.active;
      const w = screen.width / term.cols;
      const h = screen.height / term.rows;
      const top = screen.top - box.top + b.cursorY * h;
      show({ items, chosen: -1, spot: { left: screen.left - box.left + (b.cursorX - items[0]!.typed.length) * w, top, bottom: top + h, width: box.width, height: box.height } });
    };
    const soon = () => {
      frame ||= requestAnimationFrame(update);
    };
    const accept = (index: number) => {
      const s = now?.items[index];
      if (!s) return;
      show(null);
      // Only what is missing is typed; a word in other capitals is typed again.
      const data = s.text.startsWith(s.typed) ? s.text.slice(s.typed.length) : '\x7f'.repeat(s.typed.length) + s.text;
      void pty.call('pty.write', { id, data: `${data} ` });
      term.focus();
    };
    take.current = accept;
    look.current = () => {
      last = '\0';
      soon();
    };
    const subs = [term.onWriteParsed(soon), term.onScroll(() => show(null)), term.onResize(() => show(null))];
    const blur = () => show(null);
    term.textarea?.addEventListener('blur', blur);
    return {
      /** True when the key was for the suggestions, so the shell does not get it. */
      onKey(e: KeyboardEvent) {
        if (e.type !== 'keydown') return false;
        const plain = !e.ctrlKey && !e.altKey && !e.metaKey;
        if (e.key === 'ArrowLeft' || e.key === 'Home' || (e.ctrlKey && (e.key === 'a' || e.key === 'b'))) quiet = 'moved';
        else if (e.key === 'End' || (e.ctrlKey && (e.key === 'e' || e.key === 'c' || e.key === 'u'))) quiet = null;
        else if (plain && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && !(now && (e.key === 'ArrowDown' || now.chosen >= 0))) quiet ??= 'history';
        else if (quiet === 'history' && (e.key.length === 1 || e.key === 'Backspace')) quiet = null;
        if (quiet) {
          show(null);
          return false;
        }
        if (!now || !plain) return false;
        const { items, chosen } = now;
        const move = (to: number) => show({ ...now!, chosen: to });
        if (e.key === 'Tab' && !e.shiftKey) accept(Math.max(0, chosen));
        else if (e.key === 'Enter' && chosen >= 0) accept(chosen);
        else if (e.key === 'ArrowDown') move((chosen + 1) % items.length);
        else if (e.key === 'ArrowUp' && chosen >= 0) move(chosen - 1);
        else if (e.key === 'Escape') {
          hidden = last;
          show(null);
        } else return false;
        e.preventDefault();
        return true;
      },
      dispose() {
        cancelAnimationFrame(frame);
        for (const s of subs) s.dispose();
        term.textarea?.removeEventListener('blur', blur);
        prompt.dispose();
        if (last) putTypedLine(id, '');
        setOpen(null);
      },
    };
  });

  return { suggest, popup: open ? <CommandSuggestions items={open.items} chosen={open.chosen} spot={open.spot} onChoose={(i) => take.current(i)} /> : null };
}
