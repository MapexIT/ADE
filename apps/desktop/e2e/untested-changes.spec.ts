import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

/** A stand-in coverage tool: test files say which lines they run ("covers file:a-b"); it writes coverage/lcov.info. */
const COV = `const fs = require('fs');
const path = require('path');
const covered = new Set();
for (const f of fs.readdirSync('test')) {
  for (const m of fs.readFileSync(path.join('test', f), 'utf8').matchAll(/covers (\\S+):(\\d+)-(\\d+)/g)) {
    for (let l = +m[2]; l <= +m[3]; l++) covered.add(m[1] + ':' + l);
  }
}
let out = '';
for (const f of fs.readdirSync('src')) {
  const rel = 'src/' + f;
  out += 'SF:' + path.resolve(rel) + '\\n';
  fs.readFileSync(rel, 'utf8').split(/\\r?\\n/).forEach((t, i) => { if (t.trim()) out += 'DA:' + (i + 1) + ',' + (covered.has(rel + ':' + (i + 1)) ? 1 : 0) + '\\n'; });
  out += 'end_of_record\\n';
}
fs.mkdirSync('coverage', { recursive: true });
fs.writeFileSync('coverage/lcov.info', out);
`;

const BASE = ['function add(a, b) {', '  return a + b;', '}'];
const MUL = ['function mul(a, b) {', '  let r = 0;', '  for (let i = 0; i < b; i++) r += a;', '  const out = r;', '  return out;', '}'];

test('RV-25: Run coverage counts 6 untested lines, a later test brings it to 0, old tests flag them, and landing says so', async () => {
  // Three coverage runs, each with its own temporary worktree, and two agent turns.
  test.setTimeout(240_000);
  const repo = makeRepo();
  mkdirSync(join(repo, 'src'));
  mkdirSync(join(repo, 'test'));
  mkdirSync(join(repo, '.ade'));
  writeFileSync(join(repo, 'cov.js'), COV);
  writeFileSync(join(repo, 'src', 'math.js'), `${BASE.join('\n')}\n`);
  writeFileSync(join(repo, 'test', 'math.test.js'), '// covers src/math.js:1-3\n');
  writeFileSync(join(repo, '.ade', 'workspace.yaml'), 'coverage:\n  unit:\n    report: coverage/lcov.info\n    format: lcov\n');
  execFileSync('git', ['add', '-A'], { windowsHide: true, cwd: repo });
  execFileSync('git', ['commit', '-q', '-m', 'sources'], { windowsHide: true, cwd: repo });

  const { app, page } = await launch(userDataDir());
  try {
    await page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(app, repo);
    await page.keyboard.press('Control+o');
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

    // The run configuration .ade/workspace.yaml names under coverage.
    await page.keyboard.press('Control+6');
    await page.getByLabel('Name', { exact: true }).fill('unit');
    await page.getByLabel('Command').fill('node cov.js');
    await page.getByRole('button', { name: 'Save configuration' }).click();
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue('');

    await page.keyboard.press('Control+1');
    await page.keyboard.press('Control+n');
    await page
      .getByLabel('What should the agent do?')
      .fill(
        [
          `edit src/math.js ${[...BASE, ...MUL, ''].join('\\n')}`,
          'say Added mul.\\n\\n```ade-evidence\\n1. code: src/math.js:4-9\\n```',
          'Acceptance criteria:',
          '- multiplies two numbers',
        ].join('\n'),
      );
    await page.getByLabel('Title (optional)').fill('Coverage task');
    await page.getByRole('radio', { name: /Fake agent/ }).check();
    await page.getByRole('button', { name: 'Start session' }).click();
    await expect(page.getByRole('heading', { name: 'Coverage task' })).toBeVisible();
    await expect(page.getByText(/^Turn 1 finished/)).toBeVisible({ timeout: 30_000 });

    await page.keyboard.press('Control+7');
    const files = page.getByRole('complementary', { name: 'Changed files' });
    const section = files.getByRole('region', { name: 'Untested changes' });
    const summary = section.getByTestId('coverage-summary');
    await expect(summary).toHaveText('Not measured yet');
    await section.getByRole('button', { name: 'Run coverage', exact: true }).click();
    await expect(summary).toHaveText('Added lines run by tests: 0 of 6 · 6 never ran in 1 file', { timeout: 60_000 });
    await expect(section.getByRole('list', { name: 'Never ran, by turn' })).toHaveText('Turn 1 added 6 that never ran');
    await expect(section.getByRole('list', { name: 'Files with lines not run by tests' })).toContainText('6 not run by tests');

    // The file list and the diff: the count in words, and a hollow bar beside each of the 6 lines.
    await section.getByRole('list', { name: 'Files with lines not run by tests' }).getByRole('button', { name: 'src/math.js' }).click();
    await expect(page.getByTestId('untested-mark')).toHaveCount(2);
    await expect(page.locator('.monaco-editor .ade-untested-bar')).toHaveCount(6);

    // RV-24 evidence that cites code that never ran shows a note.
    await expect(files.getByRole('region', { name: 'Acceptance evidence' }).getByTestId('cited-untested')).toHaveText('Not run by tests: All 6 of these lines never ran in the coverage run.');
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/untested-1.png` });
    if (process.env.SHOT) await section.screenshot({ path: `${process.env.SHOT}/untested-section-1.png` });

    // Ask for tests fills the message box and sends nothing.
    await section.getByRole('button', { name: 'Ask for tests' }).click();
    const box = page.getByRole('textbox', { name: 'Message Fake agent' });
    await expect(box).toHaveValue(/- src\/math\.js: lines 4-9$/);
    await expect(page.getByText(/^Turn 2 finished/)).toHaveCount(0);

    // A later turn adds a test: the earlier result is out of date, and a run again shows 0.
    await box.fill('edit test/mul.test.js // covers src/math.js:4-9\\n\nsay Added a test.');
    await box.press('Enter');
    await expect(page.getByText(/^Turn 2 finished/)).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press('Control+7');
    await expect(section.getByText('Out of date', { exact: true })).toBeVisible();
    await section.getByRole('button', { name: 'Run coverage again' }).click();
    await expect(summary).toHaveText('Added lines run by tests: 6 of 6 · every added line ran', { timeout: 60_000 });
    await expect(section.getByText('Out of date', { exact: true })).toHaveCount(0);

    // Check against old tests: without the session's test file, those 6 lines never run.
    await section.getByRole('button', { name: 'Check against old tests' }).click();
    await expect(section.getByTestId('coverage-old-tests')).toHaveText('Run only by tests this session wrote: 6 lines in 1 file', { timeout: 60_000 });
    await expect(section).toContainText('The old-tests run left out 1 test file this session added.');
    await section.getByRole('list', { name: 'Files with lines run only by tests this session wrote' }).getByRole('button', { name: 'src/math.js' }).click();
    await expect(page.locator('.monaco-editor .ade-only-new-bar')).toHaveCount(6);
    if (process.env.SHOT) await section.screenshot({ path: `${process.env.SHOT}/untested-2.png` });

    // Landing still works, and the confirmation carries the sentence.
    await page.getByRole('button', { name: 'Apply to my checkout' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('6 added lines are run only by tests this session wrote.');
    await dialog.getByRole('button', { name: 'Apply to my checkout' }).click();
    await expect(page.getByText('This session has landed', { exact: true })).toBeVisible({ timeout: 30_000 });
  } finally {
    await app.close();
  }
});
