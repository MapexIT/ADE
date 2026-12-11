import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

const base: Record<string, string> = {
  'src/api.ts': 'export function getUser(id) { return id; }\n',
  'src/a.ts': 'const a = getUser(1);\n',
  'src/b.ts': 'const b = getUser(2);\n',
  'src/c.ts': 'const c = getUser(3);\n\n// keep\n\nconst limit = 10;\n',
  'src/odd.ts': 'const o = getUser(4, { timeout: 5 });\n',
  'src/missed.ts': 'const m = getUser(5);\n',
};

test('RV-23: Review groups a rename, lists the odd one and what was left behind, and G marks the group and its files', async () => {
  const repo = makeRepo();
  mkdirSync(join(repo, 'src'));
  for (const [p, c] of Object.entries(base)) writeFileSync(join(repo, p), c);
  execFileSync('git', ['add', '-A'], { windowsHide: true, cwd: repo });
  execFileSync('git', ['commit', '-q', '-m', 'sources'], { windowsHide: true, cwd: repo });

  const { app, page } = await launch(userDataDir());
  try {
    await page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(app, repo);
    await page.keyboard.press('Control+o');
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

    const edit = (p: string, c: string) => `edit ${p} ${c.replace(/\n/g, '\\n')}`;
    await page.keyboard.press('Control+n');
    await page
      .getByLabel('What should the agent do?')
      .fill(
        [
          edit('src/api.ts', base['src/api.ts']!.replace('getUser', 'fetchUser')),
          edit('src/a.ts', base['src/a.ts']!.replace('getUser', 'fetchUser')),
          edit('src/b.ts', base['src/b.ts']!.replace('getUser', 'fetchUser')),
          edit('src/c.ts', base['src/c.ts']!.replace('getUser', 'fetchUser').replace('10', '20')),
          edit('src/odd.ts', base['src/odd.ts']!.replace('getUser', 'fetchUser').replace('timeout', 'timeoutMs')),
          'say Renamed.',
        ].join('\n'),
      );
    await page.getByLabel('Title (optional)').fill('Rename task');
    await page.getByRole('radio', { name: /Fake agent/ }).check();
    await page.getByRole('button', { name: 'Start session' }).click();
    await expect(page.getByRole('heading', { name: 'Rename task' })).toBeVisible();
    await expect(page.getByText('Turn 1 · finished')).toBeVisible();

    await page.keyboard.press('Control+7');
    const files = page.getByRole('complementary', { name: 'Changed files' });
    const section = files.getByRole('region', { name: 'Repeated changes' });
    await expect(section).toContainText('Repeated changes: 8 of 12 changed lines are in 1 group');
    const row = section.getByRole('listitem', { name: '`getUser` to `fetchUser` · 4 places in 4 files' });
    await expect(row).toBeVisible();
    const fileRow = (path: string) => files.getByRole('button', { name: path, exact: true }).locator('xpath=../..');
    await expect(fileRow('src/a.ts')).toContainText('All in groups');
    await expect(fileRow('src/c.ts').getByRole('button', { name: /1 other change in src\/c\.ts/ })).toBeVisible();

    // The group view: pattern, places, the odd one and the name left behind.
    await row.getByRole('button', { name: /^Review:/ }).click();
    const view = page.getByRole('region', { name: /^Repeated change:/ });
    await expect(view).toBeFocused();
    await expect(view.getByRole('status')).toHaveText('Not reviewed');
    await expect(view.getByRole('heading', { name: 'Places (4)' })).toBeVisible();
    await expect(view.getByRole('list', { name: 'Places' }).getByRole('listitem')).toHaveCount(4);
    await expect(view.getByRole('list', { name: 'Places' }).locator('ins').first()).toHaveText('fetchUser');
    await expect(view.getByRole('heading', { name: 'Not quite the same (1)' })).toBeVisible();
    await expect(view.getByRole('list', { name: 'Not quite the same' })).toContainText('also changes `timeout` to `timeoutMs`');
    await expect(view.getByRole('heading', { name: 'Still says getUser (1 place). This may be right.' })).toBeVisible();
    await expect(view).toContainText('In a file it did not touch');
    // The pattern editor keeps its 160 px height (Monaco lays out inside a fixed box).
    await expect(view.locator('.monaco-diff-editor')).toBeVisible();
    expect(Math.round((await view.locator('.monaco-diff-editor').boundingBox())!.height)).toBeLessThanOrEqual(160);
    const markButton = view.getByRole('button', { name: 'Mark 4 places as reviewed (finishes 3 files)' });
    await expect(markButton).toBeVisible();

    // G marks the group; files with nothing else become Reviewed, c.ts and odd.ts do not.
    await page.keyboard.press('g');
    await expect(view.getByRole('status')).toHaveText('Reviewed');
    await expect(row.getByText('Reviewed', { exact: true })).toBeVisible();
    for (const p of ['src/api.ts', 'src/a.ts', 'src/b.ts']) await expect(fileRow(p).getByText('Reviewed', { exact: true })).toBeVisible();
    await expect(fileRow('src/c.ts').getByText('Reviewed', { exact: true })).toBeHidden();
    await expect(fileRow('src/odd.ts').getByText('Reviewed', { exact: true })).toBeHidden();
    await expect(files).toContainText('5 files · 3 reviewed');

    // Unmark takes the file marks back; the button marks again.
    await view.getByRole('button', { name: 'Unmark' }).click();
    await expect(view.getByRole('status')).toHaveText('Not reviewed');
    await expect(files).toContainText('5 files · 0 reviewed');
    await markButton.click();
    await expect(view.getByRole('status')).toHaveText('Reviewed');
    await expect(files).toContainText('5 files · 3 reviewed');

    // A place opens its file's diff; Esc in the group view goes back to the files too.
    await view.getByRole('button', { name: 'src/b.ts:1' }).click();
    await expect(view).toBeHidden();
    await expect(page.getByRole('main').getByText('src/b.ts', { exact: true })).toBeVisible();
    await row.getByRole('button', { name: /^Review:/ }).click();
    await expect(page.getByRole('region', { name: /^Repeated change:/ })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('region', { name: /^Repeated change:/ })).toBeHidden();

    // The per-turn view hides the section with no message.
    const turn = page.getByRole('group', { name: 'Turn' });
    await turn.getByRole('button', { name: 'Turn 1' }).click();
    await expect(section).toBeHidden();
    await expect(fileRow('src/a.ts')).not.toContainText('All in groups');
    await turn.getByRole('button', { name: 'All turns' }).click();
    await expect(section).toBeVisible();
  } finally {
    await app.close();
  }
});
