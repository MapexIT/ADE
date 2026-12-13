import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('AP-02: undecided approvals stay pinned and counted under the timeline; full access becomes the default once confirmed', async () => {
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  // Before full access was ever confirmed, a session without the sandbox starts on Ask.
  await page.keyboard.press('Control+n');
  const dialog = page.getByRole('dialog', { name: 'New session' });
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  const profile = dialog.getByLabel('Permission profile');
  await expect(profile).toHaveValue('ask');
  await expect(dialog.getByText('Pick Full access and confirm it once to make it the default.')).toBeVisible();
  await page.getByLabel('What should the agent do?').fill(['ask npm test', 'ask git status', 'say Done.'].join('\n'));
  await page.getByLabel('Title (optional)').fill('Pinned task');
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'Pinned task' })).toBeVisible();

  const bar = page.getByRole('region', { name: 'Approvals waiting' });
  const toggle = bar.getByRole('button', { name: /approval waiting for you/ });
  await expect(toggle).toContainText('1 approval waiting for you');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(bar.getByRole('region', { name: 'Approval request' })).toContainText('npm test');
  await bar.getByRole('button', { name: 'Allow once' }).click();
  // The next request shows in the open list straight away.
  await expect(bar.getByRole('region', { name: 'Approval request' })).toContainText('git status');
  await bar.getByRole('button', { name: 'Allow once' }).click();
  await expect(page.getByText('Turn 1 · finished')).toBeVisible();
  await expect(bar).toHaveCount(0);

  // Confirming full access once makes it the default for the next session.
  await page.keyboard.press('Control+n');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await profile.selectOption({ label: 'Full access, without the sandbox' });
  await dialog.getByRole('checkbox', { name: /I understand that Fake agent runs without the sandbox/ }).check();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await page.keyboard.press('Control+n');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await expect(profile).toHaveValue('autonomous');
  await expect(dialog.getByRole('checkbox', { name: /I understand that Fake agent runs without the sandbox/ })).toBeChecked();
  await app.close();
});
