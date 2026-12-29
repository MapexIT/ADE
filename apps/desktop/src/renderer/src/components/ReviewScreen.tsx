import { releaseCli } from '../lib/handover.ts';
import { SessionLabel } from './SessionMark.tsx';
import { sessionNameNow } from '../lib/session-identity.ts';
import { Archive, Check, Columns2, ListChecks, FileInput, FileQuestion, GitCommitHorizontal, GitCompareArrows, GitPullRequestArrow, History, ListTree, MessageSquarePlus, MessagesSquare, MousePointerClick, Pencil, Rows2, SendHorizontal, Sparkles, Trash2, Undo2 } from 'lucide-react';
import { SafeDiffEditor as DiffEditor } from './SafeDiffEditor.tsx';
import { Badge, Button, cx, EmptyState, PageHeader, SectionLabel, ToggleButton } from '@ade/ui';
import { LOOP_NO_LAND, BENCH_NO_LAND, type DiffText, type PullRequestStatus, type ReviewAssessment, type TraceFile, type TraceLine } from '@ade/contracts';
import { baselineLandWarning, driftInvolves, givenTitle, isLive } from '@ade/session-core';
import { driftLandWarning, groupDrift, useDrift } from '../lib/drift.ts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type * as Monaco from 'monaco-editor';
import { host } from '../lib/bridge.ts';
import { agentLabel, joinPath, languageOf } from '../lib/format.ts';
import { EDITOR_OPTIONS } from '../lib/monaco.ts';
import { attempt, selectedSession, useStore } from '../lib/store.ts';
import { CHANGES_LOADING, TurnPicker, useChanges } from './Inspector.tsx';
import { AssistantPanel, BaseBanner, BatchReviewPanel, ChecksPanel, OpenReceipts, PullRequestButton, PullRequestPanel } from './ReviewExtras.tsx';
import { shortcut } from '../lib/shortcuts.ts';
import { landWarning, nextUnreviewed, receiptLandWarning, reviewActions, type ReviewStates } from '../lib/review.ts';
import { useReceipts } from '../lib/receipts.ts';
import { ReviewBadge, useReviewProgress } from './ReviewProgress.tsx';
import { PromptsList, TraceCard } from './ReviewTrace.tsx';
import { commentPrefill, gutterLabel, indexTrace, sameOrigin, traceLabel } from '../lib/trace.ts';
import { SensitiveMark, SensitiveSection, useSensitive } from './ReviewSensitive.tsx';
import { StaleReviewLine } from './session/StaleChip.tsx';
import { isOpen, sensitiveLandWarning, weightLabel } from '../lib/sensitive.ts';
import { useBaseline } from '../lib/baseline.ts';
import { useTurnFocus } from '../lib/turn-search.ts';
import { RepeatsGroupView, RepeatsSection, RestBadge, useRepeats } from './ReviewRepeats.tsx'; // RV-23
// RV-24
import { ReviewAcceptance } from './ReviewAcceptance.tsx';
import { acceptanceFocus, useAcceptance } from '../lib/acceptance.ts';
import { acceptanceLandWarning } from '@ade/session-core';
// RV-25
import { ReviewCoverage } from './ReviewCoverage.tsx';
import { useCoverage } from '../lib/coverage.ts';
import { coverageLandWarning, fileCountLabel, fromRanges, GUTTER_LABEL, ONLY_NEW_LABEL } from '@ade/session-core';
// RV-26
import { TryInCheckoutButton } from './TrialBanner.tsx';
// RV-27
import { TourList, TourStopCard, useTour } from './ReviewTour.tsx';
import type { TourItem } from '@ade/contracts';
import { Tooltip } from './Tooltip.tsx';
import { PageFrame } from './PageFrame.tsx';
import { PageEmblem } from './ambient/PageEmblem.tsx';
import { dropReviewDraft, takeDraftedMessage, useReviewDraft, type ReviewDraft } from '../lib/review-draft.ts';
import { useReadingClock } from '../lib/review-budget.ts'; // PL-21
// ST-12
import { LinkedRepoReview, LinkedReviewBar, PrimaryLandedNote, useLinked } from './session/LinkedRepos.tsx';

const RISK_TONE = { high: 'danger', medium: 'attention', low: 'neutral' } as const;
const RISK_ORDER = { high: 0, medium: 1, low: 2 } as const;

