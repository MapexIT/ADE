import { appendFileSync, existsSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('HI-19: a moved folder is located again, and a workspace can leave the list', async () => {
  const data = userDataDir();
  const repo = makeRepo();
  const first = await launch(data);
  await stubDirectoryPicker(first.app, repo);
  await first.page.getByRole('button', { name: 'Open a repository' }).click();
  await expect(first.page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  await first.app.close();
  const moved = join(dirname(repo), 'moved-repo');
  await expect(() => renameSync(repo, moved)).toPass({ timeout: 10_000 });

  const { app, page } = await launch(data);
  const bar = page.getByTestId('missing-folder');
  await expect(bar).toContainText('The folder of demo-repo is not at');
  await stubDirectoryPicker(app, moved);
  await bar.getByRole('button', { name: 'Locate folder…' }).click();
  await expect(bar).toBeHidden();
  const menu = page.getByRole('button', { name: 'Switch workspace' });
  await expect(menu).toContainText('moved-repo');
  await menu.click();
  await page.getByRole('menuitem', { name: 'Remove moved-repo from the list…' }).click();
  await page.getByRole('button', { name: 'Remove from list' }).click();
  await expect(menu).toContainText('No workspace');
  expect(existsSync(moved)).toBe(true);
  await app.close();
});

test('CN-13: a Git setting added behind ADE waits in a bar until it is turned off', async () => {
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir());
  await stubDirectoryPicker(app, repo);
  await page.getByRole('button', { name: 'Open a repository' }).click();
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  await expect(page.getByTestId('git-trust-bar')).toBeHidden();
  appendFileSync(join(repo, '.git', 'config'), '[filter "x"]\n\tclean = evil-program\n');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Git', exact: true }).click();
  const bar = page.getByTestId('git-trust-bar');
  await expect(bar).toContainText('1 Git setting or hook that can run programs was added', { timeout: 30_000 });
  await bar.getByRole('button', { name: 'Look at it' }).click();
  await expect(page.getByRole('list', { name: 'Waiting for you' })).toContainText('filter.x.clean');
  await page.getByRole('button', { name: 'Turn off' }).click();
  await expect(bar).toBeHidden();
  expect(readFileSync(join(repo, '.git', 'config'), 'utf8')).not.toContain('evil-program');
  expect(readdirSync(repo)).toContain('README.md');
  await app.close();
});
