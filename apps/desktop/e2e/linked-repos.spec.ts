import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { removeTemp } from '../test/cleanup.ts';
import { launch, makeRepo, openPage, stubDirectoryPicker, userDataDir } from './helpers.ts';

/** A second repository beside the first one, with a name of its own. */
function makeApiRepo(next: string): string {
  const repo = join(dirname(next), 'api-repo');
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', args, { windowsHide: true, cwd: repo });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'E2E');
  git('config', 'user.email', 'e2e@example.invalid');
  writeFileSync(join(repo, 'README.md'), '# API\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  return repo;
}

test('ST-12: a session links a second repository, reviews it per repository and lands all after the checks', async () => {
  const repo = makeRepo();
  const api = makeApiRepo(repo);
  const data = userDataDir();
  // The fake agent advertises ACP's additionalDirectories, as Claude Code and Codex do.
  const { app, page } = await launch(data, { ADE_FAKE_ADDITIONAL_DIRS: '1' });
  try {
    await page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(app, repo);
    await page.keyboard.press('Control+o');
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

    await page.keyboard.press('Control+n');
    await page.getByLabel('What should the agent do?').fill('edit app.txt from the app\nlinkedit 1 api.txt from the api');
    await page.getByLabel('Title (optional)').fill('Across two repositories');
    await page.getByRole('radio', { name: /Fake agent/ }).check();
    const picker = page.getByTestId('linked-picker');
    await expect(picker).toContainText('Remote workspaces cannot be linked in this version.');
    await stubDirectoryPicker(app, api);
    await picker.getByRole('button', { name: 'Choose folder…' }).click();
    await expect(picker).toContainText('api-repo');
    await page.getByRole('button', { name: 'Start session' }).click();
    await expect(page.getByRole('heading', { name: 'Across two repositories' })).toBeVisible();
    // Linking did not switch the workspace.
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
    await expect(page.getByText('Turn 1 · finished')).toBeVisible();

    await expect(page.getByTestId('linked-chip')).toHaveText('Linked: api-repo');
    await expect(page.getByTestId('linked-directories')).toHaveText('Linked folders passed to the agent as extra workspace roots');
    // Rule 3: neither checkout was written.
    expect(existsSync(join(repo, 'app.txt'))).toBe(false);
    expect(existsSync(join(api, 'api.txt'))).toBe(false);

    await openPage(page, 'Review');
    const bar = page.getByTestId('linked-review-bar');
    await expect(bar).toBeVisible();
    await expect(page.getByRole('button', { name: 'app.txt' })).toBeVisible();
    await bar.getByRole('button', { name: /api-repo/ }).click();
    const linked = page.getByTestId('linked-repo-review');
    await expect(linked).toContainText('api-repo · 1 files · all turns');
    await expect(linked.getByRole('button', { name: 'api.txt' })).toBeVisible();

    await bar.getByRole('button', { name: 'Apply all' }).click();
    const confirm = page.getByRole('dialog', { name: 'Apply every repository to its checkout?' });
    await expect(confirm).toContainText('Every check passed. 2 files in 2 repositories (demo-repo and api-repo) will land.');
    await confirm.getByRole('button', { name: 'Apply all' }).click();
    await expect(page.getByText('Landed demo-repo and api-repo.')).toBeVisible();
    await expect.poll(() => existsSync(join(repo, 'app.txt'))).toBe(true);
    expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('from the app');
    expect(readFileSync(join(api, 'api.txt'), 'utf8')).toBe('from the api');
    await expect(page.getByRole('heading', { name: 'This session has landed' })).toBeVisible();
  } finally {
    await app.close();
    removeTemp(dirname(repo));
    removeTemp(data);
  }
});
