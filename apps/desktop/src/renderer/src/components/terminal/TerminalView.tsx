import { FitAddon } from '@xterm/addon-fit';
import { palette } from '@ade/ui';
import { SearchAddon } from '@xterm/addon-search';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { pty } from '../../lib/bridge.ts';
import { useStore } from '../../lib/store.ts';
import { commandLineAt, destructiveReason, isMultiLinePaste } from '../../lib/terminal-intel.ts';
import { scrollback, subscribeData } from '../../lib/terminals.ts';
import { terminalShortcut } from '../../lib/terminal-shortcuts.ts';
import { pageForShiftKey } from '../../lib/pages.ts';
import { shortcut } from '../../lib/shortcuts.ts';
import { Tooltip } from '../Tooltip.tsx';
import { useCommandSuggestions } from './use-command-suggestions.tsx'; // SM-24

// Terminal output stays inside black, white and violet: every ANSI hue maps onto them.
const THEME = {
  background: palette.surfaceSunken,
  foreground: palette.inkSoft,
  cursor: palette.accent,
  cursorAccent: palette.surfaceSunken,
  selectionBackground: palette.selection,
  black: palette.surfaceSunken,
  brightBlack: palette.inkFaint,
  red: palette.white,
  brightRed: palette.white,
  green: palette.accentSoft,
  brightGreen: palette.accentSoft,
  yellow: palette.attention,
  brightYellow: palette.attention,
  blue: palette.accent,
  brightBlue: palette.accentSoft,
  magenta: palette.accent,
  brightMagenta: palette.accentSoft,
  cyan: palette.inkMuted,
  brightCyan: palette.ink,
  white: palette.inkSoft,
  brightWhite: palette.white,
};

const ICON_BUTTON =
  'flex min-h-8 min-w-8 items-center justify-center rounded-[var(--radius-small)] text-ink-muted transition-colors duration-150 ease-out hover:text-ink focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50 disabled:hover:text-ink-muted';

