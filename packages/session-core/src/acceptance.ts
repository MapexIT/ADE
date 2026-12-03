import {
  ACCEPTANCE_LIMITS,
  type AcceptanceCitation,
  type AcceptanceCriterion,
  type AcceptanceEvidenceState,
  type AcceptanceSource,
  type AcceptanceStatus,
  type AcceptanceView,
  type EvidenceEntry,
  type SessionEvent,
} from '@ade/contracts';
import { acceptanceOf } from './bulk.ts';
import { applyEvidence, classifyCommand, emptyEvidence, isTestPath, repoPath, type CommandSeen, type EvidenceState } from './receipt.ts';
import { matchLines, toLines } from './trace.ts';

/**
 * RV-24: acceptance evidence. A session's acceptance criteria (from its work item, its first prompt or typed), the
 * agent's `ade-evidence` block that cites a test or code for each one, and what each citation is worth once ADE has
 * checked it against the newest checkpoint and the stored events. Pure and agent-neutral, with no model call: the
 * host hands in file text, Git's changed files and the session's events. The copy helpers are shared with the renderer.
 */

// ------------------------------------------------------------------------------------------------ criteria

const LIST_ITEM = /^\s*(?:[-*+•]|\d{1,3}[.)]|[a-z][.)])\s+(?:\[[ xX]\]\s+)?/;
const CHECKBOX = /^\s*\[[ xX]\]\s+/;

/** One criterion as stored: Markdown emphasis markers dropped, white space collapsed, capped. */
function cleanCriterion(text: string): string {
  return text
    .replace(CHECKBOX, '')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, ACCEPTANCE_LIMITS.text);
}

/**
 * Criteria in one section of text: one per list item (`-`, `*`, `1.`, `a)`, `- [ ]`) when there are any, else one per
 * line up to the first blank line after some text. At most 30.
 */
export function parseCriteria(section: string): string[] {
  const lines = section.replace(/\r\n?/g, '\n').split('\n');
  const items = lines.filter((l) => LIST_ITEM.test(l) || CHECKBOX.test(l));
  let raw: string[];
  if (items.length) {
    raw = items.map((l) => l.replace(LIST_ITEM, ''));
  } else {
    raw = [];
    for (const l of lines) {
      if (!l.trim()) {
        if (raw.length) break;
        continue;
      }
      raw.push(l);
    }
  }
  return raw.map(cleanCriterion).filter(Boolean).slice(0, ACCEPTANCE_LIMITS.criteria);
}

/** The criteria in a description or prompt: its "Acceptance criteria" section, as `{acceptance}` reads it (CO-15). */
export const criteriaFrom = (text: string): string[] => {
  const section = acceptanceOf(text.replace(/\r\n?/g, '\n'));
  return section ? parseCriteria(section) : [];
};

/** Typed criteria: one per line, list markers allowed. */
export const typedCriteria = (text: string): string[] =>
  text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => cleanCriterion(l.replace(LIST_ITEM, '')))
    .filter(Boolean)
    .slice(0, ACCEPTANCE_LIMITS.criteria);

// ------------------------------------------------------------------------------------------------ evidence block

