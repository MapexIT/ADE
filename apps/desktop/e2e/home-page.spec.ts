import { expect, test, type Page } from '@playwright/test';
import { launch, userDataDir } from './helpers.ts';

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
/** The tab that is the home page: it carries the house and says so in its description. */
const homeTab = (page: Page, name: string | RegExp) => nav(page).getByRole('button', { name, ...(typeof name === 'string' ? { exact: true } : {}) }).and(nav(page).locator('[aria-description="Home page"]'));
const settings = (page: Page) => page.getByRole('dialog', { name: 'Settings' });

test('PL-20: a home page, of ADE or your own, opens at start-up and wears a small house', async () => {
  const data = userDataDir();
  let { app, page } = await launch(data);
  await page.getByRole('button', { name: 'Done' }).click();
  // Sessions by default.
  await expect(homeTab(page, 'Sessions')).toHaveAttribute('aria-current', 'page');
  await expect(nav(page).getByTestId('home-mark')).toHaveCount(1);

  // Settings, General: Sentinel as the home page.
  await page.keyboard.press('Control+,');
  const home = settings(page).locator('#settings-general').getByLabel('Home page');
  await expect(home).toHaveValue('sessions');
  await home.selectOption({ label: 'Sentinel' });
  await settings(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(settings(page)).toBeHidden();
  await expect(homeTab(page, /^Sentinel/)).toBeVisible();
  await app.close();

  ({ app, page } = await launch(data));
  await expect(homeTab(page, /^Sentinel/)).toHaveAttribute('aria-current', 'page');
  if (process.env.ADE_SHOTS) await page.screenshot({ path: `${process.env.ADE_SHOTS}/home-page.png` });

  // A page of your own, made the home page from its menu.
  await nav(page).getByRole('button', { name: 'New page', exact: true }).click();
  await page.getByRole('dialog').getByLabel('Name').fill('Morning');
  await page.getByRole('dialog').getByRole('button', { name: 'Create page' }).click();
  await nav(page).getByRole('button', { name: 'Your pages', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Make this page the home page' }).click();
  await expect(homeTab(page, 'Morning, your page')).toBeVisible();
  await page.keyboard.press('Control+1');
  await app.close();

  ({ app, page } = await launch(data));
  await expect(homeTab(page, 'Morning, your page')).toHaveAttribute('aria-current', 'page');
  // Deleted, the home page is Sessions again.
  await nav(page).getByRole('button', { name: 'Your pages', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Delete this page…' }).click();
  await page.getByRole('button', { name: 'Delete page' }).click();
  await expect(homeTab(page, 'Sessions')).toBeVisible();
  await app.close();
});
