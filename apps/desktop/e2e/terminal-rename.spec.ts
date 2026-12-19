import { expect, test, type Page } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

/** A plain shell of this OS: Windows PowerShell on Windows, bash on Linux. */
const SHELL = process.platform === 'win32' ? 'Windows PowerShell' : 'bash';
/** The name ADE gives such a terminal: kind and shell id. */
const AUTO = `Plain · ${process.platform === 'win32' ? 'powershell' : 'bash'}`;

/** The Sessions page's terminal strip. */
const strip = (page: Page) => page.locator('section[aria-label="Terminal"]');

test('TM-01: a terminal is renamed from its tab, keeps the name after a restart, and clearing it brings back the automatic name', async () => {
  test.setTimeout(180_000);
  const repo = makeRepo();
  const dir = userDataDir();
  let { app, page } = await launch(dir);
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  await page.keyboard.press('Control+5');
  await page.getByRole('button', { name: 'New terminal' }).first().click();
  await page.getByRole('menuitem', { name: `Plain · ${SHELL}`, exact: true }).click();
  await expect(page.locator('.xterm').last()).toBeVisible();

  // On the Sessions page the tab's name is typed in place after a double-click.
  await page.keyboard.press('Control+1');
  const tab = strip(page).getByRole('button', { name: AUTO, exact: true });
  await expect(tab).toBeVisible();
  await tab.dblclick();
  const field = strip(page).getByRole('textbox', { name: 'Terminal name' });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue(AUTO);
  await expect(field).toHaveAttribute('maxlength', '60');
  await field.fill('  API   server ');
  await field.press('Enter');
  await expect(field).toHaveCount(0);
  await expect(strip(page).getByRole('button', { name: 'API server', exact: true })).toBeVisible();
  await expect(strip(page).getByRole('button', { name: 'Close API server' })).toBeVisible();

  // The tab's visible menu has Rename; Escape leaves the name as it was.
  await strip(page).getByRole('button', { name: 'Actions for API server' }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await expect(field).toBeFocused();
  await field.fill('Something else');
  await field.press('Escape');
  await expect(field).toHaveCount(0);
  await expect(strip(page).getByRole('button', { name: 'API server', exact: true })).toBeVisible();

  // A right-click on the tab opens the same menu.
  await strip(page).getByRole('button', { name: 'API server', exact: true }).click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeVisible();
  await page.keyboard.press('Escape');

  // The Terminals page lists it by its name.
  await page.keyboard.press('Control+5');
  await expect(page.getByRole('complementary', { name: 'Terminals' }).getByText('API server', { exact: true })).toBeVisible();
  if (process.env.ADE_SHOTS) await page.screenshot({ path: `${process.env.ADE_SHOTS}/tm01-terminal-rename.png` });

  // The layout is saved a few seconds after a change; the name comes back with the restored terminal.
  await page.waitForTimeout(4500);
  await app.close();
  ({ app, page } = await launch(dir));
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  await page.keyboard.press('Control+5');
  await page.getByRole('button', { name: 'Restore terminals' }).click();
  const list = page.getByRole('complementary', { name: 'Terminals' });
  await expect(list.getByText('API server', { exact: true })).toBeVisible();
  await page.keyboard.press('Control+1');
  await expect(strip(page).getByRole('button', { name: 'API server', exact: true })).toBeVisible();

  // Emptied, the name goes back to the one ADE gives the terminal.
  await page.keyboard.press('Control+5');
  await page.getByRole('button', { name: 'Rename terminal API server' }).click();
  const header = page.getByRole('textbox', { name: 'Terminal name' });
  await expect(header).toHaveAttribute('placeholder', AUTO);
  await header.fill('');
  await header.press('Enter');
  await expect(list.getByText(AUTO, { exact: true })).toBeVisible();
  await expect(list.getByText('API server', { exact: true })).toHaveCount(0);
  await page.keyboard.press('Control+1');
  await expect(strip(page).getByRole('button', { name: AUTO, exact: true })).toBeVisible();
  await app.close();
});
