import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('PL-13: a working session is closed from its card in the Sessions list, after a second press', async () => {
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('edit notes.txt hello\nhang');
  await page.getByLabel('Title (optional)').fill('Long task');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();

  const working = page.getByRole('region', { name: 'Working' });
  await expect(working.getByText('Long task')).toBeVisible();
  const close = working.getByRole('button', { name: /^Close session .*Long task/ });
  await close.click();
  // The first press only arms it, and says what will happen.
  await expect(page.getByRole('status').filter({ hasText: 'Press Close again' })).toContainText('kept as a patch for 30 days');
  await expect(working.getByText('Long task')).toBeVisible();
  await working.getByRole('button', { name: /^Confirm closing session .*Long task/ }).click();

  await expect(page.getByRole('region', { name: 'Working' })).toBeHidden();
  await expect(page.getByText(/Closed .*Long task\. Its changes are kept as a patch for 30 days\./)).toBeVisible();
  // It now sits under Done, where it can be deleted.
  await page.getByRole('button', { name: /Done · show 1/ }).click();
  await expect(page.getByRole('region', { name: 'Done' }).getByRole('button', { name: /^Delete session .*Long task/ })).toBeVisible();
  await app.close();
});
