import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('CR-16: delete a configuration you added, hide a detected one and restore it', async () => {
  const repo = makeRepo(); // its package.json has a "test" script, detected as "npm test"
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  await page.keyboard.press('Control+6');
  await page.getByLabel('Name', { exact: true }).fill('Lint');
  await page.getByLabel('Command').fill('pnpm lint');
  await page.getByRole('button', { name: 'Save configuration' }).click();

  const list = page.getByRole('list', { name: 'Configurations' });
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await expect(list).toContainText('Lint');
  await expect(list).toContainText('Yours');
  await expect(list).toContainText('npm test');
  await expect(list).toContainText('Detected');

  await list.getByRole('button', { name: 'Delete configuration Lint' }).click();
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await expect(page.getByRole('combobox', { name: 'Configuration' })).not.toContainText('Lint');

  await list.getByRole('button', { name: 'Hide detected configuration npm test' }).click();
  await expect(list.getByRole('listitem')).toHaveCount(0);
  await expect(page.getByText('No configurations yet.')).toBeVisible();

  await page.getByRole('button', { name: 'Restore 1 hidden detected configuration' }).click();
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await expect(list).toContainText('npm test');
  await app.close();
});
