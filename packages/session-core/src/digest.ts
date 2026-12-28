import type { AgentId, PlanEntry, PromptGroup, SessionEvent, VerifyCategory } from '@ade/contracts';
import type { Redactor } from './redact.ts';
import { turnsOf } from './trace.ts';
import { usageTotals, usageTurns } from './usage.ts';

/**
 * HI-21: a session digest, one file a person who does not run ADE can read: what was asked, what the agent answered,
 * the plan, the approvals, the checks and the diff. Built from the session's events and its patch; pure.
 */

/** The session's changes as the host found them. */
export type DigestChanges =
  | {
      kind: 'patch';
      /** `git diff` of the session's base to its latest state. */
      patch: string;
      /** The patch was cut to fit. */
      truncated: boolean;
      /** RV-17: the changes grouped by the prompt whose turn wrote them, when the worktree is there to trace. */
      byPrompt: readonly PromptGroup[] | null;
      /** Where the patch came from when it is not the worktree as it is now, in words. */
      note: string | null;
    }
  | { kind: 'none'; reason: string };

export interface DigestInput {
  agentId: AgentId;
  title: string;
  /** The agent's name and version, in words. */
  agent: string;
  /** The workspace's name, never its path. */
  workspaceName: string;
  startedAt: string;
  endedAt: string | null;
  /** The session's state in words, for an open session ("Ready"). */
  state: string;
  events: readonly SessionEvent[];
  changes: DigestChanges;
  generatedAt: string;
}

export interface DigestTurn {
  index: number;
  startedAt: string;
  prompt: string;
  /** The agent's last message of the turn (its final answer); null when it said nothing. */
  answer: string | null;
  toolCalls: number;
  /** Why it stopped, in words, when it did not simply finish; null while it is still working. */
  ended: string | null;
}

export interface DigestApproval {
  at: string;
  title: string;
  decision: string;
  by: string;
  note: string | null;
}

export interface DigestReceipt {
  turnIndex: number;
  claims: { category: VerifyCategory; quote: string; status: string; evidence: string | null }[];
  findings: { text: string; paths: string[]; more: number; detail: string | null }[];
}

export interface DigestCheck {
  turnIndex: number;
  name: string;
  result: string;
  passed: boolean;
}

export interface DigestModel {
  title: string;
  agent: string;
  workspaceName: string;
  startedAt: string;
  endedAt: string | null;
  state: string;
  costUsd: number | null;
  generatedAt: string;
  turns: DigestTurn[];
  plan: PlanEntry[] | null;
  approvals: DigestApproval[];
  receipts: DigestReceipt[];
  checks: DigestCheck[];
  changes: DigestChanges;
}

export interface DigestFile {
  path: string;
  additions: number;
  deletions: number;
  binary: boolean;
  lines: string[];
}

export interface Digest {
  html: string;
  markdown: string;
  redacted: { secrets: number; paths: number };
}

const CLAIM_STATUS: Record<string, string> = { supported: 'Supported', stale: 'Out of date', contradicted: 'Contradicted', unseen: 'Not seen' };
const FINDING: Record<string, string> = {
  'phantom-edit': 'An edit Git does not see',
  'tests-skipped': 'Tests switched off or narrowed',
  'tests-deleted': 'Test files deleted',
  'unreported-change': 'Files changed without a reported edit',
};
const CATEGORY: Record<VerifyCategory, string> = { tests: 'Tests', build: 'Build', lint: 'Lint', types: 'Type check', verified: 'Verified' };
const PLAN_STATUS: Record<PlanEntry['status'], string> = { pending: 'To do', in_progress: 'In progress', completed: 'Done' };

/** Who decided an approval, in words. */
export function decidedByWords(decidedBy: string): string {
  if (decidedBy === 'user') return 'You';
  if (decidedBy === 'system') return 'ADE, when the turn ended';
  if (decidedBy.startsWith('profile:')) return `The ${decidedBy.slice(8)} profile`;
  if (decidedBy.startsWith('rule:')) return 'A workspace rule';
  if (decidedBy.startsWith('auto')) return 'Answered automatically';
  return decidedBy;
}

