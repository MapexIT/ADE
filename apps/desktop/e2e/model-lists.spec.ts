import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('ST-09: a model added in Settings, CLIs is offered in the session and used; a hidden one is gone', async () => {
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, makeRepo());
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('say One.');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('main', { name: 'Session' }).getByText('Turn 1 · finished')).toBeVisible({ timeout: 20_000 });

  await page.keyboard.press('Control+,');
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'CLIs' }).click();
  await expect(dialog.getByRole('region', { name: 'Codex models' })).toBeVisible();
  const fake = dialog.getByRole('region', { name: 'Fake agent models' });
  await fake.getByRole('checkbox', { name: /Fake large/ }).uncheck();
  await fake.getByRole('button', { name: 'Add a Fake agent model' }).click();
  await fake.getByLabel('Fake agent model 1 id').fill('two words');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(/The model lists were not saved: A model id has no spaces/)).toBeVisible();
  await fake.getByLabel('Fake agent model 1 id').fill('fake-new');
  await fake.getByLabel('Fake agent model 1 name').fill('Fake new');
  if (process.env.ADE_SHOTS) await page.screenshot({ path: `${process.env.ADE_SHOTS}/model-lists.png` });
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toBeHidden();

  await page.getByTestId('agent-settings').click();
  const model = page.getByLabel('Model', { exact: true });
  await expect(model.locator('option')).toHaveText(['Fake small', 'Fake new']);
  await model.selectOption('fake-new');
  await expect(page.getByTestId('agent-settings')).toContainText('Fake new', { timeout: 20_000 });
  if (process.env.ADE_SHOTS) await page.screenshot({ path: `${process.env.ADE_SHOTS}/model-picker.png` });
  await app.close();
});
