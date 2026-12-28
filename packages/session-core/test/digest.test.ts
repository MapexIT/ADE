import type { NewSessionEvent, SessionEvent } from '@ade/contracts';
import { describe, expect, it } from 'vitest';
import {
  buildDigest,
  decidedByWords,
  digestFileName,
  digestHtml,
  digestMarkdown,
  digestModel,
  digestTime,
  escapeHtml,
  fenceFor,
  parseDigestPatch,
  redactedSentence,
  type DigestChanges,
  type DigestInput,
} from '../src/digest.ts';
import { makeRedactor } from '../src/redact.ts';

type DistributiveNew = NewSessionEvent extends infer T ? (T extends unknown ? Omit<T, 'sessionId'> : never) : never;
let seq = 0;
const ev = (e: DistributiveNew, ts = '2026-12-19T10:00:00.000Z'): SessionEvent => ({ ...e, sessionId: 's1', seq: seq++, ts }) as SessionEvent;

const PATCH = [
  'diff --git a/src/a.ts b/src/a.ts',
  'index 1111111..2222222 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1,2 +1,2 @@',
  ' keep',
  '-old line',
  '+new line',
  'diff --git a/new.md b/new.md',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/new.md',
  '@@ -0,0 +1,2 @@',
  '+# Title',
  '+--- not a header',
  'diff --git a/gone.txt b/gone.txt',
  'deleted file mode 100644',
  '--- a/gone.txt',
  '+++ /dev/null',
  '@@ -1 +0,0 @@',
  '-bye',
  'diff --git a/logo.png b/logo.png',
  'Binary files a/logo.png and b/logo.png differ',
  '',
].join('\n');

const PATHS = { workspace: 'C:\\Users\\Máté\\repo', userData: 'C:\\Users\\Máté\\AppData\\Roaming\\ADE', worktrees: ['C:\\Users\\Máté\\.ade\\wt\\s1'], home: 'C:\\Users\\Máté' };

function session(): SessionEvent[] {
  return [
    ev({ type: 'user.message', content: [{ type: 'text', text: 'Fix the login bug' }], queued: false }),
    ev({ type: 'turn.started', turnId: 't0', index: 0 }, '2026-12-19T10:00:05.000Z'),
    ev({ type: 'agent.message', messageId: 'm0', text: 'Looking at it.' }),
    ev({ type: 'tool.call', toolCallId: 'c1', title: 'Read src/a.ts', kind: 'read', status: 'completed', content: [], locations: [] }),
    ev({ type: 'tool.update', toolCallId: 'c1', title: null, status: 'completed', content: null }),
    ev({ type: 'tool.call', toolCallId: 'c2', title: 'Edit src/a.ts', kind: 'edit', status: 'completed', content: [], locations: [] }),
    ev({ type: 'tool.call', toolCallId: 'sub1', title: 'Sub-agent read', kind: 'read', status: 'completed', content: [], locations: [], parentToolCallId: 'c2' }),
    ev({ type: 'agent.message', messageId: 'sub', text: 'Sub-agent says hi', parentToolCallId: 'c2' }),
    ev({ type: 'permission.requested', requestId: 'r1', toolCallId: 'c2', title: 'Run npm test', kind: 'execute', detail: null, options: [{ optionId: 'ok', name: 'Allow once', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] }),
    ev({ type: 'permission.decided', requestId: 'r1', decision: { outcome: 'selected', optionId: 'ok' }, decidedBy: 'user', note: null }, '2026-12-19T10:01:00.000Z'),
    ev({ type: 'plan.updated', entries: [{ content: 'Find the bug', priority: 'high', status: 'completed' }, { content: 'Fix it', priority: 'high', status: 'in_progress' }] }),
    ev({ type: 'agent.message', messageId: 'm1', text: 'Fixed it. Tests pass.\n' }),
    ev({ type: 'turn.ended', turnId: 't0', stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1, costUsd: 0.25, contextUsed: null, contextSize: null } }),
    ev({
      type: 'receipt.issued',
      turnId: 't0',
      turnIndex: 0,
      facts: { reportedEdits: 1, gitFiles: 1, commands: 1 } as never,
      claims: [{ category: 'tests', quote: 'Tests pass.', status: 'supported', evidence: 'npm test (exit 0)' }],
      findings: [{ kind: 'unreported-change', level: 'note', paths: ['src/b.ts'], more: 0, detail: null }],
      passed: ['tests'],
    }),
    ev({ type: 'receipt.checked', turnId: 't0', turnIndex: 0, checks: [{ name: 'npm test', categories: ['tests'], exitCode: 0 }, { name: 'npm run lint', categories: ['lint'], exitCode: 2 }, { name: 'tsc', categories: ['types'], exitCode: null }] }),
    ev({ type: 'user.message', content: [{ type: 'text', text: 'Now add a test' }], queued: false }),
    ev({ type: 'turn.started', turnId: 't1', index: 1 }),
    ev({ type: 'turn.ended', turnId: 't1', stopReason: 'cancelled', usage: { inputTokens: 1, outputTokens: 1, costUsd: 0.5, contextUsed: null, contextSize: null } }),
    ev({ type: 'user.message', content: [{ type: 'text', text: 'Third' }], queued: false }),
    ev({ type: 'turn.started', turnId: 't2', index: 2 }),
  ];
}

