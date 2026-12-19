import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launch, lookAway, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('AP-17: attention windows hold a finished session, keep it across a restart and deliver it with Deliver now', async () => {
  const repo = makeRepo();
  const data = userDataDir();
  let { app, page } = await launch(data);
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  // Off by default: no chip, and no notifications button while unmuted.
  await expect(page.getByTestId('attention-chip')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Notifications/ })).toHaveCount(0);

  // Settings, General: every 30 minutes.
  await page.keyboard.press('Control+,');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  const choice = settings.locator('#settings-general').getByLabel('Attention windows');
  await expect(choice).toHaveValue('0');
  await choice.selectOption({ label: 'Every 30 minutes' });
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(settings).toBeHidden();

  // The chip says when the next delivery is, on :00 or :30; the drawer is in use now.
  const chip = page.getByTestId('attention-chip');
  await expect(chip).toHaveAttribute('aria-label', /^Next delivery \d\d:(00|30), 0 held$/);
  await expect(page.getByRole('button', { name: /^Notifications/ })).toBeVisible();

  // Looking away: a turn finishing in the session on screen would make no notice.
  await lookAway(page);
  // A session that finishes its turn is held: nothing in the drawer yet.
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('say All done.');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(chip).toHaveAttribute('aria-label', /^Next delivery \d\d:(00|30), 1 held$/, { timeout: 30_000 });
  await expect(page.getByTestId('attention-deliver')).toBeVisible();
  await app.close();

  // Held items survive a restart.
  ({ app, page } = await launch(data));
  await expect(page.getByTestId('attention-chip')).toHaveAttribute('aria-label', /^Next delivery \d\d:(00|30), 1 held$/);
  if (process.env.ADE_SHOTS) await page.screenshot({ path: join(process.env.ADE_SHOTS, 'attention-windows.png') });

  // Deliver now: the item is in the drawer, new, and nothing is held.
  await page.getByTestId('attention-deliver').click();
  await expect(page.getByTestId('attention-chip')).toHaveAttribute('aria-label', /, 0 held$/);
  await expect(page.getByTestId('attention-deliver')).toHaveCount(0);
  await page.getByRole('button', { name: /^Notifications: 1 new/ }).click();
  const drawer = page.getByRole('complementary', { name: 'Notifications' });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByTestId('attention-drawer-line')).toContainText(/Next delivery \d\d:(00|30), 0 held/);
  await expect(drawer.getByRole('heading', { name: 'Session finished a turn' })).toBeVisible();
  await app.close();
});
