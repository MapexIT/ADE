import { ChevronLeft, ChevronRight, ClipboardPaste, Copy, CornerUpRight, Search } from 'lucide-react';
import { Badge, Button, cx } from '@ade/ui';
import type { CommandOutput, CommandRun, CommandSearchInput, CommandSearchResult, CommandSource } from '@ade/contracts';
import { maybeTitle } from '@ade/session-core';
import { clipLine, findInOutput, searchWords, splitLines, wordRanges, type Range } from '@ade/shell-integration/command-search';
import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { DISPLAY_LINE, selectLines } from '../../lib/block-filter.ts';
import { host, platform, pty } from '../../lib/bridge.ts';
import { copyText } from '../../lib/clipboard.ts';
import { closeCommandSearch, filterFor, resultSections, searchRunning, useCommandSearch, type FoundItem, type SearchWhere } from '../../lib/command-search.ts';
import { duration } from '../../lib/format.ts';
import { runInTerminal } from '../../lib/guards.ts';
import { attempt, useStore } from '../../lib/store.ts';
import { terminalWorkspace } from '../../lib/telegram-alert-state.ts';
import { useTerminals } from '../../lib/terminals.ts';
import { ClearHistoryButton, DeleteEntryButton } from '../ClearHistoryButton.tsx';
import { inputClass, Modal } from '../Modal.tsx';
import { Tooltip } from '../Tooltip.tsx';

const SOURCE_LABEL: Record<CommandSource, string> = { terminal: 'Terminal', run: 'Run', agent: 'Agent', powershell: 'PowerShell history', bash: 'Bash history' };
const NO_OUTPUT: Record<CommandSource, string> = {
  terminal: 'No output is kept for this run. It printed nothing, it ran before ADE kept output, or its output was cleared.',
  run: 'The output of a run is in Run history.',
  agent: 'What an agent’s command printed is in its session.',
  powershell: 'PowerShell saves the commands, not what they printed.',
  bash: 'Bash saves the commands, not what they printed.',
};
const WHERE: { id: SearchWhere; label: string }[] = [
  { id: 'all', label: 'Everything' },
  { id: 'command', label: 'Commands' },
  { id: 'output', label: 'Output' },
];
type Scope = 'terminal' | 'workspace' | 'every';
/** Lines drawn in the preview; the rest is counted. */
const PREVIEW_LINES = 600;

const chip = (on: boolean) =>
  cx('min-h-8 rounded-[var(--radius-small)] border px-2.5 text-[12.5px] transition-colors duration-150 ease-out', on ? 'border-accent bg-accent-tint font-semibold text-ink' : 'border-line text-ink-muted hover:text-ink');

