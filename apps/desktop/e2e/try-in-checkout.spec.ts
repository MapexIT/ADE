import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { removeTemp } from '../test/cleanup.ts';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

/** The session worktree that holds `name` (a file only the session wrote), under ADE's worktrees folder. */
function worktreeWith(data: string, name: string): string | null {
  const walk = (dir: string, depth: number): string | null => {
    if (depth > 4 || !existsSync(dir)) return null;
    if (existsSync(join(dir, name)) && existsSync(join(dir, '.git'))) return dir;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name === '.git' || e.name === 'node_modules') continue;
      const found = walk(join(dir, e.name), depth + 1);
      if (found) return found;
    }
    return null;
  };
  return walk(data, 0);
}

/**
 * RV-26 gate: a session's change tried in the user's checkout, an edit made there during the trial, and Stop with
 * "Keep as my edits in the session". Runs against the production build.
 */
test('RV-26: try a session in the checkout, edit there, stop and keep the edit in the session', async () => {
  const repo = makeRepo();
  const data = userDataDir();
  const { app, page } = await launch(data);
  try {
    await page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(app, repo);
    await page.keyboard.press('Control+o');
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

    // 1. A session that edits a file.
    await page.keyboard.press('Control+n');
    await page.getByLabel('What should the agent do?').fill('edit feature.txt Hello from the session');
    await page.getByLabel('Title (optional)').fill('Trial run');
    await page.getByRole('radio', { name: /Fake agent/ }).check();
    await page.getByRole('button', { name: 'Start session' }).click();
    await expect(page.getByRole('heading', { name: 'Trial run' })).toBeVisible();
    await expect(page.getByText('Turn 1 · finished')).toBeVisible();
    await expect.poll(() => worktreeWith(data, 'feature.txt')).not.toBeNull();
    const worktree = worktreeWith(data, 'feature.txt')!;

    // 2. Try in checkout from Review: the preflight lists the file, and only its confirm writes.
    await page.keyboard.press('Control+2');
    const tryButton = page.getByRole('main').getByRole('button', { name: 'Try in checkout' });
    await expect(tryButton).toBeEnabled();
    await tryButton.click();
    const preflight = page.getByRole('dialog', { name: 'Try Trial run at turn 1 in your checkout?' });
    await expect(preflight.getByRole('list', { name: 'Files to write' })).toContainText('feature.txt');
    await expect(preflight).toContainText('nothing is committed');
    expect(existsSync(join(repo, 'feature.txt'))).toBe(false);
    await preflight.getByRole('button', { name: 'Try in checkout' }).click();
    await expect(preflight).toBeHidden();

    // 3. The checkout shows the session's file, and the banner says so on every page.
    await expect.poll(() => (existsSync(join(repo, 'feature.txt')) ? readFileSync(join(repo, 'feature.txt'), 'utf8') : null)).toBe('Hello from the session');
    const banner = page.getByRole('region', { name: 'Trial in your checkout' });
    await expect(banner).toContainText('Your checkout is showing Trial run at turn 1');
    await expect(banner.getByRole('button', { name: /Update to turn/ })).toHaveCount(0);
    await page.keyboard.press('Control+1');
    await expect(banner).toBeVisible();
    await page.keyboard.press('Control+2');
    await expect(page.getByTestId('trial-reason')).toContainText('Your checkout already shows this session');

    // 4. An edit to a second file, made in the checkout during the trial.
    writeFileSync(join(repo, 'README.md'), '# Demo\nEdited during the trial\n');

    // 5. Stop lists it; keep it as my edits in the session.
    await banner.getByRole('button', { name: 'Stop trying' }).click();
    const stop = page.getByRole('dialog', { name: 'Files changed in your checkout during the trial' });
    await expect(stop.getByRole('list', { name: 'Changed during the trial' })).toContainText('README.md');
    await expect(stop.getByRole('button', { name: 'Throw away' })).toBeVisible();
    await expect(stop.getByRole('button', { name: 'Keep in checkout' })).toBeVisible();
    await stop.getByRole('button', { name: 'Keep as my edits in the session' }).click();
    await expect(stop).toBeHidden();
    await expect(banner).toHaveCount(0);

    // 6. The checkout is back as it was, and the session's worktree has the edit.
    expect(existsSync(join(repo, 'feature.txt'))).toBe(false);
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe('# Demo\n');
    // Written through the worktree's own line-ending rules (CRLF where core.autocrlf is on, as Git writes there).
    expect(readFileSync(join(worktree, 'README.md'), 'utf8').replace(/\r\n/g, '\n')).toBe('# Demo\nEdited during the trial\n');
    expect(readFileSync(join(worktree, 'feature.txt'), 'utf8')).toBe('Hello from the session');
  } finally {
    await app.close();
    removeTemp(dirname(repo));
    removeTemp(data);
  }
});