const STOPS: Record<string, string> = {
  end_turn: '',
  cancelled: 'Stopped',
  max_tokens: 'Stopped at the token limit',
  max_turn_requests: 'Stopped at the request limit',
  refusal: 'The agent refused',
};

/** The digest's content, from the session's events. Nothing is redacted yet. Pure. */
export function digestModel(input: DigestInput): DigestModel {
  const events = input.events;
  const endedTurns = new Map<string, string>();
  // As the Scorecard counts it (HI-14).
  const costs = events.filter((e) => e.type === 'agent.features' || e.type === 'turn.ended');
  const costUsd = costs.some((e) => e.type === 'turn.ended') ? usageTotals(usageTurns({ id: '', agentId: input.agentId, events: costs })).cost : null;
  let plan: PlanEntry[] | null = null;
  const requests = new Map<string, Extract<SessionEvent, { type: 'permission.requested' }>>();
  const approvals: DigestApproval[] = [];
  const receipts: DigestReceipt[] = [];
  const checks: DigestCheck[] = [];
  for (const e of events) {
    if (e.type === 'turn.ended') {
      endedTurns.set(e.turnId, e.stopReason);
    } else if (e.type === 'plan.updated') plan = e.entries.length ? e.entries : null;
    else if (e.type === 'permission.requested') requests.set(e.requestId, e);
    else if (e.type === 'permission.decided') {
      const req = requests.get(e.requestId);
      const option = e.decision.outcome === 'selected' ? req?.options.find((o) => o.optionId === (e.decision as { optionId: string }).optionId) : undefined;
      approvals.push({
        at: e.ts,
        title: req?.title ?? 'A request',
        decision: e.decision.outcome === 'cancelled' ? 'Withdrawn' : (option?.name ?? 'Answered'),
        by: decidedByWords(e.decidedBy),
        note: e.note,
      });
    } else if (e.type === 'receipt.issued') {
      if (!e.claims.length && !e.findings.length) continue;
      receipts.push({
        turnIndex: e.turnIndex,
        claims: e.claims.map((c) => ({ category: c.category, quote: c.quote, status: CLAIM_STATUS[c.status] ?? c.status, evidence: c.evidence })),
        findings: e.findings.map((f) => ({ text: FINDING[f.kind] ?? f.kind, paths: [...f.paths], more: f.more, detail: f.detail })),
      });
    } else if (e.type === 'receipt.checked') {
      for (const c of e.checks)
        checks.push({
          turnIndex: e.turnIndex,
          name: c.name,
          passed: c.exitCode === 0,
          result: c.exitCode === 0 ? 'Passed' : c.exitCode === null ? 'Did not finish' : `Failed (exit ${c.exitCode})`,
        });
    }
  }
  const turns: DigestTurn[] = turnsOf(events).map((t) => {
    const own = t.events.filter((e) => !('parentToolCallId' in e && e.parentToolCallId));
    const answer = own.findLast((e): e is Extract<SessionEvent, { type: 'agent.message' }> => e.type === 'agent.message');
    const tools = new Set(own.flatMap((e) => (e.type === 'tool.call' ? [e.toolCallId] : [])));
    const stop = endedTurns.get(t.turnId);
    return {
      index: t.index,
      startedAt: t.startedAt,
      prompt: t.prompt,
      answer: answer?.text.trim() ? answer.text.trim() : null,
      toolCalls: tools.size,
      ended: stop === undefined ? null : (STOPS[stop] ?? `Stopped: ${stop}`),
    };
  });
  return {
    title: input.title,
    agent: input.agent,
    workspaceName: input.workspaceName,
    startedAt: input.startedAt,
    endedAt: input.endedAt,
    state: input.state,
    costUsd,
    generatedAt: input.generatedAt,
    turns,
    plan,
    approvals,
    receipts,
    checks,
    changes: input.changes,
  };
}

