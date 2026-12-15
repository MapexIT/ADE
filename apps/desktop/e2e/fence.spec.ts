import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { removeTemp } from '../test/cleanup.ts';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

async function startSession(page: Page, title: string, prompt: string) {
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill(prompt);
  await page.getByLabel('Title (optional)').fill(title);
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
}

/** The session worktree under ADE's data folder: the folder that holds `a/one.txt`. */
function worktreeOf(data: string): string {
  const hit = (readdirSync(data, { recursive: true }) as string[]).find((p) => p.endsWith(`${sep}a${sep}one.txt`) && !p.includes(`${sep}.git${sep}`));
  if (!hit) throw new Error('worktree not found');
  return dirname(dirname(join(data, hit)));
}

test('CN-10: a fence reports what crosses it, live and from Git, and Put back restores the worktree', async () => {
  const repo = makeRepo();
  const data = userDataDir();
  const { app, page } = await launch(data);
  try {
    await page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(app, repo);
    await page.keyboard.press('Control+o');
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
    await startSession(page, 'Fenced task', 'edit a/one.txt x');
    await expect(page.getByText('Turn 1 · finished')).toBeVisible();

    // A chip with nothing to say waits behind the header's "more" button.
    await page.getByTestId('quiet-facts').click();
    const chip = page.getByRole('button', { name: /^(No fence|Fence:)/ });
    await expect(chip).toHaveText('No fence');
    await chip.click();
    const pop = page.getByRole('dialog', { name: 'Fence' });
    await expect(pop).toContainText('A fence does not stop an agent. ADE reports what crosses it.');
    await pop.getByLabel('May change').fill('a/**');
    await expect(pop).toContainText('Matches 1 of the 1 file changed so far.');
    await pop.getByRole('button', { name: 'Save fence' }).click();
    await expect(pop).toBeHidden();
    await expect(chip).toHaveText('Fence: 1 path');

    const box = page.getByRole('textbox', { name: 'Message Fake agent' });
    await box.fill('edit b/two.txt y\ntouch c/three.txt z');
    await page.getByRole('button', { name: 'Send' }).click();

    const card = page.getByRole('region', { name: 'Outside the fence' });
    await expect(card).toContainText('Outside the fence:');
    await expect(card).toContainText('Seen in a reported edit: b/two.txt');
    await expect(card).toContainText('Seen in Git after the turn: c/three.txt');
    await expect(page.getByText('Turn 2 · finished')).toBeVisible();
    await expect(chip).toHaveText('Fence: 1 path, 2 files outside');
    const worktree = worktreeOf(data);
    expect(existsSync(join(worktree, 'b', 'two.txt'))).toBe(true);

    await card.getByRole('button', { name: 'Put back' }).click();
    const confirm = page.getByRole('dialog', { name: 'Put back 2 files?' });
    await expect(confirm).toContainText("Put back 2 files to how they were when turn 2 started? This changes the session's worktree, not your checkout.");
    await confirm.getByRole('button', { name: 'Put back' }).click();

    await expect(card).toContainText('Put back 2 files');
    await expect(card.getByRole('button', { name: 'Put back' })).toHaveCount(0);
    await expect(chip).toHaveText('Fence: 1 path');
    expect(existsSync(join(worktree, 'b', 'two.txt'))).toBe(false);
    expect(existsSync(join(worktree, 'c', 'three.txt'))).toBe(false);
    expect(existsSync(join(worktree, 'a', 'one.txt'))).toBe(true);
    // The user's checkout is never touched.
    expect(existsSync(join(repo, 'a'))).toBe(false);
  } finally {
    await app.close();
    removeTemp(dirname(repo));
    removeTemp(data);
  }
});
