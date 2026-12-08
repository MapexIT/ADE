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
  const inspector = page.getByText('Details for the selected session appear here.');
  const listBody = page.getByText('Start one to give an agent a task in its own worktree.');
  await expect(list).toBeVisible();
  // Compare the body texts' tops: both cards are the same shape, so equal tops mean they are level.
  const [a, b] = await Promise.all([listBody.boundingBox(), inspector.boundingBox()]);
  expect(Math.abs(a!.y - b!.y)).toBeLessThan(2);
  await app.close();
});

test('PL-14: another session panel pins to the selected session; two sessions show side by side', async () => {
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  for (const [title, reply] of [['Alpha task', 'Alpha reply here'], ['Beta task', 'Beta reply here']] as const) {
    await page.keyboard.press('Control+n');
    await page.getByLabel('What should the agent do?').fill(`say ${reply}`);
    await page.getByLabel('Title (optional)').fill(title);
    await page.getByRole('radio', { name: /Fake agent/ }).check();
    await page.getByRole('button', { name: 'Start session' }).click();
    await expect(page.getByRole('heading', { name: title })).toBeVisible();
    await expect(page.getByText('Turn 1 · finished')).toBeVisible({ timeout: 30_000 });
  }
  // Beta is selected; pin a second session panel to it, then select Alpha in the list.
  await page.getByRole('button', { name: 'Panels' }).click();
  await page.getByRole('menuitem', { name: /Session panel · pinned to Beta task/ }).click();
  await expect(tab(page, 'Session · Beta task · pinned')).toBeVisible();
  await page.getByRole('region', { name: 'Ready for review' }).getByRole('button', { name: /Alpha task/ }).first().click();
  await expect(tab(page, 'Session · Alpha task')).toBeVisible();
  await expect(tab(page, 'Session · Beta task · pinned')).toBeVisible();
  // Both timelines are on screen at once.
  await expect(page.getByText('Alpha reply here').first()).toBeVisible();
  await expect(page.getByText('Beta reply here').first()).toBeVisible();
  const bar = page.getByTestId('pinned-bar');
  await expect(bar).toContainText('Pinned to');
  await expect(bar).toContainText('Beta task');

  // The checkbox stays ticked while any session panel is open; another terminal panel can be added too.
  await page.getByRole('button', { name: 'Panels' }).click();
  await expect(page.getByRole('menuitemcheckbox', { name: 'Session', exact: true })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('menuitem', { name: /Terminal panel · pinned to Alpha task/ }).click();
  await expect(tab(page, 'Terminal · Alpha task · pinned')).toBeVisible();

  await expect(page.getByRole('menu')).toBeHidden();
  // Follow the selected session again: the pinned panel now shows Alpha too, and says nothing about pinning.
  await bar.filter({ hasText: 'Beta task' }).getByRole('button', { name: 'Follow the selected session' }).click();
  await expect(tab(page, 'Session · Alpha task')).toHaveCount(2);
  await expect(page.getByTestId('pinned-bar').filter({ hasText: 'Beta task' })).toHaveCount(0);
  await app.close();
});