function when(at: string): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}, ${time}`;
}

function Marked({ text, ranges }: { text: string; ranges: readonly Range[] }) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const [a, b] of ranges) {
    if (a > at) parts.push(text.slice(at, a));
    parts.push(
      <mark key={a} className="rounded-[2px] bg-accent-tint font-semibold text-ink underline decoration-accent decoration-2 underline-offset-2">
        {text.slice(a, b)}
      </mark>,
    );
    at = b;
  }
  parts.push(text.slice(at));
  return <>{parts}</>;
}

const ended = (r: CommandRun, running: boolean) => (running ? 'running' : r.exitCode === null ? null : `exit ${r.exitCode}`);

/** The commands that still run in the terminals of this scope, with their output so far. */
async function runningNow(scope: Scope, terminalId: string | null) {
  const { terminals } = useTerminals.getState();
  const s = useStore.getState();
  const mine = Object.values(terminals).filter((t) => t.smart && !t.exited && (scope === 'every' || (scope === 'terminal' ? t.id === terminalId : terminalWorkspace(t, s.sessions, s.workspaces, platform()) === s.workspaceId)));
  const lists = await Promise.all(mine.map(async (terminal) => (await pty.call('pty.blocks', { id: terminal.id }).catch(() => [])).filter((b) => b.endedAt === null).map((block) => ({ terminal, block }))));
  return lists.flat();
}

/** SM-11: one search over what was typed and what it printed, in every terminal, run, worktree and session. */
export function CommandSearchDialog() {
  const open = useCommandSearch((s) => s.open);
  return (
    <Modal open={open} onOpenChange={(o) => !o && closeCommandSearch()} title="Command history" description="Finds commands by their text and by what they printed, also after a restart and while they still run." wide="full">
      {open ? <CommandSearch /> : null}
    </Modal>
  );
}

function CommandSearch() {
  const terminalId = useCommandSearch((s) => s.terminalId);
  const workspaceId = useStore((s) => s.workspaceId);
  const sessions = useStore((s) => s.sessions);
  const terminal = useTerminals((t) => (terminalId ? t.terminals[terminalId] : undefined));
  const pasteTo = terminal && !terminal.exited && terminal.kind !== 'agent-ui' ? terminal.id : null;
  const [query, setQuery] = useState('');
  const [where, setWhere] = useState<SearchWhere>('all');
  const [chosenScope, setScope] = useState<Scope>('workspace');
  const scope: Scope = chosenScope === 'workspace' && !workspaceId ? 'every' : chosenScope;
  const [failed, setFailed] = useState(false);
  const [everyCommand, setEveryCommand] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const [result, setResult] = useState<{ query: string; found: CommandSearchResult; live: ReturnType<typeof searchRunning> } | null>(null);
  const [error, setError] = useState(false);
  /** The row Up and Down choose and Enter pastes, as at a shell prompt. */
  const [sel, setSel] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  /** Enter came before its results: the first of them is pasted when they are there. */
  const early = useRef<string | null>(null);

  useEffect(() => {
    let live = true;
    const input: CommandSearchInput = { query, ...(scope === 'terminal' && terminalId ? { terminalId } : scope === 'workspace' && workspaceId ? { workspaceId } : {}), ...(failed ? { failed } : {}) };
    // A moment after typing stops; the recent commands are there at once.
    const t = setTimeout(
      () => {
        first.current = false;
        void Promise.all([host.call('history.search', input), runningNow(scope, terminalId)])
          .then(([found, running]) => {
            if (!live) return;
            setError(false);
            setResult({ query, found, live: searchRunning(running, input) });
          })
          .catch(() => live && setError(true));
      },
      first.current ? 0 : 90,
    );
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query, scope, failed, workspaceId, terminalId, epoch]);

  useEffect(() => {
    setSel(0);
    setEveryCommand(false);
    listRef.current?.scrollTo({ top: 0 });
  }, [query, where, scope, failed]);

  const sections = useMemo(() => (result ? resultSections(result.found, result.live, where, everyCommand) : []), [result, where, everyCommand]);
  const items = useMemo(() => sections.flatMap((s) => s.items), [sections]);
  const at = Math.min(sel, items.length - 1);
  const chosen = items[at];
  const words = useMemo(() => searchWords(result?.query ?? ''), [result]);

  const paste = (item: FoundItem | undefined) => {
    if (!pasteTo || !item) return;
    runInTerminal(pasteTo, item.command, { enter: false });
    closeCommandSearch();
  };
  /** HI-13: forgets terminal commands (one, or all in this scope). Runs and agent commands go with their run or session. */
  const forget = async (commands?: string[]) => {
    const res = await attempt(() => host.call('history.clear', { ...(scope === 'every' || !workspaceId ? {} : { workspaceId }), ...(commands ? { commands } : {}) }));
    if (!res) return;
    if (!commands) useStore.getState().toast(res.deleted === 1 ? 'Forgot 1 terminal command.' : `Forgot ${res.deleted} terminal commands.`);
    setEpoch((n) => n + 1);
  };
  useEffect(() => {
    if (!result || early.current !== result.query || result.query !== query) return;
    early.current = null;
    paste(items[0]);
    // Only new results answer an early Enter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);
  const move = (to: number) => {
    const next = Math.max(0, Math.min(items.length - 1, to));
    setSel(next);
    listRef.current?.querySelector(`[data-row="${next}"]`)?.scrollIntoView({ block: 'nearest' });
  };

  let row = -1;
  return (
    <div className="flex flex-col gap-3">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-muted" aria-hidden="true" />
        <input
          id="history-q"
          aria-label="Search commands and output"
          autoFocus
          spellCheck={false}
          maxLength={500}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 }[e.key];
            if (step) {
              e.preventDefault();
              move(at + step);
            } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (result?.query === query) paste(chosen);
              else early.current = query;
            }
          }}
          aria-describedby="history-keys"
          placeholder="For example: pnpm EADDRINUSE"
          className={cx(inputClass, 'w-full pl-9 font-mono')}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Search in" className="flex gap-1">
          {WHERE.map((w) => (
            <button key={w.id} type="button" aria-pressed={where === w.id} className={chip(where === w.id)} onClick={() => setWhere(w.id)}>
              {w.label}
            </button>
          ))}
        </div>
        <button type="button" aria-pressed={failed} className={chip(failed)} onClick={() => setFailed(!failed)}>
          Failed only
        </button>
        <label htmlFor="history-scope" className="sr-only">
          Where the commands ran
        </label>
        <select id="history-scope" value={scope} onChange={(e) => setScope(e.target.value as Scope)} className="min-h-8 rounded-[var(--radius-small)] border border-line-control bg-bg px-2 text-[12.5px] text-ink focus:border-accent focus:outline-none">
          {terminal?.smart ? <option value="terminal">This terminal</option> : null}
          {workspaceId ? <option value="workspace">This repository</option> : null}
          <option value="every">Every repository</option>
        </select>
        <span className="ml-auto" />
        {result?.found.commands.some((r) => r.source === 'terminal') && scope !== 'terminal' ? <ClearHistoryButton confirmLabel="Forget terminal commands and output" onConfirm={() => forget()} /> : null}
      </div>
      <p id="history-keys" className="m-0 text-[12px] text-ink-muted">
        Every word has to match, in any order; &quot;quotes&quot; keep words together. Up and Down choose{pasteTo ? ', Enter pastes without running' : ''}.
      </p>
      <p role="status" className="sr-only">
        {result ? (items.length ? sections.map((s) => `${s.title}: ${s.count}${s.more ? ' or more' : ''}`).join('. ') : 'Nothing found.') : ''}
      </p>
      <div className="grid h-[calc(85vh-266px)] min-h-56 grid-cols-[minmax(0,5fr)_minmax(0,6fr)] gap-3">
        <div ref={listRef} className="flex min-h-0 flex-col gap-3 overflow-auto pr-1" data-testid="command-results">
          {error ? <p className="m-0 text-ink-muted">The search did not work. Type again to retry.</p> : null}
          {result && !items.length ? <Nothing query={result.query} where={where} scope={scope} failed={failed} widen={() => (setWhere('all'), setScope('every'), setFailed(false))} /> : null}
          {sections.map((s) => (
            <section key={s.key} aria-label={s.title} className="flex flex-col gap-1">
              <h3 className="m-0 flex items-center gap-2 text-[12px] font-semibold text-ink-muted">
                {s.title}
                <span className="font-normal">
                  {s.items.length < s.count ? `${s.items.length} of ` : ''}
                  {s.count}
                  {s.more ? '+' : ''}
                </span>
                {s.items.length < s.count ? (
                  <button type="button" className="font-normal text-accent-soft underline-offset-2 hover:underline" onClick={() => setEveryCommand(true)}>
                    Show all
                  </button>
                ) : null}
              </h3>
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {s.items.map((item) => {
                  row++;
                  const i = row;
                  return <Row key={`${item.source}:${item.command}:${item.running ? item.runs[0]!.blockId : ''}`} item={item} index={i} chosen={i === at} words={words} choose={() => setSel(i)} paste={() => paste(item)} />;
                })}
              </ul>
            </section>
          ))}
        </div>
        {chosen ? (
          <Preview
            key={`${chosen.source}:${chosen.command}:${chosen.runs[0]!.id ?? chosen.runs[0]!.blockId ?? ''}`}
            item={chosen}
            query={result?.query ?? ''}
            place={(r) => (r.sessionId ? (maybeTitle(sessions[r.sessionId]) ?? 'a session') : 'your checkout')}
            paste={pasteTo ? () => paste(chosen) : null}
            forget={() => void forget([chosen.command])}
          />
        ) : (
          <div className="rounded-[var(--radius-small)] border border-line bg-surface-sunken" />
        )}
      </div>
    </div>
  );
}

function Nothing({ query, where, scope, failed, widen }: { query: string; where: SearchWhere; scope: Scope; failed: boolean; widen: () => void }) {
  if (!query.trim() && where === 'output') return <p className="m-0 text-ink-muted">Type what a command printed to find it.</p>;
  return (
    <div className="flex flex-col items-start gap-2 text-ink-muted">
      <p className="m-0">{query.trim() ? 'No command or output has all of these words.' : 'No commands here yet.'}</p>
      {scope !== 'every' || where !== 'all' || failed ? (
        <Button size="dense" onClick={widen}>
          Search everything, in every repository
        </Button>
      ) : null}
    </div>
  );
}

function Row({ item, index, chosen, words, choose, paste }: { item: FoundItem; index: number; chosen: boolean; words: string[]; choose: () => void; paste: () => void }) {
  const run = item.runs[0]!;
  const end = ended(run, !!item.running);
  const saved = item.source === 'powershell' || item.source === 'bash';
  return (
    <li data-row={index} data-chosen={chosen || undefined} aria-current={chosen || undefined}>
      <button
        type="button"
        tabIndex={-1}
        onClick={choose}
        onDoubleClick={paste}
        className={cx('flex w-full flex-col gap-1 rounded-[var(--radius-small)] border px-2.5 py-1.5 text-left', chosen ? 'border-accent bg-accent-tint' : 'border-line hover:border-line-control')}
      >
        <span className="flex w-full items-center gap-2">
          <code className="min-w-0 flex-1 truncate font-mono text-[12.5px]">
            <Marked text={item.command} ranges={wordRanges(item.command, words)} />
          </code>
          {end && (item.running || run.exitCode !== 0) ? <Badge tone={item.running ? 'accent' : 'danger'}>{end}</Badge> : null}
        </span>
        {item.lines.map((l) => (
          <span key={l.n} className="flex w-full gap-2 font-mono text-[12px] text-ink-muted">
            <span className="shrink-0 select-none">{l.n}</span>
            <span className="min-w-0 truncate">
              <Marked text={l.text} ranges={l.ranges} />
            </span>
          </span>
        ))}
        <span className="text-[12px] text-ink-muted">
          {[SOURCE_LABEL[item.source], ...(saved ? [] : [when(run.at)]), ...(item.runCount > 1 ? [`${item.runCount} runs`] : []), ...(item.lineCount > item.lines.length ? [`${item.lineCount} lines match`] : [])].join(' · ')}
        </span>
      </button>
    </li>
  );
}

/** The chosen command, any of its runs, and what that run printed: the lines that match, or all of it. */
function Preview({ item, query, place, paste, forget }: { item: FoundItem; query: string; place: (r: CommandRun) => string; paste: (() => void) | null; forget: () => void }) {
  const [index, setIndex] = useState(0);
  const run = item.runs[Math.min(index, item.runs.length - 1)]!;
  const [loaded, setLoaded] = useState<{ id: string; output: CommandOutput | null } | null>(null);
  const [view, setView] = useState<'lines' | 'whole' | null>(null);
  const blocks = useTerminals((t) => (run.terminalId ? t.blocks[run.terminalId] : undefined));
  const inTerminal = !!run.blockId && !!blocks?.some((b) => b.id === run.blockId);

  useEffect(() => {
    if (!run.id || !run.hasOutput) return;
    const id = run.id;
    let live = true;
    void host.call('history.output', { id }).then((output) => live && setLoaded({ id, output })).catch(() => live && setLoaded({ id, output: null }));
    return () => {
      live = false;
    };
  }, [run.id, run.hasOutput]);

  const kept: CommandOutput | null = item.running ?? (loaded && loaded.id === run.id ? loaded.output : null);
  const loading = !item.running && run.hasOutput && loaded?.id !== run.id;
  // Long outputs are drawn after the keystroke, not before it.
  const drawnQuery = useDeferredValue(query);
  const drawn = useMemo(() => {
    if (!kept) return null;
    const words = searchWords(drawnQuery);
    const lines = splitLines(kept.output.trimEnd());
    const hit = findInOutput(kept.output, item.command, words);
    const byLine = new Map(hit?.lines.map((l) => [l.n, l.ranges]));
    const matching = hit ? selectLines(lines, (_l, i) => byLine.get(i + 1) ?? null, { invert: false, context: 2 }).rows : [];
    return { lines, count: hit?.count ?? 0, matching, byLine };
  }, [kept, drawnQuery, item.command]);
  const shown = view ?? (item.lineCount > 0 ? 'lines' : 'whole');
  const onlyLines = shown === 'lines' && !!drawn?.count;
  const rows = !drawn ? [] : onlyLines ? drawn.matching : drawn.lines.slice(0, PREVIEW_LINES).map((text, i) => ({ n: i + 1, text, hit: drawn.byLine.has(i + 1), gapBefore: false, ranges: drawn.byLine.get(i + 1) ?? [] }));
  const cut = drawn ? (onlyLines ? drawn.matching.length : drawn.lines.length) - PREVIEW_LINES : 0;

  const showInTerminal = () => {
    const { terminalId, blockId } = run;
    if (!terminalId || !blockId) return;
    closeCommandSearch();
    const jump = { terminalId, blockId, find: kept && !item.running ? filterFor(item.command, kept.output, query) : null };
    useTerminals.getState().reveal(terminalId);
    useCommandSearch.setState({ jump });
    // On a page that does not show this terminal, go to the one that does.
    setTimeout(() => {
      const here = [...document.querySelectorAll(`[data-blocks-for="${CSS.escape(terminalId)}"]`)].some((el) => el.getClientRects().length > 0);
      if (!here) useStore.getState().setTab('terminals');
      // Long enough for the page to open; a terminal shown again later does not jump.
      setTimeout(() => useCommandSearch.setState((s) => (s.jump === jump ? { jump: null } : {})), 1500);
    }, 60);
  };

  const end = ended(run, !!item.running);
  return (
    <section aria-label="Chosen command" className="flex min-h-0 min-w-0 flex-col rounded-[var(--radius-small)] border border-line bg-surface-sunken">
      <div className="flex flex-col gap-2 border-b border-line p-3">
        <code className="block max-h-20 overflow-auto font-mono text-[12.5px] break-words whitespace-pre-wrap text-ink">{item.command}</code>
        <p className="m-0 flex flex-wrap items-center gap-x-2 text-[12px] text-ink-muted">
          {end ? <span className={cx('font-semibold', run.exitCode ? 'text-danger' : 'text-accent-soft')}>{end}</span> : null}
          <span>
            {[...(run.durationMs !== null ? [duration(run.durationMs)] : []), ...(item.source === 'powershell' || item.source === 'bash' ? [SOURCE_LABEL[item.source]] : [`${item.running ? 'since ' : ''}${when(run.at)}`, place(run)]), ...(run.cwd ? [run.cwd] : [])].join(' · ')}
          </span>
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="dense" variant="primary" icon={<ClipboardPaste className="size-4" aria-hidden="true" />} disabled={!paste} onClick={() => paste?.()}>
            Paste
          </Button>
          {inTerminal ? (
            <Button size="dense" icon={<CornerUpRight className="size-4" aria-hidden="true" />} onClick={showInTerminal}>
              Show in terminal
            </Button>
          ) : null}
          <Button size="dense" icon={<Copy className="size-4" aria-hidden="true" />} onClick={() => void copyText(item.command)}>
            Copy command
          </Button>
          {kept ? (
            <Button size="dense" icon={<Copy className="size-4" aria-hidden="true" />} onClick={() => void copyText(kept.output)}>
              Copy output
            </Button>
          ) : null}
          {item.source === 'terminal' && !item.running ? <DeleteEntryButton label={`Forget ${item.command}`} onDelete={forget} /> : null}
        </div>
      </div>
      {item.runs.length > 1 || drawn?.count ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-1.5 text-[12px] text-ink-muted">
          {item.runs.length > 1 ? (
            <span className="flex items-center gap-1">
              <Tooltip label="Newer run">
                <Button size="icon" variant="ghost" aria-label="Newer run" disabled={index === 0} onClick={() => setIndex(index - 1)}>
                  <ChevronLeft className="size-4" aria-hidden="true" />
                </Button>
              </Tooltip>
              <span>
                Run {index + 1} of {item.runCount}
                {index === 0 ? ', the latest' : ''}
              </span>
              <Tooltip label="Older run">
                <Button size="icon" variant="ghost" aria-label="Older run" disabled={index >= item.runs.length - 1} onClick={() => setIndex(index + 1)}>
                  <ChevronRight className="size-4" aria-hidden="true" />
                </Button>
              </Tooltip>
            </span>
          ) : null}
          {drawn?.count ? (
            <span role="group" aria-label="Output shown" className="ml-auto flex gap-1">
              <button type="button" aria-pressed={onlyLines} className={chip(onlyLines)} onClick={() => setView('lines')}>
                {drawn.count.toLocaleString('en-GB')} {drawn.count === 1 ? 'line matches' : 'lines match'}
              </button>
              <button type="button" aria-pressed={!onlyLines} className={chip(!onlyLines)} onClick={() => setView('whole')}>
                All {drawn.lines.length.toLocaleString('en-GB')} lines
              </button>
            </span>
          ) : null}
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto p-3" tabIndex={0} role="region" aria-label="Output">
        {kept?.truncated ? <p className="m-0 mb-2 text-[12px] text-ink-muted">Only the end of this output was kept.</p> : null}
        {!kept ? (
          <p className="m-0 text-ink-muted">{loading ? 'Loading the output…' : NO_OUTPUT[item.source]}</p>
        ) : !drawn?.lines.length ? (
          <p className="m-0 text-ink-muted">{item.running ? 'It has not printed anything yet.' : NO_OUTPUT.terminal}</p>
        ) : (
          <ol className="m-0 flex list-none flex-col p-0 font-mono text-[12px]">
            {rows.slice(0, PREVIEW_LINES).map((full) => ({ ...full, ...clipLine(full, DISPLAY_LINE) })).map((r) => (
              <li key={r.n} className="flex flex-col">
                {r.gapBefore ? (
                  <span aria-hidden="true" className="pl-12 leading-4 text-ink-muted select-none">
                    …
                  </span>
                ) : null}
                <span className={cx('flex gap-3', r.hit && 'bg-accent-tint/40')}>
                  <span className="w-9 shrink-0 text-right text-ink-muted select-none">{r.n}</span>
                  <span className={cx('min-w-0 break-words whitespace-pre-wrap', r.hit ? 'text-ink' : 'text-ink-muted')}>
                    <Marked text={r.text} ranges={r.ranges} />
                  </span>
                </span>
              </li>
            ))}
          </ol>
        )}
        {cut > 0 ? <p className="m-0 mt-2 text-[12px] text-ink-muted">{cut.toLocaleString('en-GB')} more lines. Copy output has them all.</p> : null}
      </div>
    </section>
  );
}
