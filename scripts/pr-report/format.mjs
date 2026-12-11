/**
 * Turns local check results into the Markdown comment posted on a pull request. Pure: no I/O, so it is unit-tested.
 *
 * @typedef {{ name: string, file: string, message: string }} Failure
 * @typedef {{ passed: number, failed: number, skipped: number }} Counts
 * @typedef {{
 *   label: string,
 *   ok: boolean,
 *   ms: number,
 *   counts?: Counts | null,
 *   failures?: Failure[],
 *   note?: string,
 * }} StepResult
 * @typedef {{ sha: string, branch: string, os: string, node: string, at: string }} RunInfo
 */

export const MARKER = '<!-- ade-local-test-report -->';
const MAX_FAILURES = 25;
const MAX_MESSAGE = 600;

/** "41 s", "2 min 5 s". */
export function duration(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  return `${Math.floor(s / 60)} min ${s % 60} s`;
}

/** "3,120 passed, 4 failed, 2 skipped": only the non-zero parts, passed always. */
export function countText(counts) {
  const parts = [`${counts.passed.toLocaleString('en-GB')} passed`];
  if (counts.failed) parts.push(`${counts.failed.toLocaleString('en-GB')} failed`);
  if (counts.skipped) parts.push(`${counts.skipped.toLocaleString('en-GB')} skipped`);
  return parts.join(', ');
}

/** Keeps a failure message short and safe inside a Markdown code fence. */
export function trimMessage(message) {
  // Terminal colour codes, which Vitest and Playwright put in their messages.
  // eslint-disable-next-line no-control-regex
  const flat = message.replace(/\u001b\[[0-9;]*m/g, '').replace(/```/g, "'''").trim();
  return flat.length > MAX_MESSAGE ? `${flat.slice(0, MAX_MESSAGE)}…` : flat;
}

/**
 * @param {StepResult[]} steps
 * @param {RunInfo} run
 * @returns {string}
 */
export function formatReport(steps, run) {
  const ok = steps.every((s) => s.ok);
  const lines = [
    MARKER,
    `## Local test results: ${ok ? 'all passed' : 'failures'}`,
    '',
    `Commit \`${run.sha.slice(0, 7)}\` on \`${run.branch}\` · ${run.os} · Node ${run.node} · ${run.at}`,
    '',
    '| Check | Result | Time |',
    '| --- | --- | --- |',
  ];
  for (const s of steps) {
    const result = s.counts ? `${s.ok ? 'Passed' : 'Failed'}: ${countText(s.counts)}` : s.ok ? 'Passed' : 'Failed';
    lines.push(`| ${s.label} | ${result}${s.note ? ` (${s.note})` : ''} | ${duration(s.ms)} |`);
  }
  const failing = steps.filter((s) => s.failures?.length);
  for (const s of failing) {
    const shown = s.failures.slice(0, MAX_FAILURES);
    lines.push('', `<details><summary>${s.label}: ${s.failures.length} failing</summary>`, '');
    for (const f of shown) {
      lines.push(`**${f.file}** › ${f.name}`, '', '```', trimMessage(f.message) || '(no message)', '```', '');
    }
    if (s.failures.length > shown.length) lines.push(`…and ${s.failures.length - shown.length} more.`, '');
    lines.push('</details>');
  }
  lines.push('', '_Run locally with `pnpm pr-report`. CI does not run on pull requests._');
  return lines.join('\n');
}

/**
 * Reads Vitest's JSON report (`--reporter=json`).
 * @returns {{ counts: Counts, failures: Failure[] }}
 */
export function readVitestJson(json, root) {
  const counts = { passed: json.numPassedTests ?? 0, failed: json.numFailedTests ?? 0, skipped: (json.numPendingTests ?? 0) + (json.numTodoTests ?? 0) };
  const failures = [];
  for (const file of json.testResults ?? []) {
    const rel = relative(file.name ?? '', root);
    const failed = (file.assertionResults ?? []).filter((a) => a.status === 'failed');
    for (const a of failed) failures.push({ file: rel, name: a.fullName ?? a.title ?? '', message: (a.failureMessages ?? []).join('\n') });
    // A file that failed to load has no failed assertion but a message of its own.
    if (!failed.length && file.status === 'failed' && file.message) failures.push({ file: rel, name: '(file failed to run)', message: file.message });
  }
  return { counts, failures };
}

/**
 * Reads Playwright's JSON report (`--reporter=json`).
 * @returns {{ counts: Counts, failures: Failure[] }}
 */
export function readPlaywrightJson(json) {
  const stats = json.stats ?? {};
  const counts = { passed: (stats.expected ?? 0) + (stats.flaky ?? 0), failed: stats.unexpected ?? 0, skipped: stats.skipped ?? 0 };
  const failures = [];
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        if (test.status !== 'unexpected') continue;
        const last = (test.results ?? []).at(-1);
        failures.push({ file: spec.file ?? suite.file ?? '', name: spec.title ?? '', message: last?.error?.message ?? '' });
      }
    }
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of json.suites ?? []) walk(suite);
  return { counts, failures };
}

function relative(path, root) {
  const norm = path.replace(/\\/g, '/');
  const base = root.replace(/\\/g, '/').replace(/\/$/, '');
  return norm.toLowerCase().startsWith(`${base.toLowerCase()}/`) ? norm.slice(base.length + 1) : norm;
}
