import { expect, test, type Page } from '@playwright/test';
import { launch, makeRepo, openPage, stubDirectoryPicker, userDataDir } from './helpers.ts';

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const own = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const tab = (page: Page, name: string, title: string) => own(page, name).locator('.dv-tab', { hasText: title });
const shot = (page: Page, name: string) => (process.env.ADE_SHOTS ? page.screenshot({ path: `${process.env.ADE_SHOTS}/own-${name}.png` }) : undefined);

async function startSession(page: Page, title: string, reply: string) {
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill(`say ${reply}`);
  await page.getByLabel('Title (optional)').fill(title);
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  await expect(page.getByText('Turn 1 · finished').last()).toBeVisible({ timeout: 30_000 });
}

async function newPage(page: Page, name: string) {
  const first = nav(page).getByRole('button', { name: 'New page', exact: true });
  if (await first.count()) await first.click();
  else {
    await nav(page).getByRole('button', { name: 'Your pages', exact: true }).click();
    await page.getByRole('menuitem', { name: 'New page…' }).click();
  }
  await page.getByRole('dialog').getByLabel('Name').fill(name);
}
const create = (page: Page) => page.getByRole('dialog').getByRole('button', { name: 'Create page' });

test('PL-19: pages of your own start empty, take panels, keep their own sessions and survive a restart', async () => {
  test.setTimeout(180_000);
  const data = userDataDir();
  const first = await launch(data);
  let page = first.page;
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(first.app, makeRepo());
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  for (const name of ['Alpha', 'Beta']) await startSession(page, `${name} task`, `${name} reply here`);

  // A name of ADE's own is refused; a free one gives an empty page.
  await newPage(page, 'sessions');
  await expect(page.getByRole('alert').filter({ hasText: "one of ADE's own pages" })).toBeVisible();
  await expect(create(page)).toBeDisabled();
  await page.getByRole('dialog').getByLabel('Name').fill('Research');
  await create(page).click();
  await expect(own(page, 'Research').getByText('This page is empty')).toBeVisible();
  await expect(own(page, 'Research').locator('.dv-tab')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Ready for review' })).toBeHidden();
  await shot(page, 'empty');

  // It is after ADE's pages, behind the divider, and is the open one.
  const mine = nav(page).getByRole('button', { name: 'Research, your page' });
  await expect(mine).toHaveAttribute('aria-current', 'page');
  await expect(nav(page).locator('[aria-current="page"]')).toHaveCount(1);
  const [more, divider, its] = await Promise.all([nav(page).getByRole('button', { name: /^More pages/ }).boundingBox(), page.getByTestId('own-pages-divider').boundingBox(), mine.boundingBox()]);
  expect(more!.x).toBeLessThan(divider!.x);
  expect(divider!.x).toBeLessThan(its!.x);

  // Panels: from the empty page, and from the Panels menu.
  await own(page, 'Research').getByRole('button', { name: 'Add sessions list' }).click();
  await page.getByRole('button', { name: 'Panels', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Session', exact: true }).click();
  await expect(own(page, 'Research').locator('.dv-tab')).toHaveCount(2);

  // It shows Alpha, while Sessions keeps Beta.
  await own(page, 'Research').getByRole('button', { name: /Alpha task/ }).first().click();
  await expect(tab(page, 'Research', 'Session · Alpha task')).toBeVisible();
  await expect(own(page, 'Research').getByText('Alpha reply here').last()).toBeVisible();
  await expect(own(page, 'Research').locator('[aria-current="true"]', { hasText: 'Alpha task' })).toBeVisible();
  await page.waitForTimeout(300);
  await shot(page, 'panels');
  await openPage(page, 'Git');
  await openPage(page, 'Sessions');
  await expect(page.getByRole('heading', { name: 'Beta task' })).toBeVisible();
  await expect(page.locator('.dv-tab:visible', { hasText: 'Session · Beta task' })).toHaveCount(1);
  await mine.click();
  await expect(tab(page, 'Research', 'Session · Alpha task')).toBeVisible();

  // A second page cannot take the first one's name.
  await newPage(page, ' research ');
  await expect(page.getByText('You already have a page called Research.')).toBeVisible();
  await page.getByRole('dialog').getByLabel('Name').fill('Scratch');
  await create(page).click();
  await expect(own(page, 'Scratch').getByText('This page is empty')).toBeVisible();

  // Renamed, then everything comes back after a restart.
  await own(page, 'Scratch').getByRole('button', { name: 'Rename' }).click();
  await page.getByRole('dialog').getByLabel('Name').fill('Night shift');
  await page.getByRole('dialog').getByRole('button', { name: 'Rename' }).click();
  await expect(own(page, 'Night shift')).toBeVisible();
  await page.waitForTimeout(500); // The layout is saved a moment after a change.
  await first.app.close();

  const second = await launch(data);
  page = second.page;
  await nav(page).getByRole('button', { name: 'Research, your page' }).click();
  await expect(tab(page, 'Research', 'Session · Alpha task')).toBeVisible({ timeout: 20_000 });
  await expect(own(page, 'Research').locator('.dv-tab')).toHaveCount(2);
  await openPage(page, 'Sessions');
  await expect(page.locator('.dv-tab:visible', { hasText: 'Session · Beta task' })).toHaveCount(1);

  // Deleted: it asks, goes, and the sessions stay.
  await nav(page).getByRole('button', { name: 'Research, your page' }).click();
  await own(page, 'Research').getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('button', { name: 'Delete page' }).click();
  await expect(nav(page).getByRole('button', { name: 'Research, your page' })).toHaveCount(0);
  await expect(nav(page).getByRole('button', { name: 'Night shift, your page' })).toBeVisible();
  await expect(page.locator('.dv-tab:visible', { hasText: 'Session · Beta task' })).toHaveCount(1);
  await second.app.close();
});

test('PL-19: a file opened on a page of your own opens there, and unsaved text goes along', async () => {
  test.setTimeout(120_000);
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, makeRepo());
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  await page.getByRole('treeitem', { name: 'README.md' }).click();
  const editor = page.locator('.monaco-editor:visible').first();
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.type('typed before ');
  await newPage(page, 'Files');
  await create(page).click();
  await expect(own(page, 'Files').getByText('This page is empty')).toBeVisible();
  await own(page, 'Files').getByRole('button', { name: 'Add editor' }).click();
  await expect(own(page, 'Files').locator('.monaco-editor').first()).toContainText('typed before', { timeout: 20_000 });
  await openPage(page, 'Sessions');
  await expect(page.locator('.monaco-editor:visible').first()).toContainText('typed before');

  // Narrow: every tab still fits, the page's own included.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(980, 700));
  await nav(page).getByRole('button', { name: 'Your pages', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Files' }).click();
  await expect(nav(page).getByRole('button', { name: 'Files, your page' })).toBeVisible();
  expect(await nav(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await shot(page, 'narrow');
  // Ends without the question about unsaved text.
  await app.evaluate(({ app: a }) => a.exit(0));
});

test('PL-24: a page of your own scrolls when its panels do not fit, and Sessions never does', async () => {
  test.setTimeout(120_000);
  const data = userDataDir();
  const first = await launch(data);
  let page = first.page;
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(first.app, makeRepo());
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  await newPage(page, 'Wall');
  await create(page).click();
  const wall = own(page, 'Wall');
  const sheet = wall.getByTestId('page-sheet');
  const over = () => sheet.evaluate((el) => ({ x: el.scrollWidth - el.clientWidth, y: el.scrollHeight - el.clientHeight, left: el.scrollLeft, top: el.scrollTop }));
  await wall.getByRole('button', { name: 'Add session', exact: true }).click();
  const menu = async (name: string) => {
    await page.getByRole('button', { name: 'Panels', exact: true }).click();
    await page.getByRole('menuitem', { name }).click();
  };
  await page.waitForTimeout(600);
  for (let i = 0; i < 3; i++) await menu('Session panel');
  await page.getByRole('button', { name: 'Panels', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Terminal', exact: true }).click();

  // Fitting, the panels are squeezed, and the page offers the way out.
  expect(await over()).toMatchObject({ x: 0, y: 0 });
  await expect(wall.getByText('The panels are tight.')).toBeVisible();
  await shot(page, 'tight');
  await wall.getByRole('button', { name: 'Let it scroll' }).click();
  await expect.poll(async () => (await over()).x).toBeGreaterThan(200);
  await expect(wall.getByTestId('page-map')).toBeVisible();
  await expect(wall.getByRole('button', { name: 'Let it scroll' })).toHaveCount(0);
  for (const g of await wall.locator('.dv-groupview').all()) expect((await g.boundingBox())!.width).toBeGreaterThanOrEqual(339);

  // Go to brings a panel into view; so does adding one.
  await wall.getByRole('button', { name: /^Page size/ }).click();
  await shot(page, 'size');
  await page.getByRole('menuitemradio', { name: 'Height: 2 windows' }).click();
  await expect.poll(async () => (await over()).y).toBeGreaterThan(300);
  await page.getByRole('menuitem').first().click();
  await expect.poll(async () => (await over()).left).toBe(0);
  await page.waitForTimeout(700);
  await menu('Session panel');
  await expect.poll(async () => (await over()).left).toBeGreaterThan(300);
  await page.waitForTimeout(500);
  await shot(page, 'scrolls');

  // The map moves the page, and the wheel does over the tabs of a panel.
  const map = (await wall.getByTestId('page-map').boundingBox())!;
  await page.mouse.click(map.x + 2, map.y + 2);
  await expect.poll(async () => (await over()).left).toBe(0);
  const strip = (await wall.locator('.dv-tabs-and-actions-container').first().boundingBox())!;
  await page.mouse.move(strip.x + 60, strip.y + 15);
  await page.mouse.wheel(0, 200);
  await expect.poll(async () => (await over()).top).toBeGreaterThan(100);

  // Another page and back: it is where it was. Sessions has none of this.
  const at = await over();
  await openPage(page, 'Sessions');
  await expect(page.getByRole('button', { name: /^Page size/ })).toHaveCount(0);
  await nav(page).getByRole('button', { name: 'Wall, your page' }).click();
  await expect.poll(over).toEqual(at);

  const widths = () => own(page, 'Wall').locator('.dv-groupview').evaluateAll((all) => all.map((g) => Math.round(g.getBoundingClientRect().width)));
  // A size the user gave a panel comes back after a restart.
  const sash = own(page, 'Wall').locator('.dv-sash.dv-enabled, .dv-sash:not(.dv-disabled)').first();
  const s = (await sash.boundingBox())!;
  await page.mouse.move(s.x + s.width / 2, s.y + 100);
  await page.mouse.down();
  await page.mouse.move(s.x + 90, s.y + 100, { steps: 6 });
  await page.mouse.up();
  const kept = await widths();
  await page.waitForTimeout(500);
  expect(errors).toEqual([]);
  await first.app.close();
  const second = await launch(data);
  page = second.page;
  await nav(page).getByRole('button', { name: 'Wall, your page' }).click();
  await expect(own(page, 'Wall').locator('.dv-groupview')).toHaveCount(kept.length, { timeout: 20_000 });
  await expect.poll(async () => Math.max(...(await widths()).map((w, i) => Math.abs(w - kept[i]!)))).toBeLessThanOrEqual(2);

  // Back to fitting.
  await own(page, 'Wall').getByRole('button', { name: /^Page size/ }).click();
  await page.getByRole('menuitemradio', { name: /^Fit the window/ }).click();
  await page.keyboard.press('Escape');
  await expect.poll(() => own(page, 'Wall').getByTestId('page-sheet').evaluate((el) => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight])).toEqual([0, 0]);
  await second.app.close();
});