/** Splits a `git diff` into its files, counting added and removed lines. Pure. */
export function parseDigestPatch(patch: string): DigestFile[] {
  const files: DigestFile[] = [];
  let cur: DigestFile | null = null;
  let inHunk = false;
  for (const raw of patch.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.startsWith('diff --git ')) {
      cur = { path: headerPath(line), additions: 0, deletions: 0, binary: false, lines: [line] };
      files.push(cur);
      inHunk = false;
      continue;
    }
    if (!cur) continue;
    cur.lines.push(line);
    if (!inHunk) {
      if (line.startsWith('+++ ') && line !== '+++ /dev/null') cur.path = unquote(line.slice(4)).replace(/^b\//, '');
      else if (line.startsWith('--- ') && line !== '--- /dev/null' && cur.path === '') cur.path = unquote(line.slice(4)).replace(/^a\//, '');
      else if (line.startsWith('rename to ')) cur.path = unquote(line.slice(10));
      else if (/^Binary files .* differ$/.test(line) || line === 'GIT binary patch') cur.binary = true;
    }
    if (line.startsWith('@@')) inHunk = true;
    else if (inHunk && line.startsWith('+')) cur.additions += 1;
    else if (inHunk && line.startsWith('-')) cur.deletions += 1;
  }
  for (const f of files) while (f.lines.length > 1 && f.lines.at(-1) === '') f.lines.pop();
  return files;
}

function headerPath(line: string): string {
  const m = /^diff --git (?:"?a\/)(.*?)"? "?b\/(.*?)"?$/.exec(line);
  return m ? unquote(m[2]!) : '';
}

/** Git quotes a path with unusual characters (`"a/sp\tace"`); this undoes the common escapes. */
function unquote(path: string): string {
  if (!(path.startsWith('"') && path.endsWith('"'))) return path;
  return path
    .slice(1, -1)
    .replace(/\\([\\"tn])/g, (_m, c: string) => (c === 't' ? '\t' : c === 'n' ? '\n' : c));
}

/** HTML text with every character that could start markup escaped; control characters become U+FFFD. Pure. */
export function escapeHtml(text: string): string {
  return (
    text
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '\uFFFD')
    .replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
  );
}

/** A time as `2026-12-19 10:04 UTC`, the same on every machine. Pure. */
export function digestTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

const cost = (usd: number | null) => (usd === null ? 'Not reported' : `$${usd.toFixed(2)}`);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "12 secrets and 40 paths redacted". Pure. */
export function redactedSentence(r: { secrets: number; paths: number }): string {
  if (!r.secrets && !r.paths) return 'Nothing needed redacting';
  return `${plural(r.secrets, 'secret')} and ${plural(r.paths, 'path')} redacted`;
}

/** A file name for the digest, from the session's name. Pure. */
export function digestFileName(title: string, generatedAt: string, ext: 'html' | 'md'): string {
  const base = title.normalize('NFKD').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'session';
  return `${base}-digest-${generatedAt.slice(0, 10)}.${ext}`;
}

/** Builds both files from the session: every text is redacted first, the patch as a whole. Pure. */
export function buildDigest(input: DigestInput, redactor: Redactor): Digest {
  const model = redactor.deep(digestModel(input));
  const redacted = redactor.counts();
  return { html: digestHtml(model, redacted), markdown: digestMarkdown(model, redacted), redacted };
}

function promptGroupLabel(g: PromptGroup): string {
  if (g.kind === 'turn' && g.turnIndex !== null) return `Prompt ${g.turnIndex + 1}`;
  if (g.kind === 'user') return 'Your own edits';
  if (g.kind === 'unreported') return g.turnIndex !== null ? `Prompt ${g.turnIndex + 1}, without a reported edit` : 'Without a reported edit';
  return 'Not traced';
}

function groupFiles(g: PromptGroup): string[] {
  return [...new Set(g.hunks.map((h) => h.path))];
}

// The tokens of docs/UI.md, inlined: the file must open with nothing else.
const STYLE = `
:root{color-scheme:dark;--bg:#07070B;--surface:#0E0E14;--raised:#191922;--sunken:#040407;--line:#272438;--ink:#FAFAFA;--muted:#A1A1AA;--accent:#8B5CF6;--accent-soft:#C4B5FD;--tint:#1D1530;--attention:#DDD6FE}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans",sans-serif}
main{max-width:980px;margin:0 auto;padding:32px 24px 64px}
h1{font-size:24px;margin:0 0 4px}
h2{font-size:17px;margin:36px 0 12px;padding-bottom:6px;border-bottom:1px solid var(--line)}
h3{font-size:14px;margin:0 0 8px}
p{margin:0 0 8px}
.muted{color:var(--muted)}
.facts{display:grid;grid-template-columns:max-content 1fr;gap:4px 16px;margin:16px 0;padding:12px 16px;background:var(--surface);border:1px solid var(--line);border-radius:8px}
.facts dt{color:var(--muted)}.facts dd{margin:0}
.note{padding:8px 12px;border:1px solid var(--accent);background:var(--tint);border-radius:8px;color:var(--attention)}
.turn{margin:0 0 16px;padding:12px 16px;background:var(--surface);border:1px solid var(--line);border-radius:8px}
.label{font-size:12px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--accent-soft);margin:8px 0 4px}
.text{white-space:pre-wrap;overflow-wrap:anywhere}
table{border-collapse:collapse;width:100%}
th,td{text-align:left;vertical-align:top;padding:6px 8px;border-bottom:1px solid var(--line)}
th{color:var(--muted);font-weight:600}
code,pre{font-family:ui-monospace,"Cascadia Code","JetBrains Mono",Consolas,"DejaVu Sans Mono",monospace;font-size:12.5px}
details{margin:0 0 10px;background:var(--surface);border:1px solid var(--line);border-radius:8px}
summary{cursor:pointer;padding:8px 12px;font-family:ui-monospace,Consolas,monospace;font-size:13px}
summary:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
pre.diff{margin:0;padding:8px 0;background:var(--sunken);overflow-x:auto;border-top:1px solid var(--line);border-radius:0 0 8px 8px}
pre.diff span{display:block;padding:0 12px;white-space:pre}
pre.diff .add{background:#1D1530;color:#C4B5FD}
pre.diff .del{background:#1F1F24;color:#FFFFFF;text-decoration:line-through;text-decoration-color:#716C86}
pre.diff .hunk{color:var(--muted)}
ul,ol{margin:0;padding-left:20px}
@media print{
:root{color-scheme:light}
body{background:#fff;color:#000;font-size:11pt}
.facts,.turn,details,.note{background:#fff;border-color:#999;color:#000}
.muted,th,.facts dt,pre.diff .hunk{color:#333}
.label{color:#000}
pre.diff{background:#fff;border-color:#999}
pre.diff span{white-space:pre-wrap;overflow-wrap:anywhere}
pre.diff .add{background:#fff;color:#000;font-weight:600}
pre.diff .del{background:#fff;color:#000;text-decoration-color:#000}
summary{list-style:none}
details,.turn{break-inside:avoid-page}
}`;

/** The digest as one HTML file: no script, no outside resource, a strict content security policy. Pure. */
export function digestHtml(m: DigestModel, redacted: { secrets: number; paths: number }): string {
  const e = escapeHtml;
  const out: string[] = [];
  out.push(
    '<!DOCTYPE html>',
    '<html lang="en-GB">',
    '<head>',
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; script-src 'none'; base-uri 'none'; form-action 'none'">`,
    '<meta name="referrer" content="no-referrer">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${e(m.title)} - session digest</title>`,
    `<style>${STYLE}</style>`,
    '</head>',
    '<body>',
    '<main>',
    `<h1>${e(m.title)}</h1>`,
    `<p class="muted">Session digest from ADE, made ${e(digestTime(m.generatedAt))}. It was saved on the computer it was made on; nothing was uploaded.</p>`,
    '<dl class="facts">',
    `<dt>Agent</dt><dd>${e(m.agent)}</dd>`,
    `<dt>Workspace</dt><dd>${e(m.workspaceName)}</dd>`,
    `<dt>Started</dt><dd>${e(digestTime(m.startedAt))}</dd>`,
    `<dt>Ended</dt><dd>${m.endedAt ? e(digestTime(m.endedAt)) : `Not yet (${e(m.state)})`}</dd>`,
    `<dt>Cost</dt><dd>${e(cost(m.costUsd))}</dd>`,
    `<dt>Prompts</dt><dd>${m.turns.length}</dd>`,
    '</dl>',
    `<p class="note">${e(redactedSentence(redacted))}. Secrets, tokens, local paths and user names in paths are replaced with placeholders such as [redacted], &lt;repository&gt; and &lt;home&gt;.</p>`,
  );

  out.push('<h2>Conversation</h2>');
  if (!m.turns.length) out.push('<p class="muted">No prompt was sent.</p>');
  for (const t of m.turns) {
    out.push(
      `<section class="turn" aria-label="Prompt ${t.index + 1}">`,
      `<h3>Prompt ${t.index + 1} <span class="muted">${e(digestTime(t.startedAt))}</span></h3>`,
      `<div class="text">${t.prompt ? e(t.prompt) : '<span class="muted">No text</span>'}</div>`,
      '<p class="label">Answer</p>',
      `<div class="text">${t.answer ? e(t.answer) : `<span class="muted">${t.ended === null ? 'Still working' : 'No answer'}</span>`}</div>`,
      `<p class="muted">${e(plural(t.toolCalls, 'tool call'))}${t.ended ? ` · ${e(t.ended)}` : ''}</p>`,
      '</section>',
    );
  }

  if (m.plan) {
    out.push('<h2>Plan</h2>', '<ol>');
    for (const p of m.plan) out.push(`<li>${e(p.content)} <span class="muted">(${e(PLAN_STATUS[p.status])})</span></li>`);
    out.push('</ol>');
  }

  out.push('<h2>Approvals</h2>');
  if (!m.approvals.length) out.push('<p class="muted">No approval was asked for.</p>');
  else {
    out.push('<table><thead><tr><th scope="col">When</th><th scope="col">Request</th><th scope="col">Decision</th><th scope="col">By</th></tr></thead><tbody>');
    for (const a of m.approvals)
      out.push(`<tr><td>${e(digestTime(a.at))}</td><td class="text">${e(a.title)}${a.note ? `<br><span class="muted">Note: ${e(a.note)}</span>` : ''}</td><td>${e(a.decision)}</td><td>${e(a.by)}</td></tr>`);
    out.push('</tbody></table>');
  }

  out.push('<h2>Checks</h2>');
  if (!m.receipts.length && !m.checks.length) out.push('<p class="muted">No claim to check and no check was run.</p>');
  for (const r of m.receipts) {
    out.push(`<h3>Receipt of prompt ${r.turnIndex + 1}</h3>`, '<ul>');
    for (const c of r.claims) out.push(`<li>${e(CATEGORY[c.category] ?? c.category)}: <strong>${e(c.status)}</strong>. “${e(c.quote)}”${c.evidence ? ` <span class="muted">(${e(c.evidence)})</span>` : ''}</li>`);
    for (const f of r.findings)
      out.push(`<li>${e(f.text)}${f.paths.length ? `: <code>${f.paths.map(e).join('</code>, <code>')}</code>` : ''}${f.more ? ` and ${f.more} more` : ''}${f.detail ? ` <span class="muted">(${e(f.detail)})</span>` : ''}</li>`);
    out.push('</ul>');
  }
  if (m.checks.length) {
    out.push('<h3>Checks ADE ran</h3>', '<table><thead><tr><th scope="col">Check</th><th scope="col">After prompt</th><th scope="col">Result</th></tr></thead><tbody>');
    for (const c of m.checks) out.push(`<tr><td><code>${e(c.name)}</code></td><td>${c.turnIndex + 1}</td><td>${c.passed ? '' : '<strong>'}${e(c.result)}${c.passed ? '' : '</strong>'}</td></tr>`);
    out.push('</tbody></table>');
  }

  out.push('<h2>Changes</h2>');
  if (m.changes.kind === 'none') out.push(`<p class="muted">${e(m.changes.reason)}</p>`);
  else {
    const files = parseDigestPatch(m.changes.patch);
    const add = files.reduce((n, f) => n + f.additions, 0);
    const del = files.reduce((n, f) => n + f.deletions, 0);
    out.push(`<p>${e(plural(files.length, 'file'))} changed, ${add} added and ${del} removed lines.</p>`);
    if (m.changes.note) out.push(`<p class="muted">${e(m.changes.note)}</p>`);
    if (m.changes.truncated) out.push('<p class="note">The diff is too long for one file and was cut; the last files are missing.</p>');
    if (m.changes.byPrompt?.length) {
      out.push('<h3>By prompt</h3>', '<table><thead><tr><th scope="col">Written by</th><th scope="col">Lines</th><th scope="col">Files</th></tr></thead><tbody>');
      for (const g of m.changes.byPrompt)
        out.push(`<tr><td>${e(promptGroupLabel(g))}</td><td>+${g.additions} −${g.deletions}</td><td>${groupFiles(g).map((p) => `<code>${e(p)}</code>`).join(', ')}</td></tr>`);
      out.push('</tbody></table>', '<h3>By file</h3>');
    }
    for (const f of files) {
      // One line of markup: inside <pre> a line break between the lines' spans would show as an empty line.
      const lines = f.lines.map((l) => {
        const cls = l.startsWith('@@') ? 'hunk' : l.startsWith('+') && !l.startsWith('+++ ') ? 'add' : l.startsWith('-') && !l.startsWith('--- ') ? 'del' : '';
        return `<span${cls ? ` class="${cls}"` : ''}>${e(l) || ' '}</span>`;
      });
      out.push(`<details open><summary>${e(f.path)} <span class="muted">${f.binary ? 'binary' : `+${f.additions} −${f.deletions}`}</span></summary><pre class="diff"><code>${lines.join('')}</code></pre></details>`);
    }
    if (!files.length) out.push('<p class="muted">The session changed no file.</p>');
  }

  out.push('</main>', '</body>', '</html>', '');
  return out.join('\n');
}

/** A fence longer than any run of backticks in the text, so the text cannot close it. Pure. */
export function fenceFor(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  return '`'.repeat(Math.max(3, longest + 1));
}

const fenced = (text: string, lang = 'text') => {
  const f = fenceFor(text);
  return `${f}${lang}\n${text}\n${f}`;
};

/** Markdown in a table cell: no line breaks, pipes and markup characters escaped. */
const cell = (text: string) => text.replace(/\r?\n/g, ' ').replace(/([\\|`*_[\]<>])/g, '\\$1');
/** Markdown in running text: markup characters escaped so nothing becomes a link, HTML or emphasis. */
const inline = (text: string) => text.replace(/\r?\n/g, ' ').replace(/([\\`*_[\]<>#!|])/g, '\\$1');

/** The digest as Markdown: prompts, answers and the diff in fenced blocks, so none of it is read as markup. Pure. */
export function digestMarkdown(m: DigestModel, redacted: { secrets: number; paths: number }): string {
  const out: string[] = [];
  out.push(
    `# ${inline(m.title)}`,
    '',
    `Session digest from ADE, made ${digestTime(m.generatedAt)}. It was saved on the computer it was made on; nothing was uploaded.`,
    '',
    `- Agent: ${inline(m.agent)}`,
    `- Workspace: ${inline(m.workspaceName)}`,
    `- Started: ${digestTime(m.startedAt)}`,
    `- Ended: ${m.endedAt ? digestTime(m.endedAt) : `Not yet (${inline(m.state)})`}`,
    `- Cost: ${cost(m.costUsd)}`,
    `- Prompts: ${m.turns.length}`,
    '',
    `> ${redactedSentence(redacted)}. Secrets, tokens, local paths and user names in paths are replaced with placeholders such as \\[redacted\\], \\<repository\\> and \\<home\\>.`,
    '',
    '## Conversation',
    '',
  );
  if (!m.turns.length) out.push('No prompt was sent.', '');
  for (const t of m.turns) {
    out.push(`### Prompt ${t.index + 1} (${digestTime(t.startedAt)})`, '', t.prompt ? fenced(t.prompt) : '_No text_', '', '**Answer**', '');
    out.push(t.answer ? fenced(t.answer, 'markdown') : `_${t.ended === null ? 'Still working' : 'No answer'}_`, '');
    out.push(`${plural(t.toolCalls, 'tool call')}${t.ended ? ` · ${t.ended}` : ''}`, '');
  }
  if (m.plan) {
    out.push('## Plan', '');
    m.plan.forEach((p, i) => out.push(`${i + 1}. ${inline(p.content)} (${PLAN_STATUS[p.status]})`));
    out.push('');
  }
  out.push('## Approvals', '');
  if (!m.approvals.length) out.push('No approval was asked for.', '');
  else {
    out.push('| When | Request | Decision | By |', '| --- | --- | --- | --- |');
    for (const a of m.approvals) out.push(`| ${digestTime(a.at)} | ${cell(a.title)}${a.note ? ` (note: ${cell(a.note)})` : ''} | ${cell(a.decision)} | ${cell(a.by)} |`);
    out.push('');
  }
  out.push('## Checks', '');
  if (!m.receipts.length && !m.checks.length) out.push('No claim to check and no check was run.', '');
  for (const r of m.receipts) {
    out.push(`### Receipt of prompt ${r.turnIndex + 1}`, '');
    for (const c of r.claims) out.push(`- ${CATEGORY[c.category] ?? c.category}: **${c.status}**. "${inline(c.quote)}"${c.evidence ? ` (${inline(c.evidence)})` : ''}`);
    for (const f of r.findings) out.push(`- ${f.text}${f.paths.length ? `: ${f.paths.map(inline).join(', ')}` : ''}${f.more ? ` and ${f.more} more` : ''}${f.detail ? ` (${inline(f.detail)})` : ''}`);
    out.push('');
  }
  if (m.checks.length) {
    out.push('### Checks ADE ran', '', '| Check | After prompt | Result |', '| --- | --- | --- |');
    for (const c of m.checks) out.push(`| ${cell(c.name)} | ${c.turnIndex + 1} | ${c.passed ? c.result : `**${c.result}**`} |`);
    out.push('');
  }
  out.push('## Changes', '');
  if (m.changes.kind === 'none') out.push(m.changes.reason, '');
  else {
    const files = parseDigestPatch(m.changes.patch);
    const add = files.reduce((n, f) => n + f.additions, 0);
    const del = files.reduce((n, f) => n + f.deletions, 0);
    out.push(`${plural(files.length, 'file')} changed, ${add} added and ${del} removed lines.`, '');
    if (m.changes.note) out.push(m.changes.note, '');
    if (m.changes.truncated) out.push('> The diff is too long for one file and was cut; the last files are missing.', '');
    if (m.changes.byPrompt?.length) {
      out.push('### By prompt', '', '| Written by | Lines | Files |', '| --- | --- | --- |');
      for (const g of m.changes.byPrompt) out.push(`| ${promptGroupLabel(g)} | +${g.additions} −${g.deletions} | ${groupFiles(g).map(cell).join(', ')} |`);
      out.push('', '### By file', '');
    }
    for (const f of files) out.push(`#### ${inline(f.path)} (${f.binary ? 'binary' : `+${f.additions} −${f.deletions}`})`, '', fenced(f.lines.join('\n'), 'diff'), '');
    if (!files.length) out.push('The session changed no file.', '');
  }
  return out.join('\n');
}
