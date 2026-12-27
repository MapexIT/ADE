import { expect, test } from '@playwright/test';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('ST-03: every file can be attached; with only tracked files on, @! still finds the rest', async () => {
  const { app, page } = await launch(userDataDir());
  const shot = async (name: string) => {
    if (process.env.ADE_SHOTS) await page.waitForTimeout(300).then(() => page.screenshot({ path: `${process.env.ADE_SHOTS}/${name}.png` }));
  };
  const repo = makeRepo();
  appendFileSync(join(repo, '.git', 'info', 'exclude'), 'secret.local\n');
  writeFileSync(join(repo, 'secret.local'), 'A=1\n');
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('say One.');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('main', { name: 'Session' }).getByText('Turn 1 · finished')).toBeVisible({ timeout: 20_000 });

  const box = page.getByRole('textbox', { name: /^Message Fake agent/ });
  const option = page.getByTestId('file-menu').getByRole('option').first();
  await box.pressSequentially('see @secret');
  await expect(option).toContainText('secret.local');
  await expect(option).toContainText('your checkout');
  await shot('attach-all');
  await box.press('Enter');
  await expect(box).toHaveValue('see @secret.local ');
  await expect(page.getByLabel('Attachments')).toContainText('secret.local');
  await page.getByRole('button', { name: 'Remove secret.local' }).click();
  await box.fill('');

  await page.keyboard.press('Control+,');
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
  await dialog.getByTestId('set-attach-git-only').check();
  await shot('attach-setting');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toBeHidden();

  await box.pressSequentially('@secret');
  await expect(page.getByText('No file tracked by Git matches. Type @! to search every file.')).toBeVisible();
  await shot('attach-none');
  await box.fill('');
  await box.pressSequentially('@READ');
  await expect(option).toHaveText('README.md');
  await box.fill('');
  await box.pressSequentially('@!secret');
  await expect(option).toContainText('secret.local');
  await box.press('Enter');
  await expect(box).toHaveValue('@secret.local ');
  await expect(page.getByLabel('Attachments')).toContainText('secret.local');

  await page.getByRole('button', { name: 'Attach file' }).click();
  const picker = page.getByRole('dialog', { name: 'Attach a file' });
  await expect(picker.getByRole('option', { name: 'README.md' })).toBeVisible();
  await expect(picker.getByRole('option', { name: /secret/ })).toHaveCount(0);
  await picker.getByRole('checkbox', { name: 'Include files Git does not track' }).check();
  await expect(picker.getByRole('option', { name: /secret/ })).toBeVisible();
  await shot('attach-picker');
  const outside = join(userDataDir(), 'elsewhere.txt');
  writeFileSync(outside, 'hello\n');
  await picker.getByTestId('attach-outside').setInputFiles(outside);
  await expect(picker).toBeHidden();
  await expect(page.getByLabel('Attachments')).toContainText('elsewhere.txt');
  await app.close();
});
