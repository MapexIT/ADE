import { expect, test } from '@playwright/test';
import { launch, makeRepo, openPage, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('PL-17, WA-20: every page has a moving background, a working session its own light, and one switch stops them all', async () => {
  const dir = userDataDir();
  let { app, page } = await launch(dir);
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, makeRepo());
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  const ambient = page.getByTestId('page-ambient');
  await expect(ambient).toHaveAttribute('data-moving', 'true');
  // Something is drawn, and a moment later something else.
  const picture = () => ambient.evaluate((c) => (c as HTMLCanvasElement).toDataURL());
  const first = await picture();
  await expect.poll(picture).not.toBe(first);

  // An agent at work adds its own light; it goes when the turn ends. The page stays usable under both.
  const light = page.getByTestId('working-light');
  await expect(light).toHaveCount(0);
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('sleep 4000\nsay done');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(light).toHaveAttribute('data-moving', 'true');
  await expect(ambient).toBeVisible();
  if (process.env.ADE_SHOTS) {
    await page.waitForTimeout(900);
    await page.screenshot({ path: `${process.env.ADE_SHOTS}/working.png` });
  }
  await expect(page.getByRole('main', { name: 'Session' }).getByText('Turn 1 · finished')).toBeVisible({ timeout: 20_000 });
  await expect(light).toHaveCount(0);

  await openPage(page, 'Git');
  await expect(ambient).toHaveAttribute('data-moving', 'true');
  await expect(page.getByTestId('graph-lights')).toHaveAttribute('data-moving', 'true');

  // Off: at once, everywhere, and after a restart.
  await page.keyboard.press('Control+,');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  const toggle = settings.getByRole('switch', { name: 'Moving backgrounds' });
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  if (process.env.ADE_SHOTS) await page.screenshot({ path: `${process.env.ADE_SHOTS}/setting.png` });
  await toggle.click();
  await expect(ambient).toHaveCount(0);
  await expect(page.getByTestId('graph-lights')).toHaveAttribute('data-moving', 'false');
  await settings.getByRole('button', { name: 'Close', exact: true }).last().click();
  await app.close();
  ({ app, page } = await launch(dir));
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  await expect(page.getByRole('main', { name: 'Session' })).toBeVisible();
  await expect(page.getByTestId('page-ambient')).toHaveCount(0);

  // And on again.
  await page.keyboard.press('Control+,');
  await page.getByRole('switch', { name: 'Moving backgrounds' }).click();
  await expect(page.getByTestId('page-ambient')).toHaveAttribute('data-moving', 'true');
  await app.close();
});
