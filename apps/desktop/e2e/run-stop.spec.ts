import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('CR-02: a run started on the Run page shows its state, and can be stopped after looking away', async () => {
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir());
  try {
    await page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(app, repo);
    await page.keyboard.press('Control+o');
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
    await page.keyboard.press('Control+6');

    await page.getByLabel('Name', { exact: true }).fill('Forever');
    await page.getByLabel('Command').fill('node -e setInterval(()=>{},1000)');
    await page.getByRole('button', { name: 'Save configuration' }).click();
    await page.getByLabel('Configuration', { exact: true }).selectOption({ label: 'Forever (yours)' });
    await page.getByRole('button', { name: 'Run the configuration' }).click();
    const state = page.getByRole('status', { name: /^Run Forever: / });
    await expect(state).toHaveText('Running', { timeout: 20_000 });

    // Away and back: the run is still known, and listed with the terminals.
    await page.keyboard.press('Control+5');
    await expect(page.getByText(/Run · node -e/).filter({ visible: true })).toHaveCount(1);
    await page.keyboard.press('Control+6');
    await expect(state).toHaveText('Running');

    await page.getByRole('button', { name: 'Stop the run Forever' }).click();
    await expect(state).toHaveText('Stopped', { timeout: 20_000 });
    await expect(page.getByRole('button', { name: 'Stop the run Forever' })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Run history' }).getByText('node -e setInterval(()=>{},1000)')).toBeVisible({ timeout: 20_000 });
  } finally {
    await app.close();
  }
});