const input = (over: Partial<DigestInput> = {}, changes: DigestChanges = { kind: 'patch', patch: PATCH, truncated: false, byPrompt: null, note: null }): DigestInput => ({
  title: 'Fix login',
  agent: 'Claude Code 2.1',
  agentId: 'claude-code',
  workspaceName: 'repo',
  startedAt: '2026-12-19T09:59:00.000Z',
  endedAt: null,
  state: 'Ready',
  events: session(),
  changes,
  generatedAt: '2026-12-19T12:00:00.000Z',
  ...over,
});

describe('HI-21 digest model', () => {
  const m = digestModel(input());

  it('takes each prompt with the final answer of its turn, never intermediate or sub-agent messages', () => {
    expect(m.turns.map((t) => [t.index, t.prompt, t.answer])).toEqual([
      [0, 'Fix the login bug', 'Fixed it. Tests pass.'],
      [1, 'Now add a test', null],
      [2, 'Third', null],
    ]);
  });

  it('counts the top-level tool calls of a turn once each', () => {
    expect(m.turns[0]!.toolCalls).toBe(2);
  });

  it('says how a turn ended', () => {
    expect(m.turns.map((t) => t.ended)).toEqual(['', 'Stopped', null]);
  });

  it('sums the cost each turn reported, and says when none did', () => {
    expect(m.costUsd).toBe(0.5);
    const none = digestModel(input({ events: session().filter((e) => e.type !== 'turn.ended') }));
    expect(none.costUsd).toBeNull();
  });

  it('keeps the latest plan', () => {
    expect(m.plan?.map((p) => p.content)).toEqual(['Find the bug', 'Fix it']);
    expect(digestModel(input({ events: [ev({ type: 'plan.updated', entries: [] })] })).plan).toBeNull();
  });

  it('lists approvals with what, the option chosen, who and when', () => {
    expect(m.approvals).toEqual([{ at: '2026-12-19T10:01:00.000Z', title: 'Run npm test', decision: 'Allow once', by: 'You', note: null }]);
    const withdrawn = digestModel(input({ events: [ev({ type: 'permission.decided', requestId: 'x', decision: { outcome: 'cancelled' }, decidedBy: 'system', note: 'n' })] }));
    expect(withdrawn.approvals[0]).toMatchObject({ title: 'A request', decision: 'Withdrawn', by: 'ADE, when the turn ended', note: 'n' });
  });

  it('keeps receipts with claims and findings, and checks with their results', () => {
    expect(m.receipts).toEqual([
      {
        turnIndex: 0,
        claims: [{ category: 'tests', quote: 'Tests pass.', status: 'Supported', evidence: 'npm test (exit 0)' }],
        findings: [{ text: 'Files changed without a reported edit', paths: ['src/b.ts'], more: 0, detail: null }],
      },
    ]);
    expect(m.checks.map((c) => [c.name, c.result, c.passed])).toEqual([
      ['npm test', 'Passed', true],
      ['npm run lint', 'Failed (exit 2)', false],
      ['tsc', 'Did not finish', false],
    ]);
  });

  it('leaves out a receipt with nothing in it', () => {
    const empty = digestModel(input({ events: [ev({ type: 'receipt.issued', turnId: 't', turnIndex: 0, facts: {} as never, claims: [], findings: [], passed: [] })] }));
    expect(empty.receipts).toEqual([]);
  });
});

