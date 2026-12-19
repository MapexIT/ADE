import { dirname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { removeTemp } from '../test/cleanup.ts';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

async function startSession(page: Page, title: string) {
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('say done');
  await page.getByLabel('Title (optional)').fill(title);
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  await expect(page.getByText('Turn 1 · finished')).toBeVisible({ timeout: 30_000 });
}

test('PL-11: sessions have distinct marks and names, and a quick switch asks before sending', async () => {
  const data = userDataDir();
  const repo = makeRepo();
  const { app, page } = await launch(data);
  try {
    await page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(app, repo);
    await page.keyboard.press('Control+o');
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
    await page.keyboard.press('Control+1');

    // Two sessions with the same title and a third: the names are made distinct.
    await startSession(page, 'Fix login');
    await startSession(page, 'Fix login');
    await startSession(page, 'Write docs');

    const list = page.getByRole('complementary', { name: 'Sessions' });
    const labels = list.locator('[data-session-label]');
    await expect(labels).toHaveCount(3);
    await expect(list.getByText('Fix login', { exact: true })).toBeVisible();
    await expect(list.getByText('Fix login (2)', { exact: true })).toBeVisible();
    await expect(list.getByText('Write docs', { exact: true })).toBeVisible();

    // Three different marks in the list.
    const marks = await list.locator('[data-testid="session-mark"] svg').evaluateAll((els) => els.map((e) => e.getAttribute('data-mark')));
    expect(marks).toHaveLength(3);
    expect(new Set(marks).size).toBe(3);

    // Header and composer show the same mark and name as the selected card.
    const header = page.getByTestId('session-header-name');
    await expect(header).toHaveText(/Write docs/);
    const headerMark = await header.locator('svg[data-mark]').first().getAttribute('data-mark');
    const target = page.getByTestId('composer-target');
    await expect(target).toContainText('Write docs');
    await expect(target).toContainText('Fake agent');
    expect(await target.locator('svg[data-mark]').first().getAttribute('data-mark')).toBe(headerMark);
    await expect(page.getByRole('textbox', { name: /Message Fake agent in Write docs/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send to Write docs' })).toBeVisible();
    await expect(page).toHaveTitle('Write docs · ADE');

    // A quick switch, then Enter: "Sending to" appears instead of sending.
    await list.getByText('Fix login (2)', { exact: true }).click();
    await expect(header).toHaveText(/Fix login \(2\)/);
    const box = page.getByRole('textbox', { name: /Message Fake agent in Fix login \(2\)/ });
    await box.fill('say after switch');
    await box.press('Enter');
    const confirm = page.getByTestId('send-confirm');
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText('Sending to');
    await expect(confirm).toContainText('Fix login (2)');
    // Escape cancels and keeps the draft.
    await box.press('Escape');
    await expect(confirm).toHaveCount(0);
    await expect(box).toHaveValue('say after switch');
    // Enter, then one more Enter, sends.
    await box.press('Enter');
    await expect(confirm).toBeVisible();
    await box.press('Enter');
    await expect(confirm).toHaveCount(0);
    await expect(box).toHaveValue('');
    await expect(page.getByText('Turn 2 · finished')).toBeVisible({ timeout: 30_000 });

    // Rename from the header: the new name shows in the list, header and composer.
    await page.getByRole('button', { name: 'Rename', exact: true }).click();
    const field = page.getByRole('textbox', { name: 'Session name' });
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('Fix login');
    await field.fill('Login retry');
    await field.press('Enter');
    await expect(field).toHaveCount(0);
    await expect(header).toHaveText(/Login retry/);

    // The panel's tab follows.
    await expect(page.getByText('Session · Login retry', { exact: true })).toBeVisible();

    // Change mark has its own popover.
    await page.getByRole('button', { name: 'Change mark', exact: true }).click();
    const popover = page.getByRole('dialog', { name: 'Change mark' });
    await popover.getByRole('radio', { name: /^Star/ }).click();
    await popover.getByRole('button', { name: 'Save' }).click();
    await expect(header).toHaveText(/Login retry/);
    await expect(list.getByText('Login retry', { exact: true })).toBeVisible();
    await expect(target).toContainText('Login retry');
    expect(await header.locator('svg[data-mark]').first().getAttribute('data-mark')).toMatch(/^star\//);

    // From the card: the pencil; Escape keeps the name, a click elsewhere saves it.
    await list.getByRole('button', { name: 'Rename session Write docs' }).click();
    await field.fill('Not this');
    await field.press('Escape');
    await expect(field).toHaveCount(0);
    await expect(list.getByText('Write docs', { exact: true })).toBeVisible();
    await list.getByRole('button', { name: 'Rename session Write docs' }).click();
    await field.fill('Guide for new people');
    await header.click();
    await expect(list.getByText('Guide for new people', { exact: true })).toBeVisible();

    // F2 on the card; emptied, it goes back to the title it started with.
    await list.locator('li', { hasText: 'Guide for new people' }).locator('button').first().press('F2');
    await expect(field).toHaveValue('Guide for new people');
    await field.fill('');
    await field.press('Enter');
    await expect(list.getByText('Write docs', { exact: true })).toBeVisible();

    // From the Session menu and the command palette, which hand the focus back as they close: the field keeps it.
    await page.getByRole('button', { name: 'Session menu' }).click();
    await page.getByRole('menuitem', { name: /^Rename/ }).click();
    await expect(field).toBeFocused();
    await page.waitForTimeout(600);
    await expect(field).toBeFocused();
    await field.press('Escape');
    await page.keyboard.press('Control+k');
    await page.getByPlaceholder('Type a command').fill('Rename session');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(600);
    await expect(field).toBeFocused();
    await field.press('Escape');

    // `/rename` with the name in the message box: nothing is sent to the agent.
    await page.getByRole('textbox', { name: /Message Fake agent in Login retry/ }).fill('/rename Login again');
    await page.getByRole('textbox', { name: /Message Fake agent in Login retry/ }).press('Enter');
    await expect(header).toHaveText(/Login again/);
    await expect(page.getByText('/rename Login again')).toHaveCount(0);

    // Search finds it by its new name.
    await list.getByRole('button', { name: 'Search sessions' }).click();
    await page.getByRole('textbox', { name: 'Search sessions' }).fill('login again');
    await expect(page.getByRole('dialog').getByRole('button', { name: /Login again/ })).toBeVisible();
  } finally {
    await app.close();
    removeTemp(dirname(repo));
    removeTemp(data);
  }
});
