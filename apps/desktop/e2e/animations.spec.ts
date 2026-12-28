import { expect, test } from '@playwright/test';
import { PAGES } from '../src/renderer/src/lib/pages.ts';
import { launch, makeRepo, openPage, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('PL-17, WA-20: every page has a small animation of its own, a working session its own light, and one switch stops them all', async () => {
  const dir = userDataDir();
  let { app, page } = await launch(dir);
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, makeRepo());
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  const emblem = page.getByTestId('page-emblem').filter({ visible: true });
  await expect(emblem).toHaveAttribute('data-moving', 'true');
  // Something is drawn, and a moment later something else.
  const picture = () => emblem.evaluate((c) => (c as HTMLCanvasElement).toDataURL());
  const minds = page.getByTestId('session-minds');
  await expect(minds).toHaveAttribute('data-minds', '0');
  await expect(minds).toContainText('At rest');
  const first = await picture();
  await expect.poll(picture).not.toBe(first);

  // An agent at work adds its own light; it goes when the turn ends. The page keeps its own.
  const light = page.getByTestId('working-light');
  await expect(light).toHaveCount(0);
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('sleep 12000\nsay done');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(light).toHaveAttribute('data-moving', 'true');
  await expect(minds).toContainText('At work: 1');
  // A second agent at work gets a mind of its own.
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('sleep 4000\nsay done');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(minds).toContainText('At work: 2');
  await expect(emblem).toBeVisible();
  if (process.env.ADE_SHOTS) {
    await page.waitForTimeout(900);
    await page.screenshot({ path: `${process.env.ADE_SHOTS}/working.png` });
  }
  await expect(page.getByRole('main', { name: 'Session' }).getByText('Turn 1 · finished')).toBeVisible({ timeout: 20_000 });
  await expect(light).toHaveCount(0);
  await expect(minds).toContainText('At rest', { timeout: 20_000 });

  const places = new Set<string>();
  for (const { title } of PAGES.filter((p) => p.tab !== 'git')) {
    await openPage(page, title);
    await expect(emblem, title).toHaveCount(1);
    await expect(emblem, title).toHaveAttribute('data-moving', 'true');
    const box = (await emblem.boundingBox())!;
    expect(box.width * box.height, `${title} stays small`).toBeLessThan(title === 'Loops' ? 770_000 : title === 'Sessions' ? 40_000 : 8000);
    places.add(`${Math.round(box.x / 40)},${Math.round(box.y / 40)}`);
  }
  // Loops is the exception in size: its ring is the loop itself and grows with the window, to 1.9 times (PL-22). No two pages have it in the same place.
  expect(places.size).toBe(PAGES.length - 1);
  await openPage(page, 'Git');
  await expect(emblem).toHaveAttribute('data-moving', 'true');
  await expect(page.getByTestId('graph-lights')).toHaveAttribute('data-moving', 'true');

  // Off: at once, everywhere, and after a restart.
  await page.keyboard.press('Control+,');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  const toggle = settings.getByRole('switch', { name: 'Page animations' });
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  if (process.env.ADE_SHOTS) await page.screenshot({ path: `${process.env.ADE_SHOTS}/setting.png` });
  await toggle.click();
  await expect(emblem).toHaveCount(0);
  await expect(page.getByTestId('graph-lights')).toHaveAttribute('data-moving', 'false');
  await settings.getByRole('button', { name: 'Close', exact: true }).last().click();
  await app.close();
  ({ app, page } = await launch(dir));
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  await expect(page.getByRole('main', { name: 'Session' })).toBeVisible();
  await expect(page.getByTestId('page-emblem')).toHaveCount(0);

  // And on again.
  await page.keyboard.press('Control+,');
  await page.getByRole('switch', { name: 'Page animations' }).click();
  await expect(page.getByTestId('page-emblem')).toHaveAttribute('data-moving', 'true');
  await app.close();
});
