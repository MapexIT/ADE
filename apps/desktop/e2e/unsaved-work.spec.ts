import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { removeTemp } from '../test/cleanup.ts';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

/** Closes the window the way its X button (or Alt F4) does. */
const closeWindow = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());

async function openRepo(app: ElectronApplication, page: Page, repo: string) {
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
}

test('PL-05: closing the window with unsaved editor text asks; Cancel keeps ADE, Discard closes it', async () => {
  const repo = makeRepo();
  const data = userDataDir();
  const { app, page } = await launch(data);
  let closed = false;
  try {
    await openRepo(app, page, repo);
    await page.getByRole('treeitem', { name: 'README.md' }).click();
    await page.locator('.monaco-editor .view-lines').first().click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('Not saved yet');
    await expect(page.getByText('Unsaved')).toBeVisible();

    await closeWindow(app);
    const dialog = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
    await expect(dialog).toContainText('You have unsaved changes in README.md. Closing ADE loses them.');
    await expect(dialog.getByRole('button', { name: 'Save all' })).toBeVisible();

    // Cancel: the window and the text stay.
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await page.waitForTimeout(500);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
    await expect(page.getByText('Unsaved')).toBeVisible();

    // Discard: ADE closes and the file on disk is unchanged.
    await closeWindow(app);
    const gone = app.waitForEvent('close');
    await dialog.getByRole('button', { name: 'Discard' }).click();
    await gone;
    closed = true;
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).not.toContain('Not saved yet');
  } finally {
    if (!closed) await app.close();
    removeTemp(dirname(repo));
    removeTemp(data);
  }
});

test('PL-05: quitting ADE with unsaved text asks too, and Save all saves it before quitting', async () => {
  const repo = makeRepo();
  const data = userDataDir();
  const { app, page } = await launch(data);
  let closed = false;
  try {
    await openRepo(app, page, repo);
    await page.getByRole('treeitem', { name: 'README.md' }).click();
    await page.locator('.monaco-editor .view-lines').first().click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('Saved on quit');
    await expect(page.getByText('Unsaved')).toBeVisible();

    // The same path as Quit ADE in the tray and Ctrl Q in the menu: app.quit().
    await app.evaluate(({ app: electronApp }) => electronApp.quit());
    const dialog = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
    await expect(dialog).toContainText('You have unsaved changes in README.md. Quitting ADE loses them.');
    const gone = app.waitForEvent('close');
    await dialog.getByRole('button', { name: 'Save all' }).click();
    await gone;
    closed = true;
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toContain('Saved on quit');
  } finally {
    if (!closed) await app.close();
    removeTemp(dirname(repo));
    removeTemp(data);
  }
});

test('PL-08: leaving the Plan page with an unsaved plan asks; a plan changed on disk is never overwritten silently', async () => {
  const repo = makeRepo();
  const data = userDataDir();
  const { app, page } = await launch(data);
  try {
    await openRepo(app, page, repo);
    await page.keyboard.press('Control+Shift+P');
    const plan = page.getByRole('main', { name: 'Plan' });
    await plan.getByRole('button', { name: 'New plan' }).first().click();
    await plan.getByLabel('Plan title').fill('Checkout');
    await expect(plan.getByText('Unsaved changes')).toBeVisible();

    // Another page: the dialog names the plan. Cancel stays on Plan with the draft.
    const nav = page.getByRole('navigation', { name: 'Main' });
    await nav.getByRole('button', { name: 'Sessions', exact: true }).click();
    const leave = page.getByRole('dialog', { name: 'Discard unsaved changes?' });
    await expect(leave).toContainText('You have unsaved changes in the plan "Checkout". Leaving the Plan page loses them.');
    await leave.getByRole('button', { name: 'Cancel' }).click();
    await expect(plan.getByLabel('Plan title')).toHaveValue('Checkout');

    // Save all writes the plan and then leaves.
    await nav.getByRole('button', { name: 'Sessions', exact: true }).click();
    await leave.getByRole('button', { name: 'Save all' }).click();
    await expect(plan).toBeHidden();
    const file = join(repo, '.ade', 'plans', 'checkout.yaml');
    await expect.poll(() => readFileSync(file, 'utf8')).toContain('title: Checkout');

    // Back on Plan, edit; meanwhile the file changes on disk. Save is refused and says so.
    await nav.getByRole('button', { name: 'Plan', exact: true }).click();
    await expect(plan.getByLabel('Plan title')).toHaveValue('Checkout');
    await plan.getByLabel('Goal').fill('Mine');
    writeFileSync(file, 'version: 1\ntitle: Checkout\ngoal: Theirs\ntasks: []\n');
    await plan.getByRole('button', { name: 'Save' }).click();
    const conflict = page.getByRole('dialog', { name: 'This plan changed on disk since you opened it.' });
    await expect(conflict.getByRole('button', { name: 'Reload' })).toBeVisible();
    await expect(conflict.getByRole('button', { name: 'Overwrite' })).toBeVisible();
    // Cancel: nothing written, the edits stay.
    await conflict.getByRole('button', { name: 'Cancel' }).click();
    expect(readFileSync(file, 'utf8')).toContain('goal: Theirs');
    await expect(plan.getByLabel('Goal')).toHaveValue('Mine');

    // Reload asks again before it drops the edits, then shows the file's version.
    await plan.getByRole('button', { name: 'Save' }).click();
    await conflict.getByRole('button', { name: 'Reload' }).click();
    const sure = page.getByRole('dialog', { name: 'Reload and lose your edits?' });
    await sure.getByRole('button', { name: 'Reload' }).click();
    await expect(plan.getByLabel('Goal')).toHaveValue('Theirs');

    // Overwrite keeps mine.
    await plan.getByLabel('Goal').fill('Mine after all');
    writeFileSync(file, 'version: 1\ntitle: Checkout\ngoal: Theirs again\ntasks: []\n');
    await plan.getByRole('button', { name: 'Save' }).click();
    await conflict.getByRole('button', { name: 'Overwrite' }).click();
    await expect.poll(() => readFileSync(file, 'utf8')).toContain('goal: Mine after all');
    await expect(plan.getByText('Saved in .ade/plans/checkout.yaml')).toBeVisible();
  } finally {
    await app.close();
    removeTemp(dirname(repo));
    removeTemp(data);
  }
});