/** Review and land (RV-01, RV-03, RV-05, RV-06, RV-07, RV-08). Review is the product. */
export function ReviewScreen() {
  const session = useStore(selectedSession);
  const set = useStore((s) => s.set);
  const ask = useStore((s) => s.ask);
  const openEditor = useStore((s) => s.openEditor);
  // The chosen turn belongs to its session: another session opens on all its turns.
  const openId = session?.id ?? null;
  const [turn, setTurn] = useState<{ sessionId: string | null; index: number | null }>({ sessionId: null, index: null });
  const turnIndex = turn.sessionId === openId ? turn.index : null;
  const setTurnIndex = useCallback((index: number | null) => setTurn({ sessionId: openId, index }), [openId]);
  const changes = useChanges(session?.id ?? null, turnIndex);
  useTurnFocus(session?.id ?? null, setTurnIndex);
  // Everything lands unless it was left out, so looking at one turn never drops the files of the others.
  const [draft, setDraft] = useReviewDraft(openId);
  const { leftOut, comment, commitMessage, pending, drafting } = draft;
  const selected = useMemo(() => new Set(changes.map((c) => c.path).filter((p) => !leftOut.has(p))), [changes, leftOut]);
  const include = (path: string, on: boolean) =>
    setDraft((d) => {
      const next = new Set(d.leftOut);
      if (on) next.delete(path);
      else next.add(path);
      return { leftOut: next };
    });
  const setComment = (next: ReviewDraft['comment']) => setDraft(() => ({ comment: next }));
  const ended = session?.state === 'landed' || session?.state === 'discarded';
  useEffect(() => {
    if (openId && ended) dropReviewDraft(openId);
  }, [openId, ended]);
  const [active, setActive] = useState<string | null>(null);
  const [diff, setDiff] = useState<DiffText | null>(null);
  const [inline, setInline] = useState(false);
  const [sinceReview, setSinceReview] = useState(false);
  const [assessment, setAssessment] = useState<ReviewAssessment | null>(null);
  const [pr, setPr] = useState<PullRequestStatus | null>(null);
  const sessionId = session?.id ?? null;
  // PL-21: time spent here teaches ADE the user's reading rate (with the lines marked reviewed); it stays on this computer.
  useReadingClock(session && session.state !== 'landed' && session.state !== 'discarded' ? session.id : null);
  // ST-12: a session with linked repositories reviews one repository at a time; 0 is its own.
  const linkedView = useLinked(sessionId);
  const [repoPos, setRepoPos] = useState(0);
  useEffect(() => setRepoPos(0), [sessionId]);
  const linkedOn = linkedView.repos.length > 0;
  const primaryLanded = !!linkedView.repos.find((r) => r.position === 0)?.landed;
  // RV-15: review state across all turns, reloaded with the changes list.
  const { progress, setProgress } = useReviewProgress(sessionId, changes);
  const { open: receiptOpen } = useReceipts(sessionId);
  const baseline = useBaseline(sessionId);
  // RV-18: sensitive changes across all turns, reloaded with the changes list.
  const { view: sensitive, setView: setSensitive } = useSensitive(sessionId, changes);
  // PL12-T06: the land confirmation names open drift findings with other sessions.
  const driftView = useDrift(session?.workspaceId ?? null);
  const driftOpen = session && driftView ? groupDrift(driftView.findings.filter((f) => driftInvolves(f, session.id))).open.length : 0;
  const flagged = useMemo(() => {
    const out = new Map<string, number>();
    for (const f of sensitive?.findings ?? []) if (isOpen(f)) out.set(f.path, (out.get(f.path) ?? 0) + 1);
    return out;
  }, [sensitive]);
  // RV-23: repeated changes across all turns (hidden in the per-turn view), reloaded with the changes list.
  const { view: repeats, setView: setRepeats } = useRepeats(sessionId, changes, turnIndex === null);
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const group = (turnIndex === null && repeats?.groups.find((g) => g.id === openGroup)) || null;
  const restOf = useMemo(() => new Map((repeats?.rest ?? []).map((r) => [r.path, r.lines])), [repeats]);
  useEffect(() => setOpenGroup(null), [sessionId]);
  // RV-24: acceptance evidence above the changed files; open by default when the session has criteria.
  const { view: acceptance, setView: setAcceptance } = useAcceptance(sessionId);
  const [acceptanceOpen, setAcceptanceOpen] = useState<boolean | null>(null);
  useEffect(() => setAcceptanceOpen(null), [sessionId]);
  const acceptanceShown = acceptanceOpen ?? (acceptance?.criteria.length ?? 0) > 0;
  const acceptanceHeading = useRef<HTMLButtonElement | null>(null);
  const focusAcceptance = useCallback(() => {
    setAcceptanceOpen(true);
    requestAnimationFrame(() => {
      acceptanceHeading.current?.scrollIntoView({ block: 'nearest' });
      acceptanceHeading.current?.focus();
    });
  }, []);
  useEffect(() => {
    acceptanceFocus.request = focusAcceptance;
    if (acceptanceFocus.pending) {
      acceptanceFocus.pending = false;
      focusAcceptance();
    }
    // The A key in Review: not while typing, in an editor or in a dialog (the Needs-you inbox has its own A).
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || (e.key !== 'a' && e.key !== 'A')) return;
      const t = e.target instanceof Element ? e.target : null;
      if (t?.closest('input, textarea, select, [contenteditable="true"], .monaco-editor, [role="dialog"], .xterm')) return;
      if (useStore.getState().tab !== 'review') return;
      e.preventDefault();
      focusAcceptance();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      acceptanceFocus.request = null;
      window.removeEventListener('keydown', onKey);
    };
  }, [focusAcceptance]);
  // RV-25: untested changes, reloaded with the changes list; the counts and gutter marks only while not out of date.
  const { view: coverageView, setView: setCoverage } = useCoverage(sessionId, changes);
  const coverageNow = coverageView?.coverage?.status === 'measured' && !coverageView.coverage.outOfDate ? coverageView.coverage : null;
  const untestedOf = useMemo(() => new Map((coverageNow?.files ?? []).filter((f) => f.untestedCount > 0).map((f) => [f.path, f])), [coverageNow]);
  const onlyNewOf = useMemo(() => {
    const old = coverageView?.oldTests;
    return new Map(old?.status === 'measured' && old.comparable && !old.outOfDate ? old.onlyNew.map((f) => [f.path, f]) : []);
  }, [coverageView]);
  const reviewStates: ReviewStates = useMemo(() => new Map((progress?.files ?? []).map((f) => [f.path, f.state])), [progress]);
  const loadPr = useCallback(() => {
    if (!sessionId) return;
    void host.call('sessions.pullRequestStatus', { sessionId }).then(setPr).catch(() => setPr(null));
  }, [sessionId]);
  useEffect(loadPr, [loadPr, session?.state]);
  const onAssessment = useCallback((a: ReviewAssessment | null) => setAssessment(a), []);
  const risk = useMemo(() => new Map((assessment?.ranking ?? []).map((r) => [r.path, r])), [assessment]);
  const ordered = useMemo(
    () => (risk.size ? [...changes].sort((a, b) => (RISK_ORDER[risk.get(a.path)?.risk ?? 'low'] ?? 3) - (RISK_ORDER[risk.get(b.path)?.risk ?? 'low'] ?? 3)) : changes),
    [changes, risk],
  );
  const editorRef = useRef<Monaco.editor.IStandaloneDiffEditor | null>(null);
  // RV-17: Trace. The origins of the active file's changed lines, the line whose card is open, Files or Prompts.
  const [listMode, setListMode] = useState<'files' | 'prompts' | 'tour'>('files');
  const [trace, setTrace] = useState<TraceFile | null>(null);
  const [traced, setTraced] = useState<{ path: string; line: number; side: 'new' | 'old' } | null>(null);
  const [mounted, setMounted] = useState(0);
  const reveal = useRef<{ path: string; line: number; side: 'new' | 'old' } | null>(null);
  const openTraceRef = useRef<(side: 'new' | 'old', line: number) => void>(() => undefined);
  // RV-27: the review tour (all turns only), its open stop, and the file and line each stop opens.
  const touring = listMode === 'tour' && turnIndex === null;
  const { view: tour, setView: setTour, failed: tourFailed } = useTour(sessionId, changes, touring);
  const [tourIndex, setTourIndex] = useState(0);
  useEffect(() => setTourIndex(0), [sessionId]);
  const tourAt = tour ? Math.min(tourIndex, Math.max(0, tour.stops.length - 1)) : 0;

  // RV-15: mark the active file with the fingerprint shown (AC5), then move to the next file not reviewed.
  const activeEntry = active ? progress?.files.find((f) => f.path === active) : undefined;
  const order = useMemo(() => ordered.map((c) => c.path), [ordered]);
  const markActive = useCallback(
    async (toggle: boolean) => {
      if (!sessionId || !activeEntry) return;
      const { path, fingerprint, state } = activeEntry;
      if (state === 'reviewed' && toggle) {
        const p = await attempt(() => host.call('sessions.unmarkReviewed', { sessionId, paths: [path] }));
        if (p) setProgress(p);
        return;
      }
      const p = state === 'reviewed' ? progress : await attempt(() => host.call('sessions.markReviewed', { sessionId, files: [{ path, fingerprint }] }));
      if (!p) return;
      setProgress(p);
      setActive(nextUnreviewed(order, new Map(p.files.map((f) => [f.path, f.state])), path) ?? path);
    },
    [sessionId, activeEntry, progress, order, setProgress],
  );
  const goToNextUnreviewed = useCallback(() => {
    const next = nextUnreviewed(order, reviewStates, active);
    if (next) setActive(next);
    else useStore.getState().toast('Every file is marked as reviewed.');
  }, [order, reviewStates, active]);
  const sessionLive = !!session && session.state !== 'landed' && session.state !== 'discarded';
  useEffect(() => {
    if (!sessionLive) return;
    reviewActions.mark = () => void markActive(false);
    reviewActions.next = goToNextUnreviewed;
    return () => {
      reviewActions.mark = null;
      reviewActions.next = null;
    };
  }, [sessionLive, markActive, goToNextUnreviewed]);

  // New files start ticked; a file the user left out stays out while the list refreshes (RV-18 Leave out of landing).
  useEffect(() => setActive(null), [openId]);
  useEffect(() => {
    if (changes === CHANGES_LOADING) return;
    setActive((a) => (a && changes.some((c) => c.path === a) ? a : (changes[0]?.path ?? null)));
  }, [changes]);

  // RV-15 (AC6): "Since my review" applies to one file at a time, and only while it is changed since review.
  useEffect(() => setSinceReview(false), [sessionId, active, turnIndex]);
  useEffect(() => setTraced((t) => (t && t.path === active ? t : null)), [sessionId, active]);
  const showingSince = sinceReview && progress?.files.find((f) => f.path === active)?.state === 'changed';

  useEffect(() => {
    if (!session || !active) {
      setDiff(null);
      return;
    }
    let live = true;
    if (showingSince) {
      // When the reviewed content is gone, the host's message says so and the full diff stays.
      void attempt(() => host.call('sessions.diffSinceReviewed', { sessionId: session.id, path: active })).then((d) => {
        if (!live) return;
        if (d) setDiff(d);
        else setSinceReview(false);
      });
    } else {
      void attempt(() => host.call('sessions.diff', { sessionId: session.id, path: active, turnIndex })).then((d) => live && setDiff(d ?? null));
    }
    return () => {
      live = false;
    };
  }, [session, active, turnIndex, showingSince]);

  // RV-17: the trace covers all turns (base to now), so it is shown with "All turns" and the full diff.
  const traceable = turnIndex === null && !showingSince;
  useEffect(() => {
    setTrace(null);
    if (!sessionId || !active || !traceable) return;
    let live = true;
    void host.call('sessions.trace', { sessionId, path: active }).then(
      (t) => live && setTrace(t),
      () => live && setTrace({ path: active, binary: false, lines: [] }),
    );
    return () => {
      live = false;
    };
  }, [sessionId, active, traceable, changes]);
  const traceIndex = useMemo(() => (trace && trace.path === active ? indexTrace(trace.lines) : null), [trace, active]);
  const tracedOrigin: TraceLine | null = traced && traceIndex ? (traceIndex[traced.side].get(traced.line) ?? null) : null;

  useEffect(() => {
    openTraceRef.current = (side, line) => {
      if (!active) return;
      if (!traceable) {
        useStore.getState().toast('Trace covers all turns. Choose All turns and the full diff to trace a line.');
        return;
      }
      setTraced({ path: active, line, side });
    };
  }, [active, traceable]);

  // RV-17: the turn of each line next to its number, "Not reported" lines marked, the selected line's turn highlighted.
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed || !traceIndex) return;
    const sides = [
      [ed.getModifiedEditor(), traceIndex.new],
      [ed.getOriginalEditor(), traceIndex.old],
    ] as const;
    const collections = sides.map(([editor, lines]) => {
      editor.updateOptions({
        lineNumbers: (n: number) => {
          const o = lines.get(n);
          return o ? `${gutterLabel(o)}  ${n}` : String(n);
        },
        lineNumbersMinChars: 8,
      });
      const decorations: Monaco.editor.IModelDeltaDecoration[] = [];
      for (const o of lines.values()) {
        const same = tracedOrigin ? sameOrigin(o, tracedOrigin) : false;
        const unreported = o.kind === 'unreported';
        decorations.push({
          range: { startLineNumber: o.line, startColumn: 1, endLineNumber: o.line, endColumn: 1 },
          options: {
            isWholeLine: true,
            className: same ? 'ade-trace-same' : null,
            lineNumberClassName: cx(unreported && 'ade-trace-unreported', same && 'ade-trace-same-number') || null,
            linesDecorationsClassName: cx(unreported && 'ade-trace-unreported-bar', same && 'ade-trace-same-bar') || null,
            lineNumberHoverMessage: { value: traceLabel(o) },
          },
        });
      }
      return editor.createDecorationsCollection(decorations);
    });
    return () => {
      for (const c of collections) c.clear();
      for (const [editor] of sides) editor.updateOptions({ lineNumbers: 'on', lineNumbersMinChars: 5 });
    };
  }, [traceIndex, tracedOrigin, mounted, diff]);

  // RV-18: lines with a sensitive change get a mark in the margin of the full diff.
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed || !active || !traceable || !sensitive) return;
    const decorations: Monaco.editor.IModelDeltaDecoration[] = sensitive.findings
      .filter((f) => f.path === active && f.line !== null)
      .map((f) => ({
        range: { startLineNumber: f.line!, startColumn: 1, endLineNumber: f.line!, endColumn: 1 },
        options: { isWholeLine: true, linesDecorationsClassName: 'ade-sensitive-bar', glyphMarginHoverMessage: { value: `${weightLabel(f.weight)}: ${f.title}` }, hoverMessage: { value: `${weightLabel(f.weight)}: ${f.title}` } },
      }));
    const collection = ed.getModifiedEditor().createDecorationsCollection(decorations);
    return () => collection.clear();
  }, [sensitive, active, traceable, mounted, diff]);

  // RV-25: a hollow violet bar beside each added line no test ran (dashed for lines only the session's own tests run).
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed || !active || !traceable) return;
    const untested = new Set(fromRanges(untestedOf.get(active)?.untested ?? []));
    const onlyNew = new Set(fromRanges(onlyNewOf.get(active)?.lines ?? []));
    if (!untested.size && !onlyNew.size) return;
    const decorations: Monaco.editor.IModelDeltaDecoration[] = [];
    for (const [set, cls, label] of [
      [untested, 'ade-untested-bar', GUTTER_LABEL],
      [onlyNew, 'ade-only-new-bar', ONLY_NEW_LABEL],
    ] as const) {
      for (const line of set) {
        decorations.push({
          range: { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 1 },
          options: {
            isWholeLine: true,
            glyphMarginClassName: cx(cls, !set.has(line - 1) && 'ade-bar-top', !set.has(line + 1) && 'ade-bar-bottom'),
            glyphMarginHoverMessage: { value: label },
            lineNumberHoverMessage: { value: label },
            hoverMessage: { value: label },
          },
        });
      }
    }
    const modified = ed.getModifiedEditor();
    // Their own column, left of the line numbers, so they never cover the diff's + and - signs or RV-17's marks.
    modified.updateOptions({ glyphMargin: true });
    const collection = modified.createDecorationsCollection(decorations);
    return () => {
      collection.clear();
      modified.updateOptions({ glyphMargin: false });
    };
  }, [untestedOf, onlyNewOf, active, traceable, mounted, diff]);

  // RV-17: a hunk picked in the Prompts list opens its file at the line.
  useEffect(() => {
    const r = reveal.current;
    const ed = editorRef.current;
    if (!r || !ed || !diff || diff.path !== r.path) return;
    reveal.current = null;
    const editor = r.side === 'new' ? ed.getModifiedEditor() : ed.getOriginalEditor();
    editor.revealLineInCenter(r.line);
    editor.setPosition({ lineNumber: r.line, column: 1 });
    editor.focus();
  }, [diff, mounted]);

  const openTourItem = (item: Pick<TourItem, 'path' | 'line' | 'side'>) => {
    setOpenGroup(null);
    if (item.line > 0) reveal.current = { path: item.path, line: item.line, side: item.side };
    if (item.path === active && diff?.path === item.path) setDiff({ ...diff });
    setActive(item.path);
  };
  const goToStop = (index: number) => {
    setTourIndex(index);
    const first = tour?.stops[index]?.items[0];
    if (first) openTourItem(first);
  };
  // The open stop's first file is shown when the tour opens and whenever another stop becomes the open one.
  const openTourRef = useRef(openTourItem);
  openTourRef.current = openTourItem;
  const openStop = touring ? (tour?.stops[tourAt] ?? null) : null;
  const openStopKey = openStop?.key ?? null;
  const openStopFirst = openStop?.items[0] ?? null;
  useEffect(() => {
    if (openStopKey && openStopFirst) openTourRef.current(openStopFirst);
    // Only a different stop opens its file again; a reloaded tour with the same stop leaves the diff where it is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openStopKey]);

  if (!session)
    return (
      <PageFrame tab="review" emblem="end" icon={<GitPullRequestArrow className="size-5" />}>
        <EmptyState icon={<GitCompareArrows className="size-5" />} title="Nothing to review" body="Select a session; its changes against the base commit appear here." action={<Button icon={<MessagesSquare className="size-4" aria-hidden="true" />} onClick={() => set({ tab: 'sessions' })}>Go to sessions</Button>} />
      </PageFrame>
    );

  const busy = isLive(session.state);
  const files = [...selected];
  // One turn's list is only part of what the session changed; landing from it would silently leave the rest behind.
  const cannotLand = busy || turnIndex !== null || !files.length || !!session.benchRunId || !!session.loopRunId || primaryLanded;
  /** ST-12: with linked repositories the session ends with the last one that lands. */
  const thenEnds = linkedOn ? 'The session goes on until every repository with changes has landed.' : 'The session then ends';
  const warning = [landWarning(files, reviewStates), receiptLandWarning(receiptOpen), sensitiveLandWarning(sensitive?.findings ?? [], files), baselineLandWarning(baseline?.checks ?? []), driftLandWarning(driftOpen), acceptanceLandWarning(acceptance), coverageLandWarning(coverageView)].filter(Boolean).join(' ');
  const withWarning = (body: string) => (warning ? `${body} ${warning}` : body);

  const traceAtCursor = () => {
    const ed = editorRef.current;
    const original = ed?.getOriginalEditor();
    const side = original?.hasTextFocus() ? 'old' : 'new';
    const editor = side === 'old' ? original : ed?.getModifiedEditor();
    openTraceRef.current(side, editor?.getPosition()?.lineNumber ?? 1);
  };

  const addToReview = () => {
    if (!comment?.text.trim()) return;
    setDraft((d) => ({ pending: [...d.pending, { path: comment.path, line: comment.line, text: comment.text.trim() }], comment: null }));
  };

  const draftMessage = async () => {
    setDraft(() => ({ drafting: true }));
    const res = await attempt(() => host.call('sessions.draftCommitMessage', { sessionId: session.id }));
    takeDraftedMessage(session.id, commitMessage, res?.message);
  };

  const sendComment = (mode: 'now') => {
    if (!comment) return;
    const text = `Review comment on ${comment.path}:${comment.line}\n${comment.text}`;
    void attempt(async () => {
      if (mode === 'now') await releaseCli(session.id);
      return host.call(mode === 'now' ? 'sessions.prompt' : 'sessions.queue', { sessionId: session.id, content: [{ type: 'text', text }], origin: 'review-comment' });
    }).then((ok) => {
      if (ok) {
        setDraft((d) => (d.comment === comment ? { comment: null } : {}));
        useStore.getState().toast(busy ? 'Comment queued for the agent.' : 'Comment sent to the agent.');
      }
    });
  };

  const land = (mode: 'apply' | 'commit') =>
    session.inPlace
      ? ask({
          title: `Keep ${files.length} file(s) in your checkout?`,
          sessionId: session.id,
          body: withWarning('The selected changes stay where they are, uncommitted. Every other file the session changed goes back to the snapshot taken when it started. The session then ends.'),
          confirmLabel: 'Keep changes',
          onConfirm: () =>
            void attempt(() => host.call('sessions.land', { sessionId: session.id, mode: 'apply', files })).then((ok) => ok && useStore.getState().toast('Kept.')),
        })
      : ask({
      title: mode === 'apply' ? `Apply ${files.length} file(s) to your checkout?` : `Commit ${files.length} file(s) on ${session.branch}?`,
      sessionId: session.id,
      body: withWarning(
        mode === 'apply'
          ? `The selected changes are written into your checkout as uncommitted changes. ${linkedOn ? thenEnds : `${thenEnds} and its worktree stays until you discard it.`}`
          : `The selected files are committed on the session branch with your Git identity. ${linkedOn ? thenEnds : `${thenEnds}.`}`,
      ),
      confirmLabel: mode === 'apply' ? 'Apply to my checkout' : 'Commit to branch',
      onConfirm: () =>
        void attempt(() => host.call('sessions.land', { sessionId: session.id, mode, files, ...(commitMessage.trim() ? { message: commitMessage.trim() } : {}) })).then((res) => res && useStore.getState().toast(res.how === 'three-way' ? 'Landed with a three-way merge. Git staged the files it merged; see Landings to take it back.' : 'Landed.')),
    });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        icon={<GitPullRequestArrow className="size-5" />}
        title={
          <span className="flex min-w-0 items-center gap-2">
            Review: <SessionLabel session={session} size="md" />
          </span>
        }
        meta={
          <>
            <Badge>{agentLabel(session.agentId)}</Badge>
            {session.branch ? <Badge className="font-mono text-[12px]">{session.branch}</Badge> : null}
            <TurnPicker sessionId={session.id} value={turnIndex} onChange={setTurnIndex} />
            <PageEmblem tab="review" />
          </>
        }
      />
      {!ended ? <BaseBanner session={session} /> : null}
      {!ended && linkedOn ? <LinkedReviewBar session={session} view={linkedView} position={repoPos} onPosition={setRepoPos} message={commitMessage} /> : null}
      {!ended && linkedOn && repoPos === 0 ? <PrimaryLandedNote view={linkedView} /> : null}
      {!ended && linkedOn && repoPos > 0 ? (
        <LinkedRepoReview session={session} view={linkedView} position={repoPos} />
      ) : ended ? (
        <EmptyState icon={<Archive className="size-5" />} title={`This session has ${session.state === 'landed' ? 'landed' : 'been discarded'}`} body={`${session.state === 'landed' ? 'Its worktree stays until you remove it on the Worktrees page.' : 'Its worktree is gone.'} The audit log records what landed and who decided.`} />
      ) : (
        <div className="flex min-h-0 flex-1 flex-wrap">
          <aside aria-label="Changed files" className={"flex min-h-0 w-(--rail) flex-col gap-3 overflow-auto border-r border-line bg-surface p-4"}>
            <SensitiveSection
              session={session}
              view={sensitive}
              onView={setSensitive}
              selected={selected}
              onOpen={(path, line) => {
                reveal.current = { path, line: line ?? 1, side: 'new' };
                if (path === active && diff?.path === path) setDiff({ ...diff });
                setActive(path);
              }}
              onLeaveOut={(path) => {
                include(path, false);
                useStore.getState().toast(`${path} is left out of landing.`);
              }}
            />
            {turnIndex === null ? <RepeatsSection view={repeats} openGroup={group?.id ?? null} onOpenGroup={setOpenGroup} /> : null}
            <Tooltip label="Open the acceptance evidence" shortcut={shortcut('review.acceptance').label}><Button
              size="dense"
              icon={<ListChecks className="size-4" aria-hidden="true" />}
              aria-keyshortcuts={shortcut('review.acceptance').aria}
              onClick={focusAcceptance}
            >
              Acceptance
            </Button></Tooltip>
            <ReviewAcceptance
              session={session}
              view={acceptance}
              onView={setAcceptance}
              open={acceptanceShown}
              onOpenChange={setAcceptanceOpen}
              headingRef={acceptanceHeading}
              coverage={coverageView?.coverage ?? null}
              onOpen={(path, line) => {
                if (turnIndex === null && changes.some((c) => c.path === path)) {
                  reveal.current = { path, line, side: 'new' };
                  if (path === active && diff?.path === path) setDiff({ ...diff });
                  setActive(path);
                } else if (session.worktreePath) {
                  openEditor(joinPath(session.worktreePath, path), session.id, line);
                }
              }}
            />
            {turnIndex === null ? (
              <ReviewCoverage
                session={session}
                view={coverageView}
                onView={setCoverage}
                onOpen={(path, line) => {
                  setOpenGroup(null);
                  reveal.current = { path, line, side: 'new' };
                  if (path === active && diff?.path === path) setDiff({ ...diff });
                  setActive(path);
                }}
              />
            ) : null}
            <SectionLabel>
              {changes.length} files · {changes.filter((c) => reviewStates.get(c.path) === 'reviewed').length} reviewed · computed from Git
            </SectionLabel>
            {changes.length ? <AssistantPanel session={session} onResult={onAssessment} /> : null}
            {changes.length && turnIndex === null ? (
              <div role="group" aria-label="Group changes by" className="flex gap-1.5">
                {(['files', 'prompts', 'tour'] as const).map((m) => (
                  <ToggleButton key={m} className="flex-1" pressed={listMode === m} onClick={() => setListMode(m)}>
                    {m === 'files' ? 'Files' : m === 'prompts' ? 'Prompts' : 'Tour'}
                  </ToggleButton>
                ))}
              </div>
            ) : null}
            {listMode === 'prompts' && turnIndex === null && changes.length ? (
              <PromptsList
                sessionId={session.id}
                changes={changes}
                onOpen={(path, line, side) => {
                  reveal.current = { path, line, side };
                  if (path === active && diff?.path === path) setDiff({ ...diff });
                  setActive(path);
                }}
              />
            ) : null}
            {touring && changes.length ? <TourList view={tour} failed={tourFailed} current={tourAt} onPick={goToStop} /> : null}
            {(listMode === 'files' || turnIndex !== null ? ordered : []).map((c) => (
              <div key={c.path} className={cx('flex flex-col gap-1.5 rounded-[var(--radius)] border p-2.5', active === c.path ? 'border-2 border-accent bg-accent-tint' : 'border-line')}>
                <div className="flex items-center gap-2">
                  <input
                    id={`f-${c.path}`}
                    type="checkbox"
                    checked={selected.has(c.path)}
                    onChange={(e) => include(c.path, e.target.checked)}
                    className="size-5 accent-[var(--accent)]"
                    aria-label={`Include ${c.path}`}
                  />
                  <button type="button" onClick={() => setActive(c.path)} className="min-w-0 flex-1 text-left font-mono text-[12px] break-all hover:underline">
                    {c.path}
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5 text-[12px]">
                  <span className="text-accent-soft">+{c.additions}</span>
                  <span className="text-danger">-{c.deletions}</span>
                  <Badge>{c.status}</Badge>
                  <ReviewBadge state={reviewStates.get(c.path)} />
                  <SensitiveMark count={flagged.get(c.path) ?? 0} />
                  {turnIndex === null && untestedOf.has(c.path) ? <UntestedMark count={untestedOf.get(c.path)!.untestedCount} /> : null}
                  {turnIndex === null && restOf.has(c.path) ? (
                    <RestBadge
                      path={c.path}
                      lines={restOf.get(c.path)!}
                      onJump={(path, line) => {
                        setOpenGroup(null);
                        reveal.current = { path, line, side: 'new' };
                        if (path === active && diff?.path === path) setDiff({ ...diff });
                        setActive(path);
                      }}
                    />
                  ) : null}
                  <Badge tone={c.editedByUser ? 'accent' : 'neutral'}>{c.editedByUser ? 'You edited' : 'Agent'}</Badge>
                  {risk.get(c.path) ? (
                    <Tooltip label={risk.get(c.path)!.reason}><Badge tone={RISK_TONE[risk.get(c.path)!.risk]}>
                      {risk.get(c.path)!.risk} risk
                    </Badge></Tooltip>
                  ) : null}
                </div>
                {risk.get(c.path)?.reason ? <span className="text-[12px] text-ink-muted">{risk.get(c.path)!.reason}</span> : null}
              </div>
            ))}
            {changes.length === 0 ? <p className="m-0 text-ink-muted">{changes === CHANGES_LOADING ? 'Reading the changes…' : 'No changes in this range.'}</p> : null}
          </aside>

          <main className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 p-4">
            {touring && tour?.stops.length ? <TourStopCard session={session} view={tour} index={tourAt} onIndex={goToStop} onView={setTour} onOpen={openTourItem} /> : null}
            {group ? (
              <RepeatsGroupView
                session={session}
                group={group}
                onBack={() => setOpenGroup(null)}
                onView={setRepeats}
                onProgress={setProgress}
                onOpen={(path, line, side) => {
                  setOpenGroup(null);
                  reveal.current = { path, line, side };
                  if (path === active && diff?.path === path) setDiff({ ...diff });
                  setActive(path);
                }}
              />
            ) : active && diff ? (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono font-medium">{active}</span>
                  {traceable && untestedOf.has(active) ? <UntestedMark count={untestedOf.get(active)!.untestedCount} /> : null}
                  <div className="ml-auto flex flex-wrap gap-1.5">
                    <Tooltip label="Marks the file as it is now, across all turns"><Button
                      size="dense"
                      variant={activeEntry?.state === 'reviewed' ? 'secondary' : 'primary'}
                      icon={activeEntry?.state === 'reviewed' ? <Undo2 aria-hidden="true" className="size-4" /> : <Check aria-hidden="true" className="size-4" />}
                      disabled={!activeEntry}
                      onClick={() => void markActive(true)}
                    >
                      {activeEntry?.state === 'reviewed' ? 'Mark as not reviewed' : 'Mark as reviewed'}
                    </Button></Tooltip>
                    <span role="group" aria-label="Diff layout" className="flex gap-1">
                      <ToggleButton icon={<Columns2 className="size-4" aria-hidden="true" />} pressed={!inline} onClick={() => setInline(false)}>
                        Side by side
                      </ToggleButton>
                      <ToggleButton icon={<Rows2 className="size-4" aria-hidden="true" />} pressed={inline} onClick={() => setInline(true)}>
                        Inline
                      </ToggleButton>
                    </span>
                    {activeEntry?.state === 'changed' ? (
                      <Tooltip label="Shows only what changed since you marked this file as reviewed"><ToggleButton
                        icon={<History className="size-4" aria-hidden="true" />}
                        pressed={showingSince}
                        onClick={() => setSinceReview((v) => !v)}
                      >
                        Since my review
                      </ToggleButton></Tooltip>
                    ) : null}
                    <Button icon={<Pencil className="size-4" aria-hidden="true" />} size="dense" onClick={() => session.worktreePath && openEditor(joinPath(session.worktreePath, active), session.id)} disabled={busy}>
                      Edit this file
                    </Button>
                    <Button icon={<MessageSquarePlus className="size-4" aria-hidden="true" />}
                      size="dense"
                      onClick={() => {
                        const line = editorRef.current?.getModifiedEditor().getPosition()?.lineNumber ?? 1;
                        setComment({ path: active, line, text: '' });
                      }}
                    >
                      Comment on line
                    </Button>
                    <Tooltip label="Trace line" description="Which turn, tool call and prompt wrote the line at the cursor. The key works in the diff." shortcut={shortcut('review.trace').label}><Button icon={<ListTree className="size-4" aria-hidden="true" />} size="dense" aria-keyshortcuts={shortcut('review.trace').aria} disabled={diff.binary} onClick={traceAtCursor}>
                      Trace line
                    </Button></Tooltip>
                  </div>
                </div>
                <div className="min-h-64 flex-1 overflow-hidden rounded-[var(--radius)] border border-line">
                  {diff.binary ? (
                    <EmptyState icon={<FileQuestion className="size-5" />} title="Binary file" body="Binary changes cannot be shown as text. They land like any other file." />
                  ) : (
                    <DiffEditor
                      theme="ade-dark"
                      original={diff.oldText}
                      modified={diff.newText}
                      language={languageOf(active)}
                      onMount={(e, monaco) => {
                        editorRef.current = e;
                        // RV-17: T on a line of either side opens its trace.
                        for (const [editor, side] of [
                          [e.getModifiedEditor(), 'new'],
                          [e.getOriginalEditor(), 'old'],
                        ] as const) {
                          editor.addAction({
                            id: 'ade.trace',
                            label: 'Trace this line',
                            keybindings: [monaco.KeyCode.KeyT],
                            contextMenuGroupId: 'navigation',
                            run: (ed) => openTraceRef.current(side, ed.getPosition()?.lineNumber ?? 1),
                          });
                        }
                        setMounted((n) => n + 1);
                      }}
                      options={{ ...EDITOR_OPTIONS, readOnly: true, renderSideBySide: !inline, originalEditable: false }}
                    />
                  )}
                </div>
                {comment ? (
                  <section aria-label={`Comment on line ${comment.line}`} className="flex flex-col gap-2 rounded-[var(--radius)] border border-accent bg-surface p-3">
                    <label htmlFor="line-comment" className="font-semibold">
                      Comment on {comment.path === active ? '' : `${comment.path}, `}line {comment.line} for the agent
                    </label>
                    <textarea id="line-comment" rows={2} value={comment.text} onChange={(e) => setComment({ ...comment, text: e.target.value })} autoFocus className="rounded-[var(--radius)] border border-line-control bg-bg p-2.5 text-ink focus:border-accent focus:outline-none" />
                    <div className="flex gap-2">
                      <Button icon={<MessageSquarePlus className="size-4" aria-hidden="true" />} variant="primary" disabled={!comment.text.trim()} onClick={addToReview}>
                        Add to review
                      </Button>
                      <Button icon={<SendHorizontal className="size-4" aria-hidden="true" />} disabled={!comment.text.trim()} onClick={() => sendComment('now')}>
                        {busy ? 'Queue as the next prompt' : 'Send now as a prompt'}
                      </Button>
                      <Button variant="ghost" onClick={() => setComment(null)}>
                        Cancel
                      </Button>
                    </div>
                  </section>
                ) : null}
              </>
            ) : (
              <EmptyState icon={<MousePointerClick className="size-5" />} title="Select a file" body="Pick a changed file to see its diff against the base commit." />
            )}

            {pr ? <PullRequestPanel session={session} status={pr} onRefresh={loadPr} /> : null}
            <BatchReviewPanel session={session} comments={pending} onChange={(next) => setDraft(() => ({ pending: next }))} />
            <OpenReceipts session={session} items={receiptOpen} />
            <ChecksPanel session={session} />
            <StaleReviewLine session={session} />
            <div className="flex flex-wrap items-center gap-2 rounded-[var(--radius)] border border-line bg-surface p-3">
              <span className="font-semibold">
                Land {files.length} of {changes.length} files
              </span>
              <span className="text-ink-muted" data-testid="land-note">{session.loopRunId ? LOOP_NO_LAND : session.benchRunId ? BENCH_NO_LAND : primaryLanded ? 'This repository has landed. Land the linked repositories that are left.' : busy ? 'Wait for the turn to finish before landing.' : turnIndex !== null ? 'You are looking at one turn. Choose All turns to land.' : 'Nothing lands without one of these actions.'}</span>
              {session.inPlace ? null : (
                <>
                  <label htmlFor="commit-msg" className="sr-only">
                    Commit message
                  </label>
                  <textarea id="commit-msg" rows={commitMessage.includes('\n') ? 4 : 1} value={commitMessage} onChange={(e) => setDraft(() => ({ commitMessage: e.target.value }))} placeholder={`Commit message (default: ${givenTitle(session)})`} className="min-h-11 min-w-64 flex-1 rounded-[var(--radius)] border border-line-control bg-bg px-3 py-2.5 text-ink focus:border-accent focus:outline-none" />
                  <Tooltip label="Asks this session's agent to write the message (adds a turn)"><Button busy={drafting} icon={<Sparkles className="size-4" aria-hidden="true" />} size="dense" variant="ghost" disabled={busy || drafting || !changes.length} onClick={() => void draftMessage()}>
                    {drafting ? 'Drafting…' : 'Draft with the agent'}
                  </Button></Tooltip>
                </>
              )}
              {/* UI-R6: Discard sits at the other end from the landing actions, so it is never hit on the way to Commit
                  (it still asks first). */}
              <div className="flex w-full flex-wrap justify-between gap-2">
                <Button icon={<Trash2 className="size-4" aria-hidden="true" />}
                  variant="danger"
                  onClick={() =>
                    ask({
                      title: `Discard ${sessionNameNow(session.id, 'this session')}?`,
                      sessionId: session.id,
                      body: session.inPlace
                        ? 'Every file in your checkout goes back to the snapshot taken when the session started, and the agent is stopped. The final patch is kept for 30 days in the app data folder.'
                        : linkedOn
                          ? `The worktrees of all ${linkedView.repos.length} repositories and their branches are deleted (a branch that already landed as a commit is kept) and the agent is stopped. The final patches are kept for 30 days in the app data folder.`
                          : 'The worktree and the branch are deleted and the agent is stopped. The final patch is kept for 30 days in the app data folder.',
                      confirmLabel: 'Discard session',
                      danger: true,
                      onConfirm: () => void attempt(() => host.call('sessions.discard', { sessionId: session.id })),
                    })
                  }
                >
                  Discard session
                </Button>
                <div className="flex flex-wrap justify-end gap-2">
                <TryInCheckoutButton session={session} turnIndex={turnIndex} />
                {session.inPlace ? (
                  <Button icon={<Check className="size-4" aria-hidden="true" />} variant="primary" disabled={cannotLand} onClick={() => land('apply')}>
                    Keep changes
                  </Button>
                ) : (
                  <>
                    <Button icon={<FileInput className="size-4" aria-hidden="true" />} disabled={cannotLand} onClick={() => land('apply')}>
                      Apply to my checkout
                    </Button>
                    <Button icon={<GitCommitHorizontal className="size-4" aria-hidden="true" />} variant="primary" disabled={cannotLand} onClick={() => land('commit')}>
                      Commit to branch
                    </Button>
                    {pr ? null : <PullRequestButton session={session} files={files} message={commitMessage} disabled={cannotLand} onOpened={loadPr} />}
                  </>
                )}
                </div>
              </div>
            </div>
          </main>
          {traced && active === traced.path ? (
            <TraceCard
              session={session}
              path={traced.path}
              line={traced.line}
              side={traced.side}
              origin={tracedOrigin}
              loading={!traceIndex}
              onComment={(origin, prompt) => setComment({ path: traced.path, line: traced.line, text: origin ? commentPrefill(origin, prompt) : '' })}
              onClose={() => {
                setTraced(null);
                (traced.side === 'old' ? editorRef.current?.getOriginalEditor() : editorRef.current?.getModifiedEditor())?.focus();
              }}
            />
          ) : null}
        </div>
      )}
    </div>
  );
}

/** RV-25: the count of a file's added lines no test ran, in words, in the gutter's hollow violet. */
function UntestedMark({ count }: { count: number }) {
  return (
    <span data-testid="untested-mark" className="inline-flex items-center gap-1.5 rounded-[var(--radius-small)] border border-dashed border-accent px-2 py-0.5 text-[12px] leading-5 whitespace-nowrap text-accent-soft">
      <span aria-hidden="true" className="inline-block h-3 w-1.5 rounded-[1px] border-[1.5px] border-accent" />
      {fileCountLabel(count)}
    </span>
  );
}
