import { expect, test, type Page } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

async function togglePanel(page: Page, title: string) {
  await page.getByRole('button', { name: 'Panels' }).click();
  await page.getByRole('menuitemcheckbox', { name: title, exact: true }).click();
}

const tab = (page: Page, title: string) => page.locator('.dv-tab', { hasText: new RegExp(`^${title}$`) });

test('closed panels can be shown again, and a file opens with the session panel closed', async () => {
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  // Close the middle and the sessions list, then open a file from the inspector.
  await togglePanel(page, 'Session');
  await togglePanel(page, 'Sessions');
  await expect(tab(page, 'Session')).toHaveCount(0);
  await page.getByRole('treeitem', { name: 'README.md' }).click();
  await expect(tab(page, 'Editor')).toBeVisible();
  await expect(page.locator('.monaco-editor').first()).toBeVisible();

  // Close everything: the dock offers the panels back instead of an empty screen.
  for (const title of ['Editor', 'Inspector', 'Terminal']) await togglePanel(page, title);
  await expect(page.getByText('All panels are closed.')).toBeVisible();
  await page.getByRole('button', { name: 'Show inspector' }).click();
  await expect(tab(page, 'Inspector')).toBeVisible();
  await togglePanel(page, 'Sessions');
  await expect(tab(page, 'Sessions')).toBeVisible();

  await page.getByRole('button', { name: 'Panels' }).click();
  await page.getByRole('menuitem', { name: 'Reset layout' }).click();
  for (const title of ['Session', 'Sessions', 'Inspector', 'Terminal'])
    await expect(tab(page, title)).toHaveCount(1);
  await app.close();
});

test('the empty sessions list mirrors the empty inspector', async () => {
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  const list = page.getByTestId('sessions-empty').getByText('No sessions yet');
  const inspector = page.getByText('Its changes, files and branches appear here.');
  const listBody = page.getByText('Start one to give an agent a task in its own worktree.');
  await expect(list).toBeVisible();
  // Compare the body texts' tops: both cards are the same shape, so equal tops mean they are level.
  const [a, b] = await Promise.all([listBody.boundingBox(), inspector.boundingBox()]);
  expect(Math.abs(a!.y - b!.y)).toBeLessThan(2);
  await app.close();
});

async function openRepo(app: Awaited<ReturnType<typeof launch>>['app'], page: Page) {
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, makeRepo());
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
}

async function startSession(page: Page, title: string, reply: string) {
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill(`say ${reply}`);
  await page.getByLabel('Title (optional)').fill(title);
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  await expect(page.getByText('Turn 1 · finished').last()).toBeVisible({ timeout: 30_000 });
}

const card = (page: Page, title: string) => page.getByRole('region', { name: 'Ready for review' }).getByRole('button', { name: new RegExp(title) }).first();
const addPanel = async (page: Page, name: RegExp) => {
  await page.getByRole('button', { name: 'Panels' }).click();
  await page.getByRole('menuitem', { name }).click();
  await expect(page.getByRole('menu')).toBeHidden();
};

