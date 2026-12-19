import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('AP-15: a turn finishing in the session on screen makes no notice; one finishing out of sight does', async () => {
  test.setTimeout(180_000);
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  // Muted, notifications go to the drawer, where they can be counted.
  await page.getByRole('button', { name: /^Needs you/ }).click();
  await page.getByRole('dialog', { name: 'Needs you' }).getByRole('button', { name: 'Mute notifications' }).click();
  await page.keyboard.press('Escape');

  const setFocus = (on: boolean) =>
    page.evaluate((v) => {
      Object.defineProperty(document, 'hasFocus', { value: () => v, configurable: true });
      window.dispatchEvent(new Event(v ? 'focus' : 'blur'));
    }, on);
  await setFocus(true);

  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('say first');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  const header = page.getByTestId('session-header');
  await expect(header.getByText('Ready for review', { exact: true })).toBeVisible({ timeout: 60_000 });

  const drawerButton = page.getByRole('button', { name: /^Notifications/ });
  const drawer = page.getByRole('complementary', { name: 'Notifications' });
  // Give a late notice time to arrive, then look: nothing about the turn the user watched finish.
  await page.waitForTimeout(1500);
  await drawerButton.click();
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole('heading', { name: 'Session finished a turn' })).toHaveCount(0);
  await drawer.getByRole('button', { name: 'Close notifications' }).click();

  // The window loses focus while the next turn runs: that one is told.
  await page.getByLabel('Message Fake agent').fill('sleep 1500\nsay second');
  await page.keyboard.press('Enter');
  await setFocus(false);
  await expect(drawer.getByRole('heading', { name: 'Session finished a turn' })).toHaveCount(1, { timeout: 60_000 }).catch(async () => {
    await drawerButton.click();
    await expect(drawer.getByRole('heading', { name: 'Session finished a turn' })).toHaveCount(1, { timeout: 30_000 });
  });
  await app.close();
});
