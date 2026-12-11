import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('RV-24: the header chip counts criteria, Review shows the evidence section, and the A key and the Acceptance button focus it', async () => {
  const repo = makeRepo();
  mkdirSync(join(repo, 'src'));
  writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 1;\n');
  execFileSync('git', ['add', '-A'], { windowsHide: true, cwd: repo });
  execFileSync('git', ['commit', '-q', '-m', 'sources'], { windowsHide: true, cwd: repo });

  const { app, page } = await launch(userDataDir());
  try {
    await page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(app, repo);
    await page.keyboard.press('Control+o');
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

    await page.keyboard.press('Control+n');
    await page
      .getByLabel('What should the agent do?')
      .fill(
        [
          'edit src/a.ts export const a = 2;\\n',
          'say Done.\\n\\n```ade-evidence\\n1. code: src/a.ts:1\\n2. not done: needs a design\\n```',
          'Acceptance criteria:',
          '- changes a',
          '- adds b',
        ].join('\n'),
      );
    await page.getByLabel('Title (optional)').fill('Acceptance task');
    await page.getByRole('radio', { name: /Fake agent/ }).check();
    await page.getByRole('button', { name: 'Start session' }).click();
    await expect(page.getByRole('heading', { name: 'Acceptance task' })).toBeVisible();
    await expect(page.getByRole('main').getByText('Ready for review').first()).toBeVisible();

    // The second visible control: the chip in the session header.
    await expect(page.getByRole('button', { name: 'Acceptance evidence: Acceptance: 0 of 2 shown' })).toBeVisible();

    await page.keyboard.press('Control+7');
    const files = page.getByRole('complementary', { name: 'Changed files' });
    const section = files.getByRole('region', { name: 'Acceptance evidence' });
    await expect(section).toContainText('Acceptance evidence · Acceptance: 0 of 2 shown');
    await expect(section.getByRole('listitem', { name: 'Criterion 1: Code cited only' })).toContainText('line 1 of src/a.ts, all of them added or changed by this session.');
    await expect(section.getByRole('listitem', { name: 'Criterion 2: Agent says not done' })).toContainText('needs a design');
    await expect(section.getByRole('button', { name: 'Ask for proof' })).toBeVisible();

    // Collapse it, move focus away, then A opens it and focuses its heading.
    const heading = section.getByRole('button', { name: /^Acceptance evidence ·/ });
    await heading.click();
    await expect(heading).toHaveAttribute('aria-expanded', 'false');
    await files.getByRole('button', { name: 'src/a.ts', exact: true }).focus();
    await page.keyboard.press('a');
    await expect(heading).toBeFocused();
    await expect(heading).toHaveAttribute('aria-expanded', 'true');

    // The visible Acceptance button shares the shortcut and does the same.
    await heading.click();
    const button = files.getByRole('button', { name: 'Acceptance', exact: true });
    await expect(button).toHaveAttribute('aria-keyshortcuts', 'A');
    await button.click();
    await expect(heading).toBeFocused();
    await expect(heading).toHaveAttribute('aria-expanded', 'true');
  } finally {
    await app.close();
  }
});
