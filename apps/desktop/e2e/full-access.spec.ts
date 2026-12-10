import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('CN-12: full access without the sandbox is confirmed first and shown in the session', async () => {
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  await page.keyboard.press('Control+n');
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('What should the agent do?').fill('ask make deploy\nsay Deployed.');
  await dialog.getByLabel('Title (optional)').fill('Full access task');
  await dialog.getByRole('radio', { name: /Fake agent/ }).check();
  await expect(dialog.getByText('Checking the sandbox…')).toHaveCount(0);
  // Where the sandbox works it may be on by default; full access is for a session without it.
  const sandbox = dialog.getByRole('checkbox', { name: /Run in the sandbox|Run inside WSL/ });
  if (await sandbox.isChecked()) await sandbox.uncheck();
  if (process.env.SHOT) await dialog.screenshot({ path: `${process.env.SHOT}/dialog-agent.png` });

  await dialog.getByLabel('Permission profile').selectOption({ label: 'Full access, without the sandbox' });
  await expect(dialog.getByText(/can change any file and run any command your account can/)).toBeVisible();
  const start = dialog.getByRole('button', { name: 'Start session' });
  await expect(start).toBeDisabled();
  await expect(dialog.getByText('Confirm full access without the sandbox first.')).toBeVisible();
  await dialog.getByRole('checkbox', { name: /I understand that Fake agent runs without the sandbox/ }).check();
  if (process.env.SHOT) await dialog.screenshot({ path: `${process.env.SHOT}/dialog-full-access.png` });
  await start.click();

  // Nothing asks: the command the agent wanted runs without an approval card.
  await expect(page.getByText('Deployed.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Approval request' })).toHaveCount(0);
  const header = page.getByTestId('session-header');
  await expect(header.getByText('Full access', { exact: true })).toBeVisible();
  await expect(header.getByText('Not sandboxed', { exact: true })).toBeVisible();
  await app.close();
});
