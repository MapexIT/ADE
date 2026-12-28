import { expect, test } from '@playwright/test';
import { launch, makeRepo, openPage, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('PL-01: what was started in one repository stays its own when another is open', async () => {
  test.setTimeout(180_000);
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, makeRepo('first-repo'));
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('first-repo');
  // A session that waits for an answer, and a terminal.
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('ask npm test');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await expect(page.getByRole('radio', { name: /Fake agent/ })).toBeChecked();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByTestId('session-header')).toContainText(/Waiting|Needs/i, { timeout: 60_000 });
  await openPage(page, 'Terminals');
  await page.getByRole('button', { name: /^New terminal/ }).first().click();
  await page.getByRole('menuitem', { name: /^Plain/ }).first().click();
  await expect(page.locator('.xterm').filter({ visible: true }).first()).toBeVisible({ timeout: 30_000 });

  // In the terminal, Ctrl O is the shell's.
  await openPage(page, 'Sessions');
  await stubDirectoryPicker(app, makeRepo('second-repo'));
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('second-repo');
  await openPage(page, 'Terminals');
  await expect(page.getByText(/first-repo/).first()).toBeVisible();

  // Needs you opens the session in its own repository.
  await page.getByRole('button', { name: /^Needs you/ }).first().click();
  await page.getByRole('dialog', { name: 'Needs you' }).getByRole('option').first().getByRole('button').first().click();
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('first-repo');
  await expect(page.getByTestId('session-header')).toBeVisible();
  await app.close();
});