/** TM-01: one xterm per pty, WebGL when available, with search and resize. */
export function TerminalView({ id, autoFocus }: { id: string; autoFocus?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const [search, setSearch] = useState<string | null>(null);
  const { suggest, popup } = useCommandSuggestions(id);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const term = new Terminal({
      fontFamily: "'JetBrains Mono', ui-monospace, monospace",
      fontSize: 12.5,
      theme: THEME,
      cursorBlink: true,
      scrollback: 10_000,
      allowProposedApi: true,
    });
    const fit = new FitAddon();
    const searchAddon = new SearchAddon();
    searchRef.current = searchAddon;
    term.loadAddon(fit);
    term.loadAddon(searchAddon);
    term.open(el);
    const suggesting = suggest.current(term, el);
    try {
      term.loadAddon(new WebglAddon());
    } catch {
      // Falls back to the DOM renderer.
    }
    const replay = scrollback(id);
    // Old output can hold questions a program once asked the terminal. The answers must not be typed into the shell now.
    let replaying = !!replay;
    if (replay) term.write(replay, () => (replaying = false));
    const off = subscribeData(id, (d) => term.write(d));
    const input = term.onData((data) => {
      if (!replaying) void pty.call('pty.write', { id, data });
    });
    let confirmed = false;
    term.attachCustomKeyEventHandler((e) => {
      // SM-19 to SM-21: the app handles these (the event still bubbles to the window); the shell never sees them.
      // HI-14: Ctrl Shift S opens the Scorecard; the shell would read it as Ctrl S (XOFF) and stop output.
      if (terminalShortcut(e) || pageForShiftKey(e)) return false;
      if (e.type === 'keydown' && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        setSearch('');
        return false;
      }
      if (suggesting.onKey(e)) return false;
      // SM-14: Enter on a destructive command line asks first. The line is read from the terminal buffer.
      if (e.type === 'keydown' && e.key === 'Enter' && !e.shiftKey && !confirmed) {
        // The whole line: a long command wraps over several rows.
        const line = commandLineAt(term.buffer.active);
        const why = destructiveReason(line);
        if (why) {
          // Or this same key press goes on to the question's own button and answers it.
          e.preventDefault();
          if (e.repeat) return false;
          useStore.getState().ask({
            title: 'Run a destructive command?',
            body: `This command ${why}:\n${line.trim().slice(0, 300)}`,
            confirmLabel: 'Run it',
            danger: true,
            onConfirm: () => {
              confirmed = true;
              void pty.call('pty.write', { id, data: '\r' });
              setTimeout(() => (confirmed = false), 0);
              term.focus();
            },
          });
          return false;
        }
      }
      return true;
    });
    // SM-14: a multi-line paste asks before it runs several commands at once.
    const onPaste = (e: ClipboardEvent) => {
      const text = e.clipboardData?.getData('text') ?? '';
      const paste = () => {
        term.paste(text);
        term.focus();
      };
      if (!isMultiLinePaste(text)) {
        // A line end at the end runs the line at once in a shell that does not tell pasting from typing.
        const why = /[\r\n]$/.test(text) && !term.modes.bracketedPasteMode ? destructiveReason(`${commandLineAt(term.buffer.active)}${text.trimEnd()}`) : null;
        if (!why) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        useStore.getState().ask({ title: 'Run a destructive command?', body: `Pasting this runs it, and it ${why}:\n${text.trim().slice(0, 300)}`, confirmLabel: 'Paste and run', danger: true, onConfirm: paste });
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      useStore.getState().ask({
        title: 'Paste several lines?',
        body: `Pasting ${text.trim().split(/\r\n|\r|\n/).length} lines may run each one as a command:\n${text.slice(0, 400)}`,
        confirmLabel: 'Paste',
        onConfirm: paste,
      });
    };
    el.addEventListener('paste', onPaste, true);
    const resize = () => {
      try {
        fit.fit();
        void pty.call('pty.resize', { id, cols: Math.max(2, term.cols), rows: Math.max(2, term.rows) });
      } catch {
        // not visible yet
      }
    };
    const ro = new ResizeObserver(() => resize());
    ro.observe(el);
    resize();
    if (autoFocus) term.focus();
    return () => {
      el.removeEventListener('paste', onPaste, true);
      ro.disconnect();
      off();
      input.dispose();
      suggesting.dispose();
      term.dispose();
    };
  }, [id, autoFocus, suggest]);

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-surface-sunken">
      {search !== null ? (
        <div className="absolute top-1 right-2 z-10 flex items-center gap-1 rounded-[var(--radius-small)] border border-line bg-surface p-1">
          <label htmlFor={`search-${id}`} className="sr-only">
            Search the terminal
          </label>
          <input
            id={`search-${id}`}
            autoFocus
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              searchRef.current?.findNext(e.target.value, { incremental: true });
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') searchRef.current?.[e.shiftKey ? 'findPrevious' : 'findNext'](search);
              if (e.key === 'Escape') setSearch(null);
            }}
            placeholder="Search"
            className="min-h-8 w-48 rounded-[var(--radius-small)] border border-line-control bg-bg px-2 font-mono text-[12px] text-ink focus:border-accent focus:outline-none"
          />
          <Tooltip label="Previous match" shortcut={shortcut('terminal.search.previous').label}>
            <button
              type="button"
              className={ICON_BUTTON}
              aria-label="Previous match"
              aria-keyshortcuts={shortcut('terminal.search.previous').aria}
              disabled={!search}
              onClick={() => searchRef.current?.findPrevious(search)}
            >
              <ChevronUp className="size-4" aria-hidden="true" />
            </button>
          </Tooltip>
          <Tooltip label="Next match" shortcut={shortcut('terminal.search.next').label}>
            <button
              type="button"
              className={ICON_BUTTON}
              aria-label="Next match"
              aria-keyshortcuts={shortcut('terminal.search.next').aria}
              disabled={!search}
              onClick={() => searchRef.current?.findNext(search)}
            >
              <ChevronDown className="size-4" aria-hidden="true" />
            </button>
          </Tooltip>
          <Tooltip label="Close search" shortcut="Esc">
            <button type="button" className={ICON_BUTTON} aria-label="Close search" onClick={() => setSearch(null)}>
              <X className="size-4" aria-hidden="true" />
            </button>
          </Tooltip>
        </div>
      ) : (
        // TM-01: the way into search without the key; it sits in the corner, clear of the prompt line.
        <Tooltip label="Search the terminal" shortcut={shortcut('terminal.search').label} side="left">
          <button
            type="button"
            className={`absolute top-1 right-3 z-10 border border-line bg-surface ${ICON_BUTTON}`}
            aria-label="Search the terminal"
            aria-keyshortcuts={shortcut('terminal.search').aria}
            onClick={() => setSearch('')}
          >
            <Search className="size-4" aria-hidden="true" />
          </button>
        </Tooltip>
      )}
      <div ref={ref} data-terminal={id} className="min-h-0 flex-1" />
      {popup}
    </div>
  );
}