test('PL-14: session tabs are independent: the list changes the current one, and both can show one session live', async () => {
  test.setTimeout(180_000);
  const data = userDataDir();
  const first = await launch(data);
  let page = first.page;
  await openRepo(first.app, page);
  for (const name of ['Alpha', 'Beta', 'Gamma']) await startSession(page, `${name} task`, `${name} reply here`);

  // One session panel: as ever, no bar, and the list changes it.
  await expect(page.getByTestId('session-tab-bar')).toHaveCount(0);
  await card(page, 'Beta task').click();
  await expect(tab(page, 'Session · Beta task')).toHaveCount(1);

  // A second one starts on the selected session and is current; choosing Alpha changes it and leaves Beta alone.
  await addPanel(page, /Session panel · keeps its own session/);
  await expect(tab(page, 'Session · Beta task')).toHaveCount(2);
  await card(page, 'Alpha task').click();
  await expect(tab(page, 'Session · Alpha task')).toHaveCount(1);
  await expect(tab(page, 'Session · Beta task')).toHaveCount(1);
  await expect(page.getByText('Alpha reply here').last()).toBeVisible();
  await expect(page.getByText('Beta reply here').last()).toBeVisible();
  await expect(card(page, 'Beta task')).toContainText('In another tab');

  // In narrow tabs the box wraps its words; Send and the fold button sit at its middle.
  for (const row of await page.getByTestId('composer-row').all()) {
    const box = (await row.getByRole('textbox').boundingBox())!;
    expect(box.height).toBeGreaterThan(40);
    for (const button of await row.getByRole('button').all()) {
      const b = (await button.boundingBox())!;
      expect(Math.abs(b.y + b.height / 2 - (box.y + box.height / 2))).toBeLessThanOrEqual(1);
    }
  }

  // Using the first tab selects its session; the list now changes that one.
  const bars = page.getByTestId('session-tab-bar');
  await expect(bars).toHaveCount(2);
  await expect(bars.getByText('Active', { exact: true })).toHaveCount(1);
  // The whole bar is the button, not only its words.
  await bars.getByRole('button', { name: 'Make current' }).click({ position: { x: 4, y: 4 } });
  await expect(card(page, 'Beta task')).toHaveAttribute('aria-current', 'true');
  await card(page, 'Gamma task').click();
  await expect(tab(page, 'Session · Gamma task')).toHaveCount(1);
  await expect(tab(page, 'Session · Alpha task')).toHaveCount(1);
  await expect(tab(page, 'Session · Beta task')).toHaveCount(0);

  // The same session in both: what is sent in one arrives in both, and a draft stays in its own tab.
  await card(page, 'Alpha task').click();
  await expect(tab(page, 'Session · Alpha task')).toHaveCount(2);
  const boxes = page.getByRole('textbox', { name: /^Message / });
  await expect(boxes).toHaveCount(2);
  await boxes.nth(1).fill('only here');
  await expect(boxes.nth(0)).toHaveValue('');
  await boxes.nth(1).fill('');
  await boxes.nth(0).fill('say Both tabs see this');
  await boxes.nth(0).press('Enter');
  // The composer asks first right after a switch (PL-11).
  const confirm = page.getByText('Sending to').first();
  if (await confirm.isVisible().catch(() => false)) await boxes.nth(0).press('Enter');
  await expect(page.getByText('Turn 2 · finished')).toHaveCount(2, { timeout: 30_000 });

  // Different sessions again, then a restart: each tab has its own back.
  await card(page, 'Gamma task').click();
  await expect(tab(page, 'Session · Gamma task')).toHaveCount(1);
  await page.waitForTimeout(500);
  await first.app.close();
  const again = await launch(data);
  page = again.page;
  await expect(tab(page, 'Session · Gamma task')).toHaveCount(1);
  await expect(tab(page, 'Session · Alpha task')).toHaveCount(1);
  await expect(page.locator('[data-testid="session-tab-bar"][data-current="true"]')).toHaveCount(1);
  await expect(card(page, 'Gamma task')).toHaveAttribute('aria-current', 'true');

  // Closing the current tab leaves the other, with its own session, as the only one.
  await tab(page, 'Session · Gamma task').locator('.dv-default-tab-action').click();
  await expect(tab(page, 'Session · Alpha task')).toHaveCount(1);
  await expect(page.getByTestId('session-tab-bar')).toHaveCount(0);
  await expect(card(page, 'Alpha task')).toHaveAttribute('aria-current', 'true');
  await card(page, 'Gamma task').click();
  await expect(tab(page, 'Session · Gamma task')).toHaveCount(1);
  await again.app.close();
});

test('PL-14: a click in a session tab makes it current, and deleting its session empties only that tab', async () => {
  const { app, page } = await launch(userDataDir());
  await openRepo(app, page);
  for (const name of ['Alpha', 'Beta']) await startSession(page, `${name} task`, `${name} reply here`);
  await addPanel(page, /Session panel · keeps its own session/);
  await card(page, 'Alpha task').click();
  await expect(tab(page, 'Session · Alpha task')).toHaveCount(1);

  // Anywhere in the tab will do, not only its button.
  await page.getByText('Beta reply here').last().click();
  await expect(card(page, 'Beta task')).toHaveAttribute('aria-current', 'true');
  await expect(card(page, 'Alpha task')).toContainText('In another tab');

  // Alpha ends and is deleted while Beta's tab is current.
  await page.getByRole('button', { name: /^Close session .*Alpha task/ }).click();
  await page.getByRole('button', { name: /^Confirm closing session .*Alpha task/ }).click();
  await page.getByRole('button', { name: /Done · show 1/ }).click();
  await page.getByRole('button', { name: /^Delete session .*Alpha task/ }).click();
  await expect(page.getByText('No session in this tab')).toBeVisible();
  await expect(card(page, 'Beta task')).toHaveAttribute('aria-current', 'true');
  await expect(tab(page, 'Session · Beta task')).toHaveCount(1);
  await app.close();
});