describe('HI-21 words', () => {
  it('names who decided', () => {
    expect(decidedByWords('user')).toBe('You');
    expect(decidedByWords('profile:Careful')).toBe('The Careful profile');
    expect(decidedByWords('rule:abc')).toBe('A workspace rule');
    expect(decidedByWords('auto-answer')).toBe('Answered automatically');
    expect(decidedByWords('other')).toBe('other');
  });

  it('says what was redacted', () => {
    expect(redactedSentence({ secrets: 12, paths: 40 })).toBe('12 secrets and 40 paths redacted');
    expect(redactedSentence({ secrets: 1, paths: 1 })).toBe('1 secret and 1 path redacted');
    expect(redactedSentence({ secrets: 0, paths: 0 })).toBe('Nothing needed redacting');
  });

  it('writes times the same on every machine', () => {
    expect(digestTime('2026-12-19T10:04:59.000Z')).toBe('2026-12-19 10:04 UTC');
    expect(digestTime('not a date')).toBe('not a date');
  });

  it('makes a file name from the session name', () => {
    expect(digestFileName('Fix: the <login> bug', '2026-12-19T12:00:00.000Z', 'html')).toBe('Fix-the-login-bug-digest-2026-12-19.html');
    expect(digestFileName('///', '2026-12-19T12:00:00.000Z', 'md')).toBe('session-digest-2026-12-19.md');
    expect(digestFileName('Café', '2026-12-19', 'md')).toBe('Cafe-digest-2026-12-19.md');
  });
});

describe('HI-21 patch parsing', () => {
  const files = parseDigestPatch(PATCH);

  it('splits the patch into files with their line counts', () => {
    expect(files.map((f) => [f.path, f.additions, f.deletions, f.binary])).toEqual([
      ['src/a.ts', 1, 1, false],
      ['new.md', 2, 0, false],
      ['gone.txt', 0, 1, false],
      ['logo.png', 0, 0, true],
    ]);
  });

  it('keeps every line of a file, without a trailing empty one', () => {
    expect(files[0]!.lines[0]).toBe('diff --git a/src/a.ts b/src/a.ts');
    expect(files[0]!.lines.at(-1)).toBe('+new line');
    expect(files[3]!.lines.at(-1)).not.toBe('');
  });

  it('reads CRLF patches, renames and quoted paths', () => {
    const crlf = parseDigestPatch('diff --git a/x b/x\r\n--- a/x\r\n+++ b/x\r\n@@ -1 +1 @@\r\n-a\r\n+b\r\n');
    expect(crlf[0]).toMatchObject({ path: 'x', additions: 1, deletions: 1 });
    expect(crlf[0]!.lines.some((l) => l.endsWith('\r'))).toBe(false);
    expect(parseDigestPatch('diff --git a/old b/new\nsimilarity index 100%\nrename from old\nrename to new\n')[0]!.path).toBe('new');
    expect(parseDigestPatch('diff --git "a/sp\\tace" "b/sp\\tace"\n--- "a/sp\\tace"\n+++ "b/sp\\tace"\n')[0]!.path).toBe('sp\tace');
  });

  it('returns nothing for an empty patch', () => {
    expect(parseDigestPatch('')).toEqual([]);
  });
});

const HOSTILE = [
  '</script><script>alert(1)</script>',
  '<img src=x onerror=alert(1)>',
  '"><svg onload=alert(1)>',
  "' onmouseover='alert(1)",
  '<!-- comment --> <style>body{display:none}</style>',
  '<meta http-equiv="refresh" content="0;url=https://example.com">',
  '&lt;already escaped&gt; & ampersand',
  'NUL\u0000 and bell\u0007',
].join('\n');

