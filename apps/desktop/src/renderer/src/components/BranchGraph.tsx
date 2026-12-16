import { copyText } from '../lib/clipboard.ts';
import { Check, Copy, Ellipsis, GitBranch as GitBranchIcon, Maximize2, MessagesSquare, Pause, Play, RefreshCw } from 'lucide-react';
import { Badge, Button, cx, Spinner, Waiting } from '@ade/ui';
import type { GitBranch, GitCommit, GitGraph } from '@ade/contracts';
import { STATE_LABELS } from '@ade/session-core';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { host } from '../lib/bridge.ts';
import { layoutGraph, relativeTime, type GraphRow } from '../lib/git-graph.ts';
import { attempt, useStore } from '../lib/store.ts';
import { GraphLights } from './git/GraphLights.tsx';
import { useAnimations } from '../lib/animations.ts';
import { Modal } from './Modal.tsx';
import { Tooltip } from './Tooltip.tsx';
import { PageEmblem } from './ambient/PageEmblem.tsx';

/** Row height and lane width: in a side panel, and where the graph is the page's main part. */
const SIZES = { panel: { row: 28, lane: 14, dot: 4, line: 1 }, main: { row: 34, lane: 18, dot: 5, line: 0.7 } };
/** Labels shown on one row of the large graph; the rest are counted and named in a tooltip. */
const MAX_REFS = 3;
type Size = (typeof SIZES)['panel'];
const LIGHTS_KEY = 'ade.git.lights';
function lightsOn(): boolean {
  try {
    return localStorage.getItem(LIGHTS_KEY) !== 'off';
  } catch {
    return true;
  }
}
/** Lane colours within the three-colour palette: violet, white and their softer tones. */
const LANE_COLOURS = ['var(--accent)', 'var(--ink)', 'var(--accent-soft)', 'var(--ink-muted)'];
const colour = (lane: number) => LANE_COLOURS[lane % LANE_COLOURS.length]!;

function Lanes({ row, width, size }: { row: GraphRow; width: number; size: Size }) {
  const { row: ROW, lane: LANE, dot, line } = size;
  const x = (lane: number) => lane * LANE + LANE / 2;
  const mid = ROW / 2;
  // A curve with nothing to bend is drawn as a line, so it looks the same as the lines that pass by.
  const bend = (from: number, to: number, y: number) => (from === to ? `M ${x(from)} ${y} V ${y + mid}` : `M ${x(from)} ${y} C ${x(from)} ${y + mid / 2}, ${x(to)} ${y + mid / 2}, ${x(to)} ${y + mid}`);
  return (
    <svg width={width * LANE} height={ROW} aria-hidden="true" className="shrink-0 overflow-visible">
      {/* Quieter lines where lights run along them. */}
      <g opacity={line}>
      {row.through.map((l) => (
        <line key={`t${l}`} x1={x(l)} y1={0} x2={x(l)} y2={ROW} stroke={colour(l)} strokeWidth={1.5} />
      ))}
      {row.into.map((l) => (
        <path key={`i${l}`} d={bend(l, row.lane, 0)} fill="none" stroke={colour(l)} strokeWidth={1.5} />
      ))}
      {row.out.map((l) => (
        <path key={`o${l}`} d={bend(row.lane, l, mid)} fill="none" stroke={colour(l)} strokeWidth={1.5} />
      ))}
      </g>
      <circle cx={x(row.lane)} cy={mid} r={row.commit.parents.length > 1 ? dot - 1 : dot} fill={row.commit.parents.length > 1 ? 'var(--bg)' : colour(row.lane)} stroke={colour(row.lane)} strokeWidth={2} />
    </svg>
  );
}

function RefChip({ r, sessionTitle }: { r: GitCommit['refs'][number]; sessionTitle?: string | undefined }) {
  if (r.kind === 'head') return <Badge tone="accent" className="shrink-0 font-semibold">HEAD</Badge>;
  return (
    <Tooltip label={sessionTitle ? `${r.name} · session: ${sessionTitle}` : r.name}><Badge tone={r.kind === 'local' ? 'accent' : 'neutral'} className={cx('max-w-48 min-w-0 font-mono text-[11px]', r.kind === 'remote' && 'border-dashed')}>
      {r.kind === 'tag' ? 'tag ' : ''}
      <span className="truncate">{r.name}</span>
    </Badge></Tooltip>
  );
}

