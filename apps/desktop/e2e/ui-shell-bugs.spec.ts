import { expect, test, type Page } from '@playwright/test';
import { launch, makeRepo, openPage, stubDirectoryPicker, userDataDir } from './helpers.ts';

async function startSession(page: Page, title: string, prompt: string) {
  await page.keyboard.press('Control+n');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByLabel('What should the agent do?').fill(prompt);
  await page.getByLabel('Title (optional)').fill(title);
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
}

const openTip = (page: Page) => page.locator('.ade-tip[data-state$="open"]');

test('empty states offer Open a repository, and an empty Needs you has no bare listbox', async () => {
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();

  // UI-R7: every "no repository open" state offers Open a repository, the session pane included.
  await expect(page.getByRole('heading', { name: 'Open a repository to begin' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open a repository' })).toBeVisible();
  for (const name of ['Observe', 'Workflows']) {
    await openPage(page, name);
    await expect(page.getByRole('button', { name: 'Open a repository' })).toBeVisible();
  }
  await stubDirectoryPicker(app, repo);
  await page.getByRole('button', { name: 'Open a repository' }).click();
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  // UI-R6: the empty inbox shows its empty state, without an empty listbox drawn as a bare focus ring above it.
  await page.keyboard.press('Control+i');
  const inbox = page.getByRole('dialog', { name: 'Needs you' });
  await expect(inbox.getByText('Nothing is waiting on you')).toBeVisible();
  await expect(inbox.getByRole('listbox')).toHaveCount(0);
  await app.close();
});

test('focus returns to the control that opened a dialog, and a disabled control still shows its tooltip', async () => {
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  // Keyboard: Enter on Settings, Escape closes it, focus is back on Settings (not on the page body).
  const bar = page.getByRole('banner');
  for (const name of ['Settings', 'Help centre']) {
    await bar.getByRole('button', { name }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(async () => {
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toBeHidden({ timeout: 500 });
    }).toPass();
    await expect(bar.getByRole('button', { name })).toBeFocused();
  }
  // Mouse: focus comes back too, but its tooltip stays shut, so it never covers the page after a click.
  await page.mouse.move(600, 600);
  await bar.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(bar.getByRole('button', { name: 'Settings' })).toBeFocused();
  await page.mouse.move(600, 600);
  await page.waitForTimeout(600);
  await expect(openTip(page)).toHaveCount(0);

  // Hand off is disabled while the turn runs, and the session menu says why.
  await startSession(page, 'Busy', 'sleep 60000\nsay done');
  await page.getByRole('button', { name: 'Session menu' }).click();
  const item = page.getByRole('menuitem', { name: /^Hand off/ });
  await expect(item).toHaveAttribute('aria-disabled', 'true');
  await expect(item).toContainText('Wait for the turn to finish');
  await page.keyboard.press('Escape');

  // A disabled button whose tooltip alone says why: hover and keyboard both show it.
  await bar.getByRole('button', { name: 'Settings' }).click();
  const why = 'Save the bot token and a password first';
  const telegram = page.getByRole('switch', { name: 'Telegram notifications' });
  await telegram.scrollIntoViewIfNeeded();
  await expect(telegram).toBeDisabled();
  await telegram.hover({ force: true });
  await expect(openTip(page)).toContainText(why);
  // Radix keeps a tooltip open while the pointer heads for it, so leave in steps, as a hand would.
  await page.mouse.move(5, 700, { steps: 10 });
  await page.mouse.move(10, 710, { steps: 2 });
  await expect(openTip(page).filter({ hasText: why })).toHaveCount(0);
  const wrapper = page.locator('[data-disabled-trigger]').filter({ has: telegram });
  await wrapper.focus();
  await page.keyboard.press('Shift+Tab');
  // The dialog scrolls to the field above; a tooltip that opens during a scroll closes again.
  await page.waitForTimeout(500);
  await page.keyboard.press('Tab');
  await expect(wrapper).toBeFocused();
  await expect(openTip(page)).toContainText(why);
  await app.close();
});

test('the Needs you selection stays on its item when a blocking request arrives above it', async () => {
  test.setTimeout(150_000);
  const repo = makeRepo();
  const data = userDataDir();
  let { app, page } = await launch(data);
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  // ADE closes while a session runs: after the restart it waits in "For later" as interrupted.
  await startSession(page, 'Cut short', 'sleep 60000\nsay done');
  await page.waitForTimeout(1000);
  await app.close();
  ({ app, page } = await launch(data));

  await page.getByRole('button', { name: /^Needs you/ }).click();
  const inbox = page.getByRole('dialog', { name: 'Needs you' });
  const selected = inbox.getByRole('option', { selected: true });
  await expect(selected).toHaveAttribute('data-kind', 'interrupted');
  await expect(async () => {
    await page.keyboard.press('Escape');
    await expect(inbox).toBeHidden({ timeout: 500 });
  }).toPass();

  // An approval arrives; blocking items come first, so it now sits above the selected item.
  await startSession(page, 'Asks', 'ask npm test\nhang');
  await page.getByRole('button', { name: /^Needs you/ }).click();
  await expect(inbox.locator('[role="option"][data-kind="permission"]')).toHaveCount(1);
  await expect(selected).toHaveAttribute('data-kind', 'interrupted');
  // A answers approvals only, so with the selection where the user left it, nothing is allowed unseen.
  await inbox.getByRole('listbox', { name: 'Needs you' }).focus();
  await page.keyboard.press('a');
  await page.waitForTimeout(500);
  await expect(inbox.locator('[role="option"][data-kind="permission"]')).toHaveCount(1);
  await app.close();
});

test('the palette reaches each of two commands with the same text', async () => {
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  // Three repositories with the same folder name: two of them are "Switch to demo-repo" in the palette.
  const repos = [makeRepo(), makeRepo(), makeRepo()];
  for (const repo of repos) {
    await stubDirectoryPicker(app, repo);
    await page.keyboard.press('Control+o');
    await page.waitForTimeout(800);
  }
  await page.getByRole('button', { name: 'Switch workspace' }).click();
  // HI-19: the menu also has "Remove demo-repo from the list…" for the current one.
  await expect(page.getByRole('menuitem', { name: /demo-repo/ }).filter({ hasNotText: 'from the list' })).toHaveCount(3);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: 'Search and commands' });
  await palette.getByPlaceholder('Type a command').fill('Switch to demo-repo');
  const items = palette.locator('[cmdk-item]');
  await expect(items).toHaveCount(2);
  await expect(palette.locator('[cmdk-item][aria-selected="true"]')).toHaveCount(1);
  await page.keyboard.press('ArrowDown');
  await expect(items.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(items.nth(0)).toHaveAttribute('aria-selected', 'false');
  await app.close();
});
