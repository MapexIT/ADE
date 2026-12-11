import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('RV-20: Check the base sorts failures into new and failed before, and tests the agent\'s claim', async () => {
  const repo = makeRepo();
  // lint already fails on the base; test fails only when marker.txt says "broken".
  writeFileSync(join(repo, 'lint.js'), "console.log(\"src/lint.ts(3,1): error TS2304: Cannot find name 'x'.\");\nprocess.exit(1);\n");
  writeFileSync(
    join(repo, 'test.js'),
    "const t = require('fs').readFileSync('marker.txt', 'utf8');\nif (t.includes('broken')) { console.log('src/marker.ts(1,1): error TS9999: marker is broken'); process.exit(1); }\n",
  );
  writeFileSync(join(repo, 'marker.txt'), 'ok\n');
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'demo' }, null, 2));
  execFileSync('git', ['add', '-A'], { windowsHide: true, cwd: repo });
  execFileSync('git', ['commit', '-q', '-m', 'checks'], { windowsHide: true, cwd: repo });

  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  // Two run configurations (Run page), chosen as checks in Review.
  await page.keyboard.press('Control+6');
  for (const [name, command] of [
    ['lint', 'node lint.js'],
    ['test', 'node test.js'],
  ] as const) {
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByLabel('Command').fill(command);
    await page.getByRole('button', { name: 'Save configuration' }).click();
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue('');
  }

  await page.keyboard.press('Control+1');
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('edit marker.txt broken\nsay The lint failure is pre-existing.');
  await page.getByLabel('Title (optional)').fill('Baseline task');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'Baseline task' })).toBeVisible();
  await expect(page.getByText('Turn 1 · finished')).toBeVisible({ timeout: 30_000 });
  // The receipt notices the sentence before anything has run.
  const receipt = page.getByRole('region', { name: 'Turn receipt' });
  await expect(receipt).toContainText('The agent says a failure was there before the session');

  await page.keyboard.press('Control+7');
  const checks = page.getByRole('region', { name: 'Checks' });
  await checks.getByRole('button', { name: 'Choose checks' }).click();
  await checks.getByRole('checkbox', { name: /^lint/ }).check();
  await checks.getByRole('checkbox', { name: /^test/ }).check();
  await expect(checks.getByRole('checkbox', { name: /Check the base whenever a check fails/ })).not.toBeChecked();
  await checks.getByRole('button', { name: 'Choose checks' }).click();
  await checks.getByRole('button', { name: 'Run checks' }).click();
  await expect(checks.getByText(/^Failed · exit 1$/)).toHaveCount(2, { timeout: 30_000 });
  await expect(checks.getByText('Did it fail before the session?')).toHaveCount(2);

  await checks.getByRole('button', { name: 'Check the base for all (2)' }).click();
  await expect(checks.getByText('Failed before the session: the same problem on the base')).toBeVisible({ timeout: 60_000 });
  await expect(checks.getByText(/^New in this session: passes on the base \([0-9a-f]{7}\), fails here$/)).toBeVisible({ timeout: 60_000 });
  await expect(checks.getByText(/^Checked \d+ s ago$/)).toHaveCount(2);

  // The problem list: the new one opens at its file.
  await checks.getByRole('button', { name: 'Show the problems (1)' }).first().click();
  await expect(checks.getByRole('list', { name: 'Failed before' })).toContainText('src/lint.ts:3');
  if (process.env.ADE_SHOTS) await checks.screenshot({ path: `${process.env.ADE_SHOTS}/baseline-checks.png` });

  // The land confirmation says which check passes on the base; landing stays possible.
  await page.getByRole('button', { name: 'Apply to my checkout' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('1 check fails here and passes on the base.');
  await expect(dialog.getByRole('button', { name: 'Apply to my checkout' })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Keep it' }).click();

  // "Send only the new failures" fills the message box with the test problem, not the lint one.
  await checks.getByRole('button', { name: 'Send only the new failures' }).click();
  const box = page.getByRole('textbox', { name: 'Message Fake agent' });
  await expect(box).toHaveValue(/TS9999/);
  await expect(box).not.toHaveValue(/TS2304/);
  await expect(box).toHaveValue(/This problem was already there before you started; leave it unless asked\.$/);
  await expect(receipt).toContainText('Confirmed for lint: fails on the base too');
  if (process.env.ADE_SHOTS) await receipt.screenshot({ path: `${process.env.ADE_SHOTS}/baseline-receipt.png` });
  await app.close();
});
