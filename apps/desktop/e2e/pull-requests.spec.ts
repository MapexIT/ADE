import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { removeTemp } from '../test/cleanup.ts';
import { launch, makeRepo, stubDirectoryPicker, userDataDir, openPage } from './helpers.ts';

interface FakeState {
  prs: { statusCheckRollup: unknown[] }[];
  comments: { id: string; body: string; author?: string }[];
  baseRuns: Record<string, string>;
}

const check = (status: 'IN_PROGRESS' | 'COMPLETED', conclusion = '') => ({
  __typename: 'CheckRun',
  name: 'test',
  workflowName: 'CI',
  status,
  conclusion,
  detailsUrl: 'https://github.com/acme/demo/actions/runs/1/job/11',
});

test('RV-19: a pull request from a session, its checks and comments, and sending only what is new', async () => {
  const repo = makeRepo();
  const root = dirname(repo);
  const bare = join(root, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', bare], { windowsHide: true });
  execFileSync('git', ['remote', 'add', 'origin', bare], { windowsHide: true, cwd: repo });
  execFileSync('git', ['push', '-q', 'origin', 'main'], { windowsHide: true, cwd: repo });
  const stateFile = join(root, 'fake-gh.json');
  writeFileSync(stateFile, JSON.stringify({ baseRuns: { CI: 'success' } }));
  const edit = (change: (s: FakeState) => void) => {
    const s = JSON.parse(readFileSync(stateFile, 'utf8')) as FakeState;
    change(s);
    writeFileSync(stateFile, JSON.stringify(s, null, 2));
  };
  const data = userDataDir();
  const { app, page } = await launch(data, { ADE_FAKE_GH_ENTRY: resolve(__dirname, 'fixtures/fake-gh.mjs'), ADE_FAKE_GH_STATE: stateFile });
  try {
    await page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(app, repo);
    await page.keyboard.press('Control+o');
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

    // A fake session edits a file; Review opens a pull request for it.
    await page.keyboard.press('Control+n');
    await page.getByLabel('What should the agent do?').fill('edit feature.txt hello');
    await page.getByLabel('Title (optional)').fill('Feature');
    await page.getByRole('radio', { name: /Fake agent/ }).check();
    await page.getByRole('button', { name: 'Start session' }).click();
    await expect(page.getByText('Turn 1 · finished')).toBeVisible();
    await page.keyboard.press('Control+2');
    await page.getByRole('button', { name: 'Open pull request' }).click();
    await page.getByRole('dialog', { name: 'Open a pull request' }).getByRole('button', { name: 'Push and open' }).click();
    await expect(page.getByText('Opened https://github.com/acme/demo/pull/1')).toBeVisible();
    edit((s) => {
      s.prs[0]!.statusCheckRollup = [check('IN_PROGRESS')];
    });

    // Pull requests opens from the top bar's More menu; while it is open it is a tab too. The row says its one next step.
    await openPage(page, /^Pull requests/);
    const nav = page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /^Pull requests/ });
    await expect(nav).toHaveAttribute('aria-current', 'page');
    await expect(nav).toHaveAttribute('aria-keyshortcuts', 'Control+Shift+G');
    const screen = page.getByRole('main', { name: 'Pull requests' });
    const row = screen.locator('[data-pr-row]').first();
    await expect(row).toContainText('#1');
    await expect(row).toContainText('Feature · Fake agent');
    await expect(row.locator('[data-next-step]')).toHaveText('Next: Checks are running (1 of 1 left)');
    await expect(screen.getByRole('status').first()).toHaveText(/^Checked just now$/);

    // GitHub moves on: one failing check and one review comment. Check now reads them.
    edit((s) => {
      s.prs[0]!.statusCheckRollup = [check('COMPLETED', 'FAILURE')];
      s.comments = [{ id: 'C1', body: 'Please add a test for this.', author: 'ana' }];
    });
    await screen.getByRole('button', { name: 'Check now' }).click();
    await expect(row.locator('[data-next-step]')).toHaveText('Next: 1 check fails');
    await expect(row).toContainText('test: New in this pull request');
    await expect(nav).toHaveAccessibleName('Pull requests (1 waiting on you)');

    // Send to the agent: the failing check is ticked, with its log in the prompt.
    await row.getByRole('button', { name: 'Send to the agent' }).click();
    const dialog = page.getByRole('dialog', { name: 'Send failing checks to the agent' });
    await expect(dialog.getByRole('checkbox', { name: /^test/ })).toBeChecked();
    await expect(dialog.getByLabel('Prompt')).toHaveValue(/Check "test" \(workflow CI\) failed: https:\/\/github\.com\/acme\/demo\/actions\/runs\/1\/job\/11/);
    await expect(dialog.getByLabel('Prompt')).toHaveValue(/expected 2 but got 3/);
    await dialog.getByRole('button', { name: 'Send to the agent' }).click();
    await expect(dialog).toBeHidden();

    // The session works on it.
    await row.getByRole('button', { name: 'Open session' }).click();
    await expect(page.getByText('Turn 2 · finished')).toBeVisible();

    // Back on the page: the check was sent in turn 2, so the next step is the comment that is still new.
    await page.keyboard.press('Control+Shift+G');
    await expect(row.locator('[data-next-step]')).toHaveText('Next: 1 new review comment');
    await expect(row).toContainText('test: New in this pull request · Sent in turn 2');

    // Enter on the row's title opens the session in Review.
    await row.locator('[data-pr-title]').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Review' })).toHaveAttribute('aria-current', 'page');
  } finally {
    await app.close();
    removeTemp(root);
    removeTemp(data);
  }
});