export const EVIDENCE_FENCE = 'ade-evidence';
const BLOCK = /(^|\n)[ \t]*(`{3,}|~{3,})[ \t]*ade-evidence[^\n]*\n([\s\S]*?)(?:\n[ \t]*\2[ \t]*(?=\n|$)|$)/g;
const ENTRY = /^\s*(?:[-*]\s+)?(\d{1,3})\s*[.):]\s*(.*)$/;
const words = (s: string) => s.slice(0, ACCEPTANCE_LIMITS.words);
const unquote = (s: string) => s.trim().replace(/^[`'"“‘]+|[`'"”’]+$/g, '').trim();

/** `file:10-20`, `file:10`, `file#L10-L20`, `file lines 10-20`, `file line 10`. Null when it is none of these. */
function parseCode(rest: string): AcceptanceCitation | null {
  const text = unquote(rest).replace(/`/g, '');
  const m =
    /^(.+?)(?::|#L|\s+lines?\s+)(\d+)(?:\s*(?:-|–|—|to|:L?|-L)\s*(\d+))?\s*$/i.exec(text) ?? null;
  if (!m) return null;
  const file = unquote(m[1]!);
  const from = Number(m[2]);
  const to = m[3] ? Number(m[3]) : from;
  if (!file || !from || !to) return null;
  return { kind: 'code', file: file.slice(0, ACCEPTANCE_LIMITS.path), from: Math.min(from, to), to: Math.max(from, to) };
}

/** `file :: name`, or `file > name`. */
function parseTest(rest: string): AcceptanceCitation | null {
  const at = rest.indexOf('::') !== -1 ? rest.indexOf('::') : rest.indexOf(' > ');
  if (at === -1) return null;
  const file = unquote(rest.slice(0, at)).replace(/`/g, '');
  const name = unquote(rest.slice(at + (rest.startsWith('::', at) ? 2 : 3)));
  if (!file || !name || /\s/.test(file)) return null;
  return { kind: 'test', file: file.slice(0, ACCEPTANCE_LIMITS.path), name: words(name) };
}

/** One entry's text after its number. A line ADE cannot read becomes `unreadable` with the whole line. */
export function parseEntry(body: string, line: string): AcceptanceCitation {
  const t = body.trim();
  const unreadable: AcceptanceCitation = { kind: 'unreadable', line: words(line.trim()) };
  let m = /^not\s+done\b\s*[:\-–—,]?\s*(.*)$/i.exec(t);
  if (m) return { kind: 'not-done', reason: words(unquote(m[1] ?? '')) };
  m = /^tests?\b\s*:?\s*(.*)$/i.exec(t);
  if (m) return parseTest(m[1] ?? '') ?? unreadable;
  m = /^code\b\s*:?\s*(.*)$/i.exec(t);
  if (m) return parseCode(m[1] ?? '') ?? unreadable;
  return unreadable;
}

/**
 * The `ade-evidence` block in a message: the last one wins. Numbered lines map to criteria (a number given twice:
 * the later line); other lines are ignored. `found` is false when the message has no such block.
 */
export function parseEvidenceBlock(text: string): { found: boolean; entries: EvidenceEntry[] } {
  const body = text.replace(/\r\n?/g, '\n');
  let last: string | null = null;
  for (const m of body.matchAll(BLOCK)) last = m[3] ?? '';
  if (last === null) return { found: false, entries: [] };
  const byNumber = new Map<number, EvidenceEntry>();
  for (const line of last.split('\n')) {
    const m = ENTRY.exec(line);
    if (!m) continue;
    const number = Number(m[1]);
    if (number < 1 || number > ACCEPTANCE_LIMITS.number) continue;
    byNumber.delete(number);
    byNumber.set(number, { number, citation: parseEntry(m[2] ?? '', line) });
  }
  return { found: true, entries: [...byNumber.values()].sort((a, b) => a.number - b.number).slice(0, ACCEPTANCE_LIMITS.entries) };
}

/** Whether a user message is an "Ask for proof" request (it names the block). */
export const asksForEvidence = (text: string) => text.includes(EVIDENCE_FENCE);

// ------------------------------------------------------------------------------------------------ fold

export interface AcceptanceFold {
  criteria: string[];
  source: AcceptanceSource | null;
  evidence: { turnId: string; turnIndex: number; found: boolean; entries: EvidenceEntry[] } | null;
  /** The user's ticks by criterion number. */
  checks: Map<number, { note: string | null }>;
}

export const emptyAcceptance = (): AcceptanceFold => ({ criteria: [], source: null, evidence: null, checks: new Map() });

/**
 * Folds `acceptance.*` events. Editing criteria keeps the evidence and the tick of every number whose text did not
 * change, and drops them where it did. Other events leave the fold as it was.
 */
export function applyAcceptance(prev: AcceptanceFold, e: SessionEvent): AcceptanceFold {
  switch (e.type) {
    case 'acceptance.set': {
      const same = (n: number) => prev.criteria[n - 1] !== undefined && prev.criteria[n - 1] === e.criteria[n - 1];
      const checks = new Map([...prev.checks].filter(([n]) => same(n)));
      const evidence = prev.evidence ? { ...prev.evidence, entries: prev.evidence.entries.filter((x) => same(x.number)) } : null;
      return { criteria: [...e.criteria], source: e.source, evidence, checks };
    }
    case 'acceptance.evidence':
      return { ...prev, evidence: { turnId: e.turnId, turnIndex: e.turnIndex, found: e.found, entries: e.entries } };
    case 'acceptance.checked': {
      const checks = new Map(prev.checks);
      if (e.on) checks.set(e.number, { note: e.note });
      else checks.delete(e.number);
      return { ...prev, checks };
    }
    default:
      return prev;
  }
}

export const acceptanceFrom = (events: readonly SessionEvent[]): AcceptanceFold => events.reduce(applyAcceptance, emptyAcceptance());

// ------------------------------------------------------------------------------------------------ what ADE saw

/** A command the agent ran or an ADE run (RV-10 check, Run cited tests), in event order. */
export interface RunSeen {
  /** The command line as shown. */
  command: string;
  ok: boolean;
  /** "exit 0", "exit 1", "stopped". */
  result: string;
  seq: number;
}

export interface TurnSeen {
  turnId: string;
  index: number;
  /** The `turn.ended` event's seq; null while the turn runs. */
  endSeq: number | null;
  /** Repository paths with a reported edit in this turn and the seq of the last one. */
  edits: Map<string, number>;
}

export interface SessionSeen {
  /** Commands the agent ran, across every turn. ADE's own runs are added by the host (`run.finished` names no command). */
  commands: RunSeen[];
  turns: TurnSeen[];
  /** `run.finished` events: the run id, exit code and seq. */
  runs: { runId: string; exitCode: number | null; seq: number }[];
}

const toRun = (c: CommandSeen): RunSeen => ({ command: c.command, ok: c.ok, result: c.result, seq: c.seq });

/**
 * The whole session's commands and reported edits, folded through RV-16's `applyEvidence` turn by turn (that fold
 * starts fresh at each `turn.started`, so each turn's state is kept before the next begins). `roots` turn reported
 * absolute paths into repository paths.
 */
export function sessionSeen(events: readonly SessionEvent[], roots: readonly string[]): SessionSeen {
  const out: SessionSeen = { commands: [], turns: [], runs: [] };
  let state: EvidenceState = emptyEvidence();
  const flush = (s: EvidenceState, endSeq: number | null) => {
    if (s.turnId === null) return;
    const edits = new Map<string, number>();
    for (const [path, edit] of Object.entries(s.edits)) {
      const rel = repoPath(path, [...roots]);
      if (rel !== null) edits.set(rel, Math.max(edits.get(rel) ?? -1, edit.seq));
    }
    const at = out.turns.findIndex((t) => t.turnId === s.turnId);
    const turn: TurnSeen = { turnId: s.turnId, index: s.turnIndex, endSeq, edits };
    if (at === -1) out.turns.push(turn);
    else out.turns[at] = turn;
    out.commands = out.commands.filter((c) => !s.commands.some((x) => x.seq === c.seq)).concat(s.commands.map(toRun));
  };
  for (const e of events) {
    if (e.type === 'run.finished') out.runs.push({ runId: e.runId, exitCode: e.exitCode, seq: e.seq });
    if (e.type === 'turn.started') flush(state, null);
    state = applyEvidence(state, e);
    if (e.type === 'turn.ended' && state.turnId === e.turnId) {
      flush(state, e.seq);
      state = emptyEvidence();
    }
  }
  flush(state, null);
  out.commands.sort((a, b) => a.seq - b.seq);
  return out;
}

/** The closing statement of the turn that just ended, from RV-16's fold of that turn's events. */
export function closingText(state: Pick<EvidenceState, 'closing'>): string {
  return state.closing.map((m) => m.text).join('\n');
}

// ------------------------------------------------------------------------------------------------ judging

const slashes = (p: string) => p.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
const baseName = (p: string) => slashes(p).split('/').pop() ?? p;

/** Whether a command line names a test file of its own (then it ran only the files it names). */
const namesTestFile = (command: string) =>
  command
    .split(/\s+/)
    .map((t) => t.replace(/^["']|["']$/g, '').replace(/^--?[\w-]+=/, ''))
    .some((t) => /[./\\]/.test(t) && isTestPath(t) && /\.\w+$/.test(t));

/**
 * Whether a run ran the cited test: its command names the test file (by path or file name), or it is a test command
 * (RV-16's classification) that names no test file, so it ran the whole suite.
 */
export function runCovers(command: string, file: string): boolean {
  const c = slashes(command);
  const f = slashes(file);
  if (c.includes(f) || c.split(/[\s"'=]/).some((t) => t && baseName(t) === baseName(f))) return true;
  return classifyCommand(command).includes('tests') && !namesTestFile(command);
}

/** The 1-based line of the first line that names the test, or null. CRLF normalised. */
export function findTestName(text: string, name: string): number | null {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const tries = [name, ...name.split(/\s+>\s+|\s+›\s+/).reverse()].map((n) => n.trim()).filter(Boolean);
  for (const t of tries) {
    const at = lines.findIndex((l) => l.includes(t));
    if (at !== -1) return at + 1;
  }
  return null;
}

/** Lines of `current` (1-based, `from`..`to`) that are not in `base`: added or changed by the session. */
export function changedLinesIn(base: string | null, current: string, from: number, to: number): number {
  const a = toLines(base?.replace(/\r\n?/g, '\n') ?? null).lines;
  const b = toLines(current.replace(/\r\n?/g, '\n')).lines;
  const match = matchLines(a, b);
  let n = 0;
  for (let i = from - 1; i < Math.min(to, b.length); i++) if (match[i] === -1) n++;
  return n;
}

/** What the host found for one citation. Only the fields the citation's kind needs are read. */
export interface CitationFacts {
  /** The cited file's text at the newest checkpoint; null when it is not there. */
  text: string | null;
  /** The file's text at the session's base commit (for changed lines). */
  baseText: string | null;
  /** Runs (agent commands and ADE runs) in event order. */
  runs: readonly RunSeen[];
  /** The seq of the last change to the files a cited test covers; null when none was seen. */
  lastChange: number | null;
}

export interface Judged {
  status: Exclude<AcceptanceStatus, 'checked'>;
  detail: string;
  target: AcceptanceCriterion['target'];
}

const lineRange = (from: number, to: number) => (from === to ? `line ${from}` : `lines ${from}–${to}`);
const runText = (r: RunSeen) => `${r.command} (${r.result})`;

/** One citation against the facts. The rule of order is RV-16's: a pass counts only when no change came after it. */
export function judgeCitation(citation: AcceptanceCitation, facts: CitationFacts): Judged {
  switch (citation.kind) {
    case 'not-done':
      return { status: 'not-done', detail: `Agent says not done: ${citation.reason || 'no reason given'}.`, target: null };
    case 'unreadable':
      return { status: 'unreadable', detail: `Could not read: ${citation.line}`, target: null };
    case 'test': {
      if (facts.text === null) return { status: 'broken', detail: `Citation broken: ${citation.file} not found`, target: null };
      const line = findTestName(facts.text, citation.name);
      if (line === null) return { status: 'broken', detail: `Citation broken: test "${citation.name}" not found in ${citation.file}`, target: null };
      const target = { path: slashes(citation.file), line, changed: false };
      const covering = facts.runs.filter((r) => runCovers(r.command, citation.file));
      const last = covering.reduce<RunSeen | null>((a, r) => (!a || r.seq > a.seq ? r : a), null);
      if (!last) return { status: 'not-run', detail: 'Test not run: ADE saw no command or check that ran it.', target };
      if (!last.ok) return { status: 'failed', detail: `Test failed: ${runText(last)}.`, target };
      if (facts.lastChange !== null && facts.lastChange > last.seq) return { status: 'stale', detail: `Shown out of date: files it covers changed after ${runText(last)} passed.`, target };
      return { status: 'shown', detail: `Shown: ${runText(last)} passed after the last change.`, target };
    }
    case 'code': {
      if (facts.text === null) return { status: 'broken', detail: `Citation broken: ${citation.file} not found`, target: null };
      const count = toLines(facts.text.replace(/\r\n?/g, '\n')).lines.length;
      if (citation.to > count) return { status: 'broken', detail: `Citation broken: ${lineRange(citation.from, citation.to)} not found in ${citation.file} (${count} line${count === 1 ? '' : 's'})`, target: null };
      const changed = changedLinesIn(facts.baseText, facts.text, citation.from, citation.to);
      const where = `${lineRange(citation.from, citation.to)} of ${citation.file}`;
      const target = { path: slashes(citation.file), line: citation.from, changed: changed > 0 };
      return changed > 0
        ? { status: 'code-only', detail: `Code cited only: ${where}, ${changed === citation.to - citation.from + 1 ? 'all' : changed} of them added or changed by this session.`, target }
        : { status: 'code-only', detail: `Code cited only: ${where}, existing code.`, target };
    }
  }
}

const NO_ANSWER: Record<AcceptanceEvidenceState, string> = {
  none: 'No answer yet. Ask for proof to get one.',
  found: 'No answer: the evidence block has no line for this criterion.',
  missing: 'No answer: no evidence block found in the last reply.',
};

/**
 * The view of every criterion. `judged` holds the host's verdict per criterion number for the citations it could
 * check; a criterion without an entry reads No answer. A tick wins and keeps what ADE found underneath.
 */
export function buildView(fold: AcceptanceFold, judged: ReadonlyMap<number, Judged>): AcceptanceView {
  const evidence: AcceptanceEvidenceState = fold.evidence ? (fold.evidence.found ? 'found' : 'missing') : 'none';
  const entries = new Map((fold.evidence?.entries ?? []).map((e) => [e.number, e.citation]));
  const criteria: AcceptanceCriterion[] = fold.criteria.map((text, i) => {
    const number = i + 1;
    const citation = entries.get(number) ?? null;
    const j: Judged = (citation && judged.get(number)) || { status: 'no-answer', detail: NO_ANSWER[evidence], target: null };
    const tick = fold.checks.get(number);
    if (tick) return { number, text, status: 'checked', detail: `Checked by you${tick.note ? `: ${tick.note}` : '.'}`, citation, target: j.target, underlying: j.status, note: tick.note };
    return { number, text, status: j.status, detail: j.detail, citation, target: j.target, underlying: null, note: null };
  });
  return {
    criteria,
    source: fold.source,
    shown: criteria.filter((c) => c.status === 'shown' || c.status === 'checked').length,
    evidence,
    evidenceTurn: fold.evidence?.turnIndex ?? null,
    citedTests: criteria.filter((c) => c.citation?.kind === 'test').length,
  };
}

// ------------------------------------------------------------------------------------------------ copy

export const ACCEPTANCE_WORDS = {
  section: 'Acceptance evidence',
  button: 'Acceptance',
  honest: 'Checked against the newest checkpoint and what ADE saw run. No model reads your code; landing is never blocked.',
  noBlock: 'No evidence block found',
} as const;

const STATUS_WORD: Record<AcceptanceStatus, string> = {
  shown: 'Shown',
  stale: 'Shown out of date',
  failed: 'Test failed',
  'not-run': 'Test not run',
  'code-only': 'Code cited only',
  broken: 'Citation broken',
  'not-done': 'Agent says not done',
  'no-answer': 'No answer',
  unreadable: 'Could not read',
  checked: 'Checked by you',
};

export const acceptanceStatusWord = (s: AcceptanceStatus) => STATUS_WORD[s];

/** Shown or ticked by the user. */
export const isShown = (c: Pick<AcceptanceCriterion, 'status'>) => c.status === 'shown' || c.status === 'checked';

/** "No criteria" or "Acceptance: 2 of 5 shown". */
export function acceptanceChipText(view: Pick<AcceptanceView, 'criteria' | 'shown'> | null): string {
  if (!view || !view.criteria.length) return 'No criteria';
  return `Acceptance: ${view.shown} of ${view.criteria.length} shown`;
}

/** One line per criterion not shown, for the land and merge confirmations and the audit entry. */
export function acceptanceOpenLines(view: Pick<AcceptanceView, 'criteria'> | null): string[] {
  return (view?.criteria ?? []).filter((c) => !isShown(c)).map((c) => `Criterion ${c.number} (${STATUS_WORD[c.status]}): ${c.text}`);
}

/** The sentence the land confirmation adds, or '' when every criterion is shown. */
export function acceptanceLandWarning(view: Pick<AcceptanceView, 'criteria'> | null): string {
  const open = acceptanceOpenLines(view);
  if (!open.length) return '';
  return `${open.length} acceptance criteri${open.length === 1 ? 'on is' : 'a are'} not shown: ${open.join('; ')}.`;
}

/** "Ask for proof": the editable request. Nothing is sent until the user presses Send. */
export function evidenceRequest(criteria: readonly string[]): string {
  return [
    'Show how each acceptance criterion below is met. Do not change any code for this reply.',
    '',
    ...criteria.map((c, i) => `${i + 1}. ${c}`),
    '',
    `At the end of your reply, add one fenced \`${EVIDENCE_FENCE}\` block with one line per numbered criterion: either a test (its file and test name), or code (its file and line range), or "not done" with a reason. For example:`,
    '',
    `\`\`\`${EVIDENCE_FENCE}`,
    '1. test: path/to/file.test.ts :: name of the test',
    '2. code: path/to/file.ts:10-24',
    '3. not done: why it is not done yet',
    '```',
  ].join('\n');
}

/** "Tell the agent": a draft about the criteria not shown, with what ADE found for each. */
export function tellAgentText(view: Pick<AcceptanceView, 'criteria'>): string {
  const open = view.criteria.filter((c) => !isShown(c));
  return [
    'These acceptance criteria are not shown yet:',
    ...open.map((c) => `${c.number}. ${c.text} (${c.detail})`),
    '',
    `Finish what is missing, run the tests that show it, then reply with a new \`${EVIDENCE_FENCE}\` block for every criterion, in the same form as before.`,
  ].join('\n');
}

// ------------------------------------------------------------------------------------------------ Run cited tests

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const tool = (t: string) => baseName(t).toLowerCase().replace(/\.(?:cmd|exe|js|mjs|cjs|ps1)$/, '');

/**
 * A run configuration's command narrowed to the cited tests where its runner takes a filter: Vitest and Jest
 * (`<files> -t <names>`), Node's test runner (`--test-name-pattern`), pytest (`<files> -k <names>`). Anything else
 * runs as configured, and `filtered` says so. `files` are relative to the configuration's folder.
 */
export function filteredCommand(argv: readonly string[], tests: readonly { file: string; name: string }[]): { argv: string[]; filtered: boolean } {
  const names = [...new Set(tests.map((t) => t.name.split(/\s+>\s+/).pop()!.trim()))];
  const files = [...new Set(tests.map((t) => t.file))];
  const pattern = names.map(escapeRe).join('|');
  const tools = argv.map(tool);
  if (tools.includes('vitest') || tools.includes('jest')) return { argv: [...argv, ...files, '-t', pattern], filtered: true };
  const testFlag = argv.indexOf('--test');
  if (testFlag !== -1 && (tools[0] === 'node' || tools.includes('node'))) {
    return { argv: [...argv.slice(0, testFlag + 1), `--test-name-pattern=${pattern}`, ...argv.slice(testFlag + 1), ...files], filtered: true };
  }
  if (tools.includes('pytest')) return { argv: [...argv, ...files, '-k', names.join(' or ')], filtered: true };
  return { argv: [...argv], filtered: false };
}