describe('HI-21 HTML escaping', () => {
  it('escapes every character that could start markup', () => {
    expect(escapeHtml('<a href="x">\'&\'</a>')).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
    expect(escapeHtml('a\u0000b\u001Fc\td\ne')).toBe('a\uFFFDb\uFFFDc\td\ne');
  });

  it('never lets hostile content from any field become markup', () => {
    const events: SessionEvent[] = [
      ev({ type: 'user.message', content: [{ type: 'text', text: HOSTILE }], queued: false }),
      ev({ type: 'turn.started', turnId: 'h', index: 0 }),
      ev({ type: 'permission.requested', requestId: 'r', toolCallId: 'c', title: HOSTILE, kind: null, detail: null, options: [{ optionId: 'o', name: HOSTILE, kind: 'allow_once' }] }),
      ev({ type: 'permission.decided', requestId: 'r', decision: { outcome: 'selected', optionId: 'o' }, decidedBy: HOSTILE, note: HOSTILE }),
      ev({ type: 'plan.updated', entries: [{ content: HOSTILE, priority: 'low', status: 'pending' }] }),
      ev({ type: 'agent.message', messageId: 'm', text: HOSTILE }),
      ev({ type: 'turn.ended', turnId: 'h', stopReason: HOSTILE, usage: null }),
      ev({ type: 'receipt.issued', turnId: 'h', turnIndex: 0, facts: {} as never, claims: [{ category: 'tests', quote: HOSTILE, status: 'unseen', evidence: HOSTILE }], findings: [{ kind: 'tests-deleted', level: 'warning', paths: [HOSTILE], more: 2, detail: HOSTILE }], passed: [] }),
      ev({ type: 'receipt.checked', turnId: 'h', turnIndex: 0, checks: [{ name: HOSTILE, categories: [], exitCode: 1 }] }),
    ];
    const patch = `diff --git a/x.html b/x.html\n--- a/x.html\n+++ b/x.html\n@@ -1 +1 @@\n-${HOSTILE.split('\n')[0]}\n+${HOSTILE.split('\n')[1]}\n`;
    const html = buildDigest(
      input({ title: HOSTILE, agent: HOSTILE, workspaceName: HOSTILE, state: HOSTILE, events }, { kind: 'patch', patch, truncated: true, byPrompt: [{ kind: 'turn', turnIndex: 0, prompt: HOSTILE, additions: 1, deletions: 1, hunks: [{ path: HOSTILE, line: 1, side: 'new', additions: 1, deletions: 1 }] }], note: HOSTILE }),
      makeRedactor(PATHS),
    ).html;
    // The only tags are the builder's own.
    const tags = new Set([...html.matchAll(/<\/?([a-zA-Z][\w-]*)/g)].map((t) => t[1]!.toLowerCase()));
    expect([...tags].sort()).toEqual(
      ['body', 'br', 'code', 'details', 'dd', 'dl', 'dt', 'div', 'h1', 'h2', 'h3', 'head', 'html', 'li', 'main', 'meta', 'ol', 'p', 'pre', 'section', 'span', 'strong', 'style', 'summary', 'table', 'tbody', 'td', 'th', 'thead', 'title', 'tr', 'ul'].sort(),
    );
    expect(html).not.toMatch(/<script|<img|<svg|<!--|<link/i);
    // Attribute values are only the builder's own.
    expect([...html.matchAll(/ ([a-z-]+)="/g)].map((a) => a[1]).filter((a) => !['lang', 'charset', 'http-equiv', 'content', 'name', 'class', 'scope', 'aria-label'].includes(a!))).toEqual([]);
    expect(html.match(/<meta /g)?.length).toBe(4);
    expect(html.match(/<style>/g)?.length).toBe(1);
    expect(html).toContain('&lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&amp;lt;already escaped&amp;gt;');
    expect(html).not.toContain('\u0000');
  });

  it('contains no script, no outside resource and a strict content security policy', () => {
    const html = buildDigest(input(), makeRedactor(PATHS)).html;
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain(`content="default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; script-src 'none'; base-uri 'none'; form-action 'none'"`);
    expect(html).not.toMatch(/<script|<link|<iframe|<img|@import|url\(|https?:\/\//i);
    expect(html).toContain('@media print');
  });
});

describe('HI-21 HTML content', () => {
  const html = digestHtml(digestModel(input()), { secrets: 2, paths: 3 });

  it('has the facts, the conversation, the plan, approvals, checks and the diff', () => {
    for (const s of ['Claude Code 2.1', 'repo', '2026-12-19 09:59 UTC', 'Not yet (Ready)', '$0.50', 'Fix the login bug', 'Fixed it. Tests pass.', '2 tool calls', 'Find the bug', '(Done)', 'Run npm test', 'Allow once', 'Supported', 'Failed (exit 2)', '4 files changed, 3 added and 2 removed lines.', 'src/a.ts', '+new line', '2 secrets and 3 paths redacted'])
      expect(html).toContain(s);
    expect(html).not.toContain('Looking at it.');
    expect(html).not.toContain('Sub-agent says hi');
    expect(html).toContain('<span class="add">+new line</span>');
    expect(html).toContain('<span class="del">-old line</span>');
    expect(html).toContain('<span class="hunk">@@ -1,2 +1,2 @@</span>');
    expect(html).toContain('logo.png <span class="muted">binary</span>');
  });

  it('says a still-running turn is working and an empty session sent nothing', () => {
    expect(html).toContain('Still working');
    const empty = digestHtml(digestModel(input({ events: [] }, { kind: 'none', reason: 'The changes are no longer kept.' })), { secrets: 0, paths: 0 });
    for (const s of ['No prompt was sent.', 'No approval was asked for.', 'No claim to check and no check was run.', 'The changes are no longer kept.', 'Nothing needed redacting']) expect(empty).toContain(s);
    expect(empty).not.toContain('<h2>Plan</h2>');
  });

  it('shows the changes by prompt when the trace is there, a note and a cut diff', () => {
    const traced = digestHtml(
      digestModel(
        input({}, {
          kind: 'patch',
          patch: PATCH,
          truncated: true,
          note: 'From the last checkpoint.',
          byPrompt: [
            { kind: 'turn', turnIndex: 0, prompt: 'Fix', additions: 3, deletions: 1, hunks: [{ path: 'src/a.ts', line: 1, side: 'new', additions: 1, deletions: 1 }, { path: 'src/a.ts', line: 9, side: 'new', additions: 2, deletions: 0 }] },
            { kind: 'user', turnIndex: null, prompt: null, additions: 1, deletions: 0, hunks: [{ path: 'new.md', line: 1, side: 'new', additions: 1, deletions: 0 }] },
            { kind: 'unreported', turnIndex: 1, prompt: null, additions: 0, deletions: 1, hunks: [] },
            { kind: 'unknown', turnIndex: null, prompt: null, additions: 0, deletions: 0, hunks: [] },
          ],
        }),
      ),
      { secrets: 0, paths: 0 },
    );
    for (const s of ['By prompt', 'Prompt 1', 'Your own edits', 'Prompt 2, without a reported edit', 'Not traced', '+3 −1', 'From the last checkpoint.', 'was cut']) expect(traced).toContain(s);
    expect(traced.match(/<code>src\/a\.ts<\/code>/g)?.length).toBe(1);
  });

  it('says when the session changed nothing', () => {
    expect(digestHtml(digestModel(input({}, { kind: 'patch', patch: '', truncated: false, byPrompt: null, note: null })), { secrets: 0, paths: 0 })).toContain('The session changed no file.');
  });
});

describe('HI-21 redaction', () => {
  const token = `ghp_${'a'.repeat(36)}`;
  const events: SessionEvent[] = [
    ev({ type: 'user.message', content: [{ type: 'text', text: `Read C:\\Users\\Máté\\repo\\src\\a.ts and use ${token}` }], queued: false }),
    ev({ type: 'turn.started', turnId: 't', index: 0 }),
    ev({ type: 'agent.message', messageId: 'm', text: 'Saved to C:\\Users\\Máté\\.ade\\wt\\s1\\out.txt and /home/someone/x; password=hunter2hunter2' }),
    // Not in the digest: what it contains is not counted.
    ev({ type: 'agent.message', messageId: 'm0', text: `C:\\Users\\Máté\\secret ${token}`, parentToolCallId: 'c' }),
    ev({ type: 'turn.ended', turnId: 't', stopReason: 'end_turn', usage: null }),
  ];
  const patch = `diff --git a/k.pem b/k.pem\n--- /dev/null\n+++ b/k.pem\n@@ -0,0 +1,3 @@\n+-----BEGIN PRIVATE KEY-----\n+MIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n+-----END PRIVATE KEY-----\n+home: C:\\Users\\Máté\\notes.txt\n`;
  const digest = buildDigest(input({ events, workspaceName: 'repo' }, { kind: 'patch', patch, truncated: false, byPrompt: null, note: null }), makeRedactor(PATHS));

  it('redacts secrets, local paths and user names in paths in every text and the diff', () => {
    for (const out of [digest.html, digest.markdown]) {
      expect(out).not.toMatch(/máté/i);
      expect(out).not.toContain(token);
      expect(out).not.toContain('hunter2');
      expect(out).not.toContain('someone');
      expect(out).not.toContain('MIIEvQIBADANBgkqhkiG9w0BAQEFAASC');
    }
    expect(digest.html).toContain('&lt;repository&gt;\\src\\a.ts');
    expect(digest.markdown).toContain('<repository>\\src\\a.ts');
    expect(digest.html).toContain('&lt;worktree&gt;\\out.txt');
    expect(digest.html).toContain('/home/&lt;user&gt;/x');
    expect(digest.html).toContain('password=[redacted]');
    expect(digest.html).toContain('&lt;home&gt;\\notes.txt');
  });

  it('counts only what the digest contains', () => {
    expect(digest.redacted).toEqual({ secrets: 3, paths: 4 });
  });
});

describe('HI-21 shared redactor', () => {
  it('replaces the user name in any users folder, keeping placeholders and the rest of the path', () => {
    const r = makeRedactor({ workspace: '/srv/repo', userData: '/srv/ade', worktrees: [], home: '/home/me' });
    expect(r.text('see D:\\Users\\Bob\\x.txt, c:/users/alice/y and /Users/carol/z and /home/me/q')).toBe('see D:\\Users\\<user>\\x.txt, c:/users/<user>/y and /Users/<user>/z and <home>/q');
    expect(r.text('/srv/repo/a and srv/home/x')).toBe('<repository>/a and srv/home/x');
    expect(r.counts()).toEqual({ secrets: 0, paths: 5 });
  });

  it('cleans every string inside a value', () => {
    const r = makeRedactor({ workspace: '/srv/repo', userData: '/srv/ade', worktrees: ['/srv/ade/wt/1'], home: '/home/me' });
    expect(r.deep({ a: ['/srv/ade/wt/1/f', 3, null], b: { c: `sk-ant-${'x'.repeat(30)}` } })).toEqual({ a: ['<worktree>/f', 3, null], b: { c: '[redacted]' } });
    expect(r.counts()).toEqual({ secrets: 1, paths: 1 });
  });
});

describe('HI-21 Markdown', () => {
  const md = digestMarkdown(digestModel(input()), { secrets: 0, paths: 1 });

  it('has every section, with prompts, answers and the diff fenced', () => {
    for (const s of ['# Fix login', '- Agent: Claude Code 2.1', '- Cost: $0.50', '## Conversation', '### Prompt 1', '```text\nFix the login bug\n```', '```markdown\nFixed it. Tests pass.\n```', '## Plan', '1. Find the bug (Done)', '## Approvals', '| 2026-12-19 10:01 UTC | Run npm test | Allow once | You |', '## Checks', '**Failed (exit 2)**', '## Changes', '#### src/a.ts (+1 −1)', '```diff\ndiff --git a/src/a.ts b/src/a.ts'])
      expect(md).toContain(s);
  });

  it('uses a fence longer than any backticks inside, and escapes markup outside fences', () => {
    expect(fenceFor('no ticks')).toBe('```');
    expect(fenceFor('a ```` b ` c')).toBe('`````');
    const hostile = digestMarkdown(
      digestModel(input({ title: '<img src=x onerror=alert(1)> [link](https://example.com)', events: [ev({ type: 'user.message', content: [{ type: 'text', text: 'end ```\n<script>' }], queued: false }), ev({ type: 'turn.started', turnId: 'x', index: 0 })] })),
      { secrets: 0, paths: 0 },
    );
    expect(hostile).toContain('# \\<img src=x onerror=alert(1)\\> \\[link\\](https://example.com)');
    expect(hostile).toContain('````text\nend ```\n<script>\n````');
  });
});
