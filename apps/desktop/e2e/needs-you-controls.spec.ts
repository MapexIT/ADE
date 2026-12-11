import { expect, test, type Page } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

/** Escape closes the dialog (pressed again if a tooltip was open). */
async function closeDialog(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Needs you' });
  await expect(async () => {
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden({ timeout: 500 });
  }).toPass();
}

test('AP-12: Needs you has Dismiss all and an icon-only mute that crosses out the bell and survives a restart', async () => {
  const repo = makeRepo();
  const data = userDataDir();
  let { app, page } = await launch(data);
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('form Which one? | A | B');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByTestId('question-card')).toBeVisible();

  await page.getByRole('button', { name: /^Needs you: 1/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Needs you' });
  await expect(dialog.getByRole('option')).toContainText(['Which one?']);
  // A question waits for an answer, so there is nothing to dismiss, and the dialog says why.
  await expect(dialog.getByRole('button', { name: 'Dismiss all' })).toBeDisabled();
  await expect(dialog).toContainText('Approvals, questions and gates stay until you answer them.');

  const mute = dialog.getByRole('button', { name: 'Mute notifications' });
  // Lit while notifications are on.
  await expect(mute).toHaveAttribute('data-state', 'on');
  await expect(mute).toHaveText('');
  await mute.click();
  await expect(dialog.getByRole('button', { name: 'Unmute notifications' })).toHaveAttribute('data-state', 'muted');
  await closeDialog(page);
  await expect(page.getByRole('button', { name: 'Needs you: 1, notifications muted' })).toBeVisible();
  await app.close();

  ({ app, page } = await launch(data));
  await expect(page.getByRole('button', { name: /notifications muted/ })).toBeVisible();
  await page.getByRole('button', { name: /^Needs you/ }).click();
  const again = page.getByRole('dialog', { name: 'Needs you' });
  await again.getByRole('button', { name: 'Unmute notifications' }).click();
  await closeDialog(page);
  await expect(page.getByRole('button', { name: /notifications muted/ })).toHaveCount(0);
  await app.close();
});
