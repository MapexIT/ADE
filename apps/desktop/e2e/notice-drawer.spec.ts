import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('AP-15: muted, a notification slides the drawer in, stays readable, is kept and can be deleted; Needs you asks for attention', async () => {
  const repo = makeRepo();
  const data = userDataDir();
  let { app, page } = await launch(data);
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  // Unmuted, the desktop shows notifications: no drawer and no button for it.
  await expect(page.getByRole('button', { name: /^Notifications/ })).toHaveCount(0);
  await page.getByRole('button', { name: /^Needs you/ }).click();
  await page.getByRole('dialog', { name: 'Needs you' }).getByRole('button', { name: 'Mute notifications' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Needs you' })).toBeHidden();
  await expect(page.getByRole('button', { name: /^Notifications/ })).toBeVisible();

  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('form Which one? | A | B');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();

  // The drawer slides in with the notification, marked new.
  const drawer = page.getByRole('complementary', { name: 'Notifications' });
  await expect(drawer).toBeVisible({ timeout: 30_000 });
  const card = drawer.getByRole('article').first();
  await expect(card).toContainText('New');
  const title = (await card.getByRole('heading').textContent()) ?? '';
  expect(title.length).toBeGreaterThan(0);
  // Needs you has a new item: it asks for attention, and says so in words.
  const needsYou = page.getByRole('button', { name: /^Needs you: 1, 1 new/ });
  await expect(needsYou).toHaveAttribute('data-unseen', '1');

  if (process.env.ADE_SHOTS) await page.screenshot({ path: join(process.env.ADE_SHOTS, 'notice-drawer.png') });
  // It stays while the pointer is in it, well past a toast's time.
  await drawer.hover();
  await page.waitForTimeout(5000);
  await expect(drawer).toBeVisible();
  await drawer.getByRole('button', { name: 'Close notifications' }).click();
  await expect(drawer).toBeHidden();

  // Opening Needs you marks its items seen; the attention stops.
  await needsYou.click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: /^Needs you: 1, notifications muted$/ })).toBeVisible();
  await app.close();

  // Kept across a restart, and deleted one by one.
  ({ app, page } = await launch(data));
  await page.getByRole('button', { name: /^Notifications/ }).click();
  const again = page.getByRole('complementary', { name: 'Notifications' });
  await expect(again.getByRole('heading', { name: title })).toBeVisible();
  const before = await again.getByRole('article').count();
  await again.getByRole('button', { name: `Delete notification: ${title}` }).first().click();
  await expect(again.getByRole('article')).toHaveCount(before - 1);
  await app.close();
});
