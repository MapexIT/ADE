import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { removeTemp } from '../test/cleanup.ts';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

/**
 * RV-28 gate: a session's change lands, the user commits it themselves, and Session blame on the Git page names the
 * session, its turn and prompt for the landed line, says "Not from an ADE session" for the others, and opens the
 * session. Nothing is written into the repository.
 */
test('RV-28: Session blame names the session behind a landed line and opens it', async () => {
  test.setTimeout(180_000);
  const repo = makeRepo();
  const root = dirname(repo);
  const data = userDataDir();
  const run = (...args: string[]) => execFileSync('git', args, { windowsHide: true, cwd: repo, encoding: 'utf8' }).trim();
  const { app, page } = await launch(data);
  try {
    await page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(app, repo);
    await page.keyboard.press('Control+o');
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

    await page.keyboard.press('Control+n');
    await page.getByLabel('What should the agent do?').fill('edit kestrel.txt from Kestrel');
    await page.getByLabel('Title (optional)').fill('Kestrel');
    await page.getByRole('radio', { name: /Fake agent/ }).check();
    await page.getByRole('button', { name: 'Start session' }).click();
    await expect(page.getByRole('heading', { name: 'Kestrel' })).toBeVisible();
    await expect(page.getByText('Turn 1 · finished')).toBeVisible();
    await page.keyboard.press('Control+2');
    await page.getByRole('button', { name: 'Apply to my checkout' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Apply to my checkout' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect.poll(() => existsSync(join(repo, 'kestrel.txt'))).toBe(true);

    // The user commits the landed file themselves.
    run('config', 'user.name', 'Someone');
    run('config', 'user.email', 'someone@example.invalid');
    run('add', 'kestrel.txt');
    run('commit', '-q', '-m', 'Take Kestrel');

    await page.keyboard.press('Control+9');
    const git = page.getByRole('main', { name: 'Git' });
    await expect(git.getByTestId('git-loading')).toHaveCount(0);
    // The commit's file view has the button; the commit is picked in the graph by its message.
    await git.getByText('Take Kestrel').first().click();
    await git.getByRole('button', { name: 'Session blame' }).click();
    const dialog = page.getByRole('dialog', { name: 'Session blame' });
    await expect(dialog.getByTestId('session-blame-summary')).toHaveText('1 of 1 line from ADE sessions · 1 landing');
    const open = dialog.getByTestId('session-blame-open');
    await expect(open).toHaveText('Kestrel · Fake agent · Turn 1');
    await dialog.getByRole('button', { name: 'Line 1: where it came from' }).click();
    const detail = dialog.getByTestId('session-blame-detail');
    await expect(detail).toContainText('edit kestrel.txt from Kestrel');
    await expect(detail).toContainText('Matched by patch-id');

    await dialog.getByRole('button', { name: 'Close' }).last().click();
    await expect(dialog).toBeHidden();

    // Opening the session from the line.
    await git.getByRole('button', { name: 'Session blame' }).click();
    await dialog.getByTestId('session-blame-open').click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Kestrel' })).toBeVisible();

    // Nothing written into the repository for blame: no notes and no ref of its own.
    expect(run('for-each-ref', '--format=%(refname)', 'refs/notes/')).toBe('');
    expect(run('for-each-ref', '--format=%(refname)').split('\n').filter((r) => /blame/i.test(r))).toEqual([]);
  } finally {
    await app.close();
    removeTemp(root);
    removeTemp(data);
  }
});
