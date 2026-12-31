import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launch, stubDirectoryPicker, userDataDir } from './helpers.ts';

/** ST-13: a workspace from any folder as it is, or from a new one, here and on a remote computer. */
function place() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'ade-e2e-folders-')));
  writeFileSync(join(root, 'gitconfig'), '[user]\n\tname = E2E\n\temail = e2e@example.invalid\n');
  mkdirSync(join(root, 'work', 'taken'), { recursive: true });
  mkdirSync(join(root, 'plain'));
  writeFileSync(join(root, 'plain', 'notes.txt'), 'hello');
  writeFileSync(join(root, 'plain', '.env'), 'TOKEN=x');
  mkdirSync(join(root, 'home'));
  return { root, env: { GIT_CONFIG_GLOBAL: join(root, 'gitconfig') } };
}
const committed = (cwd: string) => execFileSync('git', ['ls-tree', '-r', '--name-only', 'HEAD'], { cwd, windowsHide: true }).toString().split('\n').filter(Boolean);
const shot = async (page: Page, name: string) => {
  if (process.env.ADE_SHOTS) await page.screenshot({ path: join(process.env.ADE_SHOTS, `${name}.png`) });
};

test('ST-13: a new folder on this computer, a taken name, and a plain folder as it is', async () => {
  const { root, env } = place();
  const { app, page } = await launch(userDataDir(), env);
  await page.getByRole('button', { name: 'Done' }).click();
  const switcher = page.getByRole('button', { name: 'Switch workspace' });

  await page.getByRole('button', { name: 'New folder' }).click();
  const dialog = page.getByRole('dialog', { name: 'New folder' });
  await stubDirectoryPicker(app, join(root, 'work'));
  await dialog.getByRole('button', { name: 'Browse' }).click();
  await expect(dialog.getByLabel('Create it in')).toHaveValue(join(root, 'work'));
  await dialog.getByLabel('Name of the new folder').fill('taken');
  await expect(dialog.getByRole('status')).toContainText('There is already a folder called "taken" here.');
  await expect(dialog.getByRole('button', { name: 'Create and open' })).toBeDisabled();
  await shot(page, 'new-folder-taken');
  await dialog.getByRole('button', { name: 'Use taken-2' }).click();
  await expect(dialog.getByRole('status')).toContainText(join(root, 'work', 'taken-2'));
  await shot(page, 'new-folder');
  await dialog.getByLabel('Name of the new folder').press('Enter');
  await expect(dialog).toBeHidden();
  await expect(switcher).toContainText('taken-2');
  expect(readdirSync(join(root, 'work', 'taken'))).toEqual([]);

  // A session can start in it at once.
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('hello');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByText('Turn 1 · finished')).toBeVisible({ timeout: 30_000 });

  // A plain folder: nothing happens to it until the user says so.
  await stubDirectoryPicker(app, join(root, 'plain'));
  await page.keyboard.press('Control+o');
  const ask = page.getByRole('dialog', { name: 'Make plain a Git repository?' });
  await expect(ask).toContainText('Commit the 1 file in it');
  await expect(ask).toContainText('Left out of the commit: .env');
  await shot(page, 'make-repository');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  expect(existsSync(join(root, 'plain', '.git'))).toBe(false);
  await expect(switcher).toContainText('taken-2');
  await page.keyboard.press('Control+o');
  await ask.getByRole('button', { name: 'Make it a repository and open' }).click();
  await expect(switcher).toContainText('plain');
  expect(committed(join(root, 'plain'))).toEqual(['notes.txt']);
  await app.close();
});

test('ST-13: a new folder and a plain folder on a remote computer', async () => {
  const { root, env } = place();
  const { app, page } = await launch(userDataDir(), { ...env, ADE_REMOTE_TEST_HOME: join(root, 'home') });
  await page.getByRole('button', { name: 'Done' }).click();
  const switcher = page.getByRole('button', { name: 'Switch workspace' });
  const dialog = page.getByRole('dialog', { name: 'Add remote workspace' });
  const add = async () => {
    await switcher.click();
    await page.getByRole('menuitem', { name: 'Add remote workspace…' }).click();
    await dialog.getByLabel('Host').fill('devbox');
  };
  await add();
  await dialog.getByRole('radio', { name: 'New folder' }).click();
  await dialog.getByLabel('Create it in, on the remote computer').fill(join(root, 'work'));
  await dialog.getByRole('button', { name: 'Browse' }).click();
  await expect(dialog.getByRole('region', { name: 'Folders on the remote computer' })).toContainText('taken');
  await dialog.getByRole('button', { name: 'Create it here' }).click();
  await dialog.getByLabel('Name of the new folder').fill('taken');
  await expect(dialog.getByRole('button', { name: 'Create and add' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Use taken-2' }).click();
  await expect(dialog.getByText('and opens it.')).toBeVisible();
  await shot(page, 'remote-new-folder');
  await dialog.getByRole('button', { name: 'Create and add' }).click();
  await expect(dialog).toBeHidden();
  await expect(switcher).toContainText('taken-2');
  await expect(switcher).toContainText('on devbox');
  expect(committed(join(root, 'work', 'taken-2'))).toEqual([]);

  await add();
  await dialog.getByRole('radio', { name: 'Existing folder' }).click();
  await dialog.getByLabel('Folder on the remote computer').fill(join(root, 'plain'));
  await dialog.getByRole('button', { name: 'Add workspace' }).click();
  const ask = page.getByRole('dialog', { name: 'Make plain a Git repository?' });
  await ask.getByRole('radio', { name: /Start with an empty commit/ }).check();
  await shot(page, 'remote-make-repository');
  await ask.getByRole('button', { name: 'Make it a repository and open' }).click();
  await expect(ask).toBeHidden();
  await expect(dialog).toBeHidden();
  await expect(switcher).toContainText('plain');
  expect(committed(join(root, 'plain'))).toEqual([]);
  await app.close();
});