/**
 * HI-12: the repository's branches as a commit graph: lanes and merges, branch, remote and tag labels, which session
 * owns a branch and how far each is ahead of or behind the checkout. It only shows; what can be done is the page's (HI-18).
 */
export function BranchGraph({
  workspaceId,
  highlight,
  expandable = true,
  details = true,
  selected: controlled,
  onSelect,
  branchList = true,
  remotesAtFirst = false,
  onGraph,
  target,
  onMenu,
  quiet = false,
  main = false,
}: {
  workspaceId: string;
  highlight?: string | null | undefined;
  expandable?: boolean;
  /** Show the small details box under the graph (off where a page shows details beside it). */
  details?: boolean;
  /** Controlled selection, for pages that show the selected commit elsewhere. */
  selected?: string | null;
  onSelect?: (hash: string | null) => void;
  /** Off where the page lists the branches itself. */
  branchList?: boolean;
  /** Start with remote branches shown. */
  remotesAtFirst?: boolean;
  /** HI-18: called with each graph that loads, for a page that lists its branches elsewhere. */
  onGraph?: (graph: GitGraph) => void;
  /** HI-18: a commit to select and scroll to; a new `n` asks again. */
  target?: { hash: string; n: number } | null;
  /** HI-18: the page shows something other than a commit, so the graph selects nothing by itself. */
  quiet?: boolean;
  /** The graph is the page's main part: larger, with lights that climb its branches (HI-12). */
  main?: boolean;
  /** HI-18: the right-click menu of a commit; also the visible button on the selected row. */
  onMenu?: (e: React.MouseEvent<HTMLElement>, commit: GitCommit) => void;
}) {
  const size = main ? SIZES.main : SIZES.panel;
  const [lights, setLights] = useState(lightsOn);
  // The switch in Settings stops every lasting animation, this one too (PL-17).
  const animations = useAnimations((a) => a.on);
  const toggleLights = () => {
    setLights(!lights);
    try {
      localStorage.setItem(LIGHTS_KEY, lights ? 'off' : 'on');
    } catch {
      // Storage can be unavailable; the choice then lasts until the page closes.
    }
  };
  const [remotes, setRemotes] = useState(remotesAtFirst);
  const [graph, setGraph] = useState<GitGraph | null>(null);
  const [loading, setLoading] = useState(false);
  const [own, setOwn] = useState<string | null>(null);
  const selected = controlled !== undefined ? controlled : own;
  const setSelected = useCallback(
    (hash: string | null) => {
      setOwn(hash);
      onSelect?.(hash);
    },
    [onSelect],
  );
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const parentRef = useRef<HTMLDivElement>(null);
  const selectSession = useStore((s) => s.selectSession);
  // Reload when any session in the workspace changes state (a turn ends, a branch lands).
  const sessionKey = useStore((s) =>
    Object.values(s.sessions)
      .filter((x) => x.workspaceId === workspaceId)
      .map((x) => `${x.id}:${x.state}`)
      .join('|'),
  );

  /** The first load failed; the graph area says so instead of waiting for ever. */
  const [failed, setFailed] = useState(false);
  /** Only the newest request counts: a slow answer may be for the repository shown before. */
  const asked = useRef(0);
  const load = useCallback(async () => {
    const mine = ++asked.current;
    setLoading(true);
    const g = await attempt(() => host.call('git.graph', { workspaceId, limit: 400, remotes }));
    if (mine !== asked.current) return;
    setLoading(false);
    setFailed(!g);
    if (!g) return;
    setGraph(g);
    onGraph?.(g);
  }, [workspaceId, remotes, onGraph]);
  // HI-18: an action of the Git page moved a branch, or another tool did while the window was away.
  useEffect(() => {
    const off = host.on('git.changed', (e) => e.workspaceId === workspaceId && void load());
    const back = () => void load();
    window.addEventListener('focus', back);
    return () => {
      off();
      window.removeEventListener('focus', back);
    };
  }, [load, workspaceId]);
  // Another repository waits for its own graph rather than showing the last one.
  useEffect(() => {
    asked.current++;
    setGraph(null);
    setFailed(false);
  }, [workspaceId]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 300);
    return () => clearTimeout(t);
  }, [load, sessionKey]);

  const { rows, width } = useMemo(() => layoutGraph(graph?.commits ?? []), [graph]);
  const index = useMemo(() => new Map(rows.map((r, i) => [r.commit.hash, i])), [rows]);
  const sessionByBranch = useMemo(() => new Map((graph?.branches ?? []).filter((b) => b.session).map((b) => [b.name, b.session!])), [graph]);
  const virtualizer = useVirtualizer({ count: rows.length, getScrollElement: () => parentRef.current, estimateSize: () => size.row, overscan: 12, getItemKey: (i) => rows[i]?.commit.hash ?? i });

  const jump = (hash: string) => {
    const i = index.get(hash);
    setSelected(hash);
    if (i !== undefined) virtualizer.scrollToIndex(i, { align: 'center' });
  };
  // Show the selected session's branch when it first appears.
  // Asked for from elsewhere (a branch in the list, a parent link, a search result).
  useEffect(() => {
    const i = target ? index.get(target.hash) : undefined;
    if (i !== undefined) virtualizer.scrollToIndex(i, { align: 'auto' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);
  const highlightHead = highlight ? graph?.branches.find((b) => b.name === highlight)?.head : undefined;
  useEffect(() => {
    if (highlightHead && !quiet) jump(highlightHead);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlightHead]);
  // With nothing selected yet (or the selection gone after a reload), a controlled graph starts at HEAD.
  useEffect(() => {
    if (!onSelect || !graph?.commits.length) return;
    // A stash or an old commit the page shows is not in the graph; it stays.
    if (quiet || (selected && (index.has(selected) || onGraph))) return;
    if (highlightHead && index.has(highlightHead)) return;
    setSelected(graph.head && index.has(graph.head) ? graph.head : graph.commits[0]!.hash);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph]);

  // Keyboard: the menu key (or Shift F10) opens the selected commit's menu; arrows move the selection, Page Up and Down by ten, Home and End to the ends.
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!rows.length) return;
    if (onMenu && selected && (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey))) {
      const button = parentRef.current?.querySelector<HTMLElement>(`#commit-${selected} button`);
      if (button) {
        e.preventDefault();
        button.click();
      }
      return;
    }
    const at = selected ? (index.get(selected) ?? -1) : -1;
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 }[e.key];
    let next: number | null = null;
    if (step !== undefined) next = at === -1 ? 0 : Math.min(rows.length - 1, Math.max(0, at + step));
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = rows.length - 1;
    if (next === null) return;
    e.preventDefault();
    const hash = rows[next]!.commit.hash;
    setSelected(hash);
    virtualizer.scrollToIndex(next, { align: 'auto' });
  };

  const commit = selected ? graph?.commits.find((c) => c.hash === selected) : undefined;
  const branchesHere = (b: GitBranch) => (b.ahead === null ? null : b.ahead === 0 && b.behind === 0 ? 'same as HEAD' : [b.ahead ? `${b.ahead} ahead` : '', b.behind ? `${b.behind} behind` : ''].filter(Boolean).join(' · '));

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex min-h-8 items-center gap-2 text-[12px]">
          <input type="checkbox" checked={remotes} onChange={(e) => setRemotes(e.target.checked)} className="size-4 accent-[var(--color-accent)]" />
          Remote branches
        </label>
        {main ? <PageEmblem tab="git" className="ml-auto" /> : null}
        <div className="ml-auto flex gap-1">
          {main && animations ? (
            <Tooltip label={lights ? 'Pause the moving lights' : 'Play the moving lights'}>
              <Button size="icon" variant="ghost" aria-label={lights ? 'Pause the moving lights' : 'Play the moving lights'} onClick={toggleLights}>
                {lights ? <Pause className="size-4" aria-hidden="true" /> : <Play className="size-4" aria-hidden="true" />}
              </Button>
            </Tooltip>
          ) : null}
          <Tooltip label="Refresh branches">
            <Button size="icon" variant="ghost" aria-label="Refresh branches" onClick={() => void load()}>
              {loading ? <Spinner /> : <RefreshCw className="size-4" aria-hidden="true" />}
            </Button>
          </Tooltip>
          {expandable ? (
            <Tooltip label="Open in a larger view">
              <Button size="icon" variant="ghost" aria-label="Open the branch graph in a larger view" onClick={() => setExpanded(true)}>
                <Maximize2 className="size-4" aria-hidden="true" />
              </Button>
            </Tooltip>
          ) : null}
        </div>
      </div>

      {branchList ? (
      <details open className="shrink-0">
        <summary className="cursor-pointer text-[12px] font-semibold text-ink-muted">Branches ({graph?.branches.length ?? 0})</summary>
        <ul className="m-0 mt-1 flex max-h-40 list-none flex-col gap-0.5 overflow-auto p-0" aria-label="Branches">
          {(graph?.branches ?? []).map((b) => (
            <li key={`${b.kind}:${b.name}`}>
              <button
                type="button"
                onClick={() => jump(b.head)}
                className={cx('flex min-h-7 w-full items-center gap-2 rounded-[var(--radius-small)] px-1.5 text-left text-[12px] hover:bg-surface-raised', highlight === b.name && 'bg-accent-tint')}
              >
                <GitBranchIcon className={cx('size-3.5 shrink-0', b.current ? 'text-accent' : 'text-ink-muted')} aria-hidden="true" />
                <span className={cx('min-w-0 truncate font-mono', b.current && 'font-semibold')}>{b.name}</span>
                {b.current ? <Badge tone="accent">current</Badge> : null}
                {b.kind === 'remote' ? <Badge className="border-dashed">remote</Badge> : null}
                {b.session ? (
                  <Tooltip label={`Session: ${b.session.title}`}><Badge className="max-w-40">
                    <span className="truncate">{b.session.title}</span> · {STATE_LABELS[b.session.state]}
                  </Badge></Tooltip>
                ) : null}
                <span className="ml-auto shrink-0 text-ink-muted">{branchesHere(b)}</span>
              </button>
            </li>
          ))}
        </ul>
      </details>
      ) : null}

      <div
        ref={parentRef}
        role="listbox"
        aria-label="Commit graph"
        tabIndex={0}
        aria-activedescendant={selected && index.has(selected) ? `commit-${selected}` : undefined}
        onKeyDown={onKeyDown}
        className="min-h-32 flex-1 overflow-auto rounded-[var(--radius)] border border-line bg-bg outline-none focus-visible:border-accent"
      >
        {graph && !rows.length ? <p className="m-3 text-ink-muted">This repository has no commits yet.</p> : null}
        {!graph && !failed ? (
          <div className="flex h-full min-h-32 items-center justify-center" data-testid="git-loading">
            <Waiting className="text-[13px]">Loading the branch graph…</Waiting>
          </div>
        ) : null}
        {!graph && failed ? <p className="m-3 text-ink-muted">The branch graph could not be loaded. Press Refresh branches to try again.</p> : null}
        <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
          {main && rows.length ? (
            <GraphLights rows={rows} head={graph?.head ? index.get(graph.head) : undefined} scroller={parentRef} rowHeight={size.row} laneWidth={size.lane} width={width} playing={lights && animations} />
          ) : null}
          {virtualizer.getVirtualItems().map((v) => {
            const row = rows[v.index]!;
            const c = row.commit;
            return (
              <div
                key={v.key}
                id={`commit-${c.hash}`}
                role="option"
                aria-label={`${c.subject}, ${c.hash.slice(0, 7)}`}
                aria-selected={selected === c.hash}
                onClick={() => setSelected(c.hash)}
                onContextMenu={
                  onMenu
                    ? (e) => {
                        setSelected(c.hash);
                        onMenu(e, c);
                      }
                    : undefined
                }
                className={cx('absolute left-0 flex w-full cursor-pointer items-center gap-2 pr-2 pl-3.5 hover:bg-surface-raised', main ? 'text-[13px]' : 'text-[12px]', selected === c.hash && 'bg-accent-tint shadow-[inset_3px_0_0_var(--accent)]')}
                style={{ height: size.row, transform: `translateY(${v.start}px)` }}
              >
                {/* The text follows the lines of its own row, so one wide stretch does not push every row aside. */}
                <Lanes row={row} width={main ? Math.max(2, row.lane + 1, ...[...row.through, ...row.into, ...row.out].map((l) => l + 1)) : width} size={size} />
                {c.refs.length ? (
                  <span className={cx('flex gap-1', main ? 'max-w-[55%] min-w-0 overflow-hidden' : 'shrink-0')}>
                    {(main ? c.refs.slice(0, MAX_REFS) : c.refs).map((r) => (
                      <RefChip key={`${r.kind}:${r.name}`} r={r} sessionTitle={sessionByBranch.get(r.name)?.title} />
                    ))}
                  </span>
                ) : null}
                {main && c.refs.length > MAX_REFS ? (
                  <Tooltip label={c.refs.slice(MAX_REFS).map((r) => r.name).join(', ')}>
                    <span className="shrink-0 text-[12px] text-ink-muted">+{c.refs.length - MAX_REFS} more</span>
                  </Tooltip>
                ) : null}
                <span className="min-w-0 flex-1 truncate">{c.subject}</span>
                <span className="hidden shrink-0 text-ink-muted sm:inline">{relativeTime(c.time)}</span>
                {onMenu && selected === c.hash ? (
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label={`Actions for ${c.hash.slice(0, 7)}`}
                    className="flex size-6 shrink-0 items-center justify-center rounded-[var(--radius-small)] hover:bg-surface-raised"
                    onClick={(e) => onMenu(e, c)}
                  >
                    <Ellipsis className="size-4" aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
        {graph?.truncated ? <p className="m-2 text-[12px] text-ink-muted">Showing the newest {graph.commits.length} commits.</p> : null}
      </div>

      {details && commit ? (
        <section aria-label="Commit details" className="flex shrink-0 flex-col gap-1 rounded-[var(--radius)] border border-line bg-surface-sunken p-2 text-[12px]">
          <span className="font-semibold">{commit.subject}</span>
          <span className="text-ink-muted">
            {commit.author} · {new Date(commit.time * 1000).toLocaleString('en-GB')}
          </span>
          <span className="flex items-center gap-1 font-mono">
            {commit.hash}
            <Tooltip label="Copy commit hash">
              <Button
                size="icon"
                variant="ghost"
                aria-label="Copy commit hash"
                onClick={() =>
                  void copyText(commit.hash, 'Commit hash copied.').then((ok) => {
                    if (!ok) return;
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1200);
                  })
                }
              >
                {copied ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
              </Button>
            </Tooltip>
          </span>
          {commit.parents.length ? (
            <span className="flex flex-wrap items-center gap-1 text-ink-muted">
              {commit.parents.length > 1 ? 'Merge of' : 'Parent'}
              {commit.parents.map((p) => (
                <button key={p} type="button" className="rounded-[var(--radius-small)] px-1 font-mono text-ink hover:bg-surface-raised" onClick={() => jump(p)}>
                  {p.slice(0, 7)}
                </button>
              ))}
            </span>
          ) : null}
          {commit.refs
            .filter((r) => r.kind === 'local' && sessionByBranch.has(r.name))
            .map((r) => {
              const s = sessionByBranch.get(r.name)!;
              return (
                <Button icon={<MessagesSquare className="size-4" aria-hidden="true" />} key={r.name} size="dense" className="self-start" onClick={() => selectSession(s.id)}>
                  Open session: {s.title}
                </Button>
              );
            })}
        </section>
      ) : null}

      {expandable ? (
        <Modal open={expanded} onOpenChange={setExpanded} title="Branches" description="Every branch of this repository, newest commits first. Session branches show their session." wide>
          <div className="flex h-[65vh] flex-col">
            <BranchGraph workspaceId={workspaceId} highlight={highlight} expandable={false} />
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
