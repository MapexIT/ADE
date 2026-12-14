import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

/** Parallel and session start bug hunt: the new-session dialog with hostile input. */
test('new session: the title stops at 200 characters, and a missing base branch is named', async () => {
  const repo = makeRepo();
  const data = userDataDir();
  const { app, page } = await launch(data);
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('say hi');
  await page.getByLabel('Title (optional)').fill('x'.repeat(250));
  await expect(page.getByLabel('Title (optional)')).toHaveValue('x'.repeat(200));
  await page.getByLabel('Base branch or commit').fill('no-such-branch');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByText('"no-such-branch" is not a branch or commit in this repository.')).toBeVisible();
  // The dialog stays open with what was typed, so the base can be fixed.
  await expect(page.getByLabel('Base branch or commit')).toHaveValue('no-such-branch');
  await page.getByLabel('Base branch or commit').fill('HEAD');
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('main', { name: 'Session' }).getByRole('heading', { level: 1 })).toBeVisible();
  await app.close();
});
