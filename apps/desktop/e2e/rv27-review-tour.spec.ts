import { expect, test, type Page } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

async function startSession(page: Page, title: string, prompt: string) {
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill(prompt);
  await page.getByLabel('Title (optional)').fill(title);
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
}

test('RV-27: a review tour orders the stops, shows their evidence and keeps progress per stop', async () => {
  test.setTimeout(180_000);
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  // Turn 1: app.ts imports util.ts, util.test.ts tests it, and a generated file goes to Skim.
  await startSession(
    page,
    'Tour task',
    [
      "edit src/app.ts import { util } from './util';\\nexport const app = util + 1;\\n",
      'edit src/util.ts export const util = 1;\\n',
      "edit src/util.test.ts import { util } from './util';\\ntest('util', () => expect(util).toBe(1));\\n",
      'edit dist/bundle.js var app=2;\\n',
    ].join('\n'),
  );
  await expect(page.getByText('Turn 1 · finished')).toBeVisible();

  await page.keyboard.press('Control+2');
  const files = page.getByRole('complementary', { name: 'Changed files' });
  await files.getByRole('button', { name: 'Tour', exact: true }).click();
  const tour = files.getByRole('navigation', { name: 'Review tour' });
  await expect(tour.getByRole('region', { name: 'Turn 1' })).toContainText('edit src/app.ts');
  await expect(tour.getByRole('button')).toHaveText([/^1\.src\/util\.ts$/, /^2\.src\/util\.test\.ts$/, /^3\.src\/app\.ts$/, /^4\.Skim · 1 file$/]);
  await expect(page.getByTestId('tour-progress')).toHaveText('4 stops · 0 reviewed');

  // The open stop: its file in the diff and its evidence in words.
  const stop = page.getByTestId('tour-stop');
  await expect(stop.getByRole('heading')).toHaveText('Stop 1 of 4 · 0 reviewed · Turn 1');
  await expect(stop.getByTestId('tour-approval')).toHaveText('The agent did not ask for approval for this edit.');
  await expect(stop.getByTestId('tour-checks')).toHaveText('No test, build, lint or type check ran after this change.');
  await expect(stop.getByTestId('tour-coverage')).toHaveText('No coverage data.');
  await expect(page.locator('.editor.modified .view-line').filter({ hasText: 'export const util = 1;' }).first()).toBeVisible();

  // Mark it: the tour moves on to the test, which says what it tests.
  await stop.getByRole('button', { name: 'Mark stop as reviewed' }).click();
  await expect(stop.getByRole('heading')).toHaveText('Stop 2 of 4 · 1 reviewed · Turn 1');
  await expect(stop).toContainText('Tests src/util.ts');
  await expect(page.getByTestId('tour-progress')).toHaveText('4 stops · 1 reviewed');
  await stop.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(stop).toContainText('Uses src/util.ts, shown earlier');
  await stop.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(stop.getByRole('heading')).toHaveText('Stop 4 of 4 · 1 reviewed · Skim');
  await expect(stop).toContainText('dist/bundle.js');
  await expect(stop).toContainText('Generated');
  await expect(stop.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
  await tour.getByRole('button', { name: /^1\.\s*src\/util\.ts/ }).click();
  await expect(stop.getByRole('button', { name: 'Mark stop as not reviewed' })).toBeVisible();

  // Turn 2 rewrites util.ts: its stop reads "Changed since you reviewed" when Review opens again.
  await page.keyboard.press('Control+1');
  await page.getByLabel('Message Fake agent').fill('edit src/util.ts export const util = 2;\\n');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Turn 2 · finished')).toBeVisible();
  await page.keyboard.press('Control+2');
  await files.getByRole('button', { name: 'Tour', exact: true }).click();
  await expect(tour.getByRole('region', { name: 'Turn 2' })).toContainText('Changed since you reviewed');
  await expect(page.getByTestId('tour-progress')).toHaveText('4 stops · 0 reviewed · 1 changed since you reviewed');
  await tour.getByRole('region', { name: 'Turn 2' }).getByRole('button', { name: /src\/util\.ts/ }).click();
  await expect(stop).toContainText('Changed since you reviewed: a later turn changed these lines.');
  await stop.getByRole('button', { name: 'Mark stop as reviewed' }).click();
  await expect(page.getByTestId('tour-progress')).toHaveText('4 stops · 1 reviewed');
  await app.close();
});