test('PL-14: Sessions lists are independent: choosing in one changes only it and the current session tab', async () => {
  test.setTimeout(180_000);
  const data = userDataDir();
  const first = await launch(data);
  let page = first.page;
  await openRepo(first.app, page);
  for (const name of ['Alpha', 'Beta', 'Gamma']) await startSession(page, `${name} task`, `${name} reply here`);
  const list = (n: number) => page.getByRole('complementary', { name: 'Sessions' }).nth(n);
  const inList = (n: number, title: string) => list(n).getByRole('region', { name: 'Ready for review' }).getByRole('button', { name: new RegExp(title) }).first();
  const marked = async (n: number, title: string) => {
    await expect(inList(n, title)).toHaveAttribute('aria-current', 'true');
    await expect(list(n).locator('[aria-current="true"]')).toHaveCount(1);
  };
  await expect(page.getByTestId('session-list-bar')).toHaveCount(0);

  // Two session tabs (Gamma, then Alpha) and two lists. The new list is current.
  await addPanel(page, /Session panel · keeps its own session/);
  await inList(0, 'Alpha task').click();
  await addPanel(page, /Sessions panel · keeps its own choice/);
  const bars = page.getByTestId('session-list-bar');
  await expect(bars).toHaveCount(2);
  await expect(bars.nth(1)).toHaveAttribute('data-current', 'true');

  // Choosing in the second list: the first list and the other session tab stay.
  await inList(1, 'Beta task').click();
  await marked(1, 'Beta task');
  await marked(0, 'Alpha task');
  await expect(tab(page, 'Session · Beta task')).toHaveCount(1);
  await expect(tab(page, 'Session · Gamma task')).toHaveCount(1);

  // A click beside the cards of the other list changes nothing.
  await list(0).getByText(/^Ready for review · 3$/i).click();
  await marked(0, 'Alpha task');
  await marked(1, 'Beta task');
  await expect(tab(page, 'Session · Beta task')).toHaveCount(1);

  // Choosing its marked session opens it in the current session tab only.
  await inList(0, 'Alpha task').click();
  await marked(0, 'Alpha task');
  await marked(1, 'Beta task');
  await expect(bars.nth(0)).toHaveAttribute('data-current', 'true');
  await expect(tab(page, 'Session · Alpha task')).toHaveCount(1);
  await expect(tab(page, 'Session · Gamma task')).toHaveCount(1);

  // Using the other session tab moves the current list's mark only.
  await page.getByTestId('session-tab-bar').getByRole('button', { name: 'Make current' }).click();
  await marked(0, 'Gamma task');
  await marked(1, 'Beta task');

  // Choosing the session already shown still makes the list current and marks it there.
  await inList(1, 'Gamma task').click();
  await marked(1, 'Gamma task');
  await marked(0, 'Gamma task');
  await inList(1, 'Beta task').click();
  await marked(0, 'Gamma task');

  // Each list folds and renames on its own.
  await inList(0, 'Alpha task').dblclick();
  await expect(page.getByRole('textbox', { name: 'Session name' })).toHaveCount(1);
  await page.keyboard.press('Escape');
  await marked(0, 'Alpha task');
  await marked(1, 'Beta task');

  // After a restart both lists have their marks back; closing one leaves a plain list.
  await page.waitForTimeout(500);
  await first.app.close();
  const again = await launch(data);
  page = again.page;

  await marked(0, 'Alpha task');
  await marked(1, 'Beta task');
  await page.locator('.dv-tab', { hasText: /^Sessions · 3$/ }).first().locator('.dv-default-tab-action').click();
  await expect(page.getByTestId('session-list-bar')).toHaveCount(0);
  await marked(0, 'Alpha task');
  await again.app.close();
});

test('PL-14: another terminal panel pins to the selected session, and can follow the selection again', async () => {
  const { app, page } = await launch(userDataDir());
  await openRepo(app, page);
  for (const name of ['Alpha', 'Beta']) await startSession(page, `${name} task`, `${name} reply here`);
  await addPanel(page, /Terminal panel · pinned to Beta task/);
  await card(page, 'Alpha task').click();
  await expect(tab(page, 'Terminal · Beta task · pinned')).toBeVisible();
  const bar = page.getByTestId('pinned-bar');
  await expect(bar).toContainText('Pinned to');
  await expect(bar).toContainText('Beta task');
  await page.getByRole('button', { name: 'Panels' }).click();
  await expect(page.getByRole('menuitemcheckbox', { name: 'Terminal', exact: true })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await bar.getByRole('button', { name: 'Follow the selected session' }).click();
  await expect(tab(page, 'Terminal')).toHaveCount(2);
  await expect(bar).toHaveCount(0);
  await app.close();
});