/**
 * RV-26: Throw away discards only the edits the dialog listed. A file changed after the list was made is not thrown
 * away unseen: the host refuses, the dialog shows the fresh list, and a second confirmation throws them away.
 */
test('RV-26: Throw away refuses a file changed after the list was made, then throws away the fresh list', async () => {
  const repo = makeRepo();
  const data = userDataDir();
  const { app, page } = await launch(data);
  try {
    await page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(app, repo);
    await page.keyboard.press('Control+o');
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

    await page.keyboard.press('Control+n');
    await page.getByLabel('What should the agent do?').fill('edit feature.txt Hello from the session');
    await page.getByLabel('Title (optional)').fill('Trial run');
    await page.getByRole('radio', { name: /Fake agent/ }).check();
    await page.getByRole('button', { name: 'Start session' }).click();
    await expect(page.getByText('Turn 1 · finished')).toBeVisible();

    await page.keyboard.press('Control+2');
    await page.getByRole('main').getByRole('button', { name: 'Try in checkout' }).click();
    const preflight = page.getByRole('dialog', { name: 'Try Trial run at turn 1 in your checkout?' });
    await preflight.getByRole('button', { name: 'Try in checkout' }).click();
    await expect.poll(() => existsSync(join(repo, 'feature.txt'))).toBe(true);
    const banner = page.getByRole('region', { name: 'Trial in your checkout' });
    await expect(banner).toBeVisible();

    // An edit during the trial; Stop lists it.
    writeFileSync(join(repo, 'README.md'), '# Demo\nEdited during the trial\n');
    await banner.getByRole('button', { name: 'Stop trying' }).click();
    const stop = page.getByRole('dialog', { name: 'Files changed in your checkout during the trial' });
    const list = stop.getByRole('list', { name: 'Changed during the trial' });
    await expect(list).toContainText('README.md');
    await expect(list).not.toContainText('late.txt');

    // A file made after the list: Throw away (two presses) refuses and lists it; nothing is thrown away.
    writeFileSync(join(repo, 'late.txt'), 'made after the list\n');
    await stop.getByRole('button', { name: 'Throw away' }).click();
    await stop.getByRole('button', { name: 'Throw away my edits' }).click();
    await expect(stop.getByRole('alert')).toContainText('late.txt changed after the list was made, so nothing was thrown away');
    await expect(list).toContainText('late.txt');
    expect(readFileSync(join(repo, 'late.txt'), 'utf8')).toBe('made after the list\n');
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe('# Demo\nEdited during the trial\n');
    expect(existsSync(join(repo, 'feature.txt'))).toBe(true); // the trial still shows
    await expect(stop).toBeVisible();

    // Confirmed again with the fresh list: both are thrown away and the checkout is back as it was.
    await stop.getByRole('button', { name: 'Throw away' }).click();
    await stop.getByRole('button', { name: 'Throw away my edits' }).click();
    await expect(stop).toBeHidden();
    await expect(banner).toHaveCount(0);
    expect(existsSync(join(repo, 'late.txt'))).toBe(false);
    expect(existsSync(join(repo, 'feature.txt'))).toBe(false);
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe('# Demo\n');
  } finally {
    await app.close();
    removeTemp(dirname(repo));
    removeTemp(data);
  }
});
