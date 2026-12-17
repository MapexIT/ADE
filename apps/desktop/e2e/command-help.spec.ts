import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launch, makeRepo, openPage, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('SM-24: a smart terminal suggests commands and explains a complete one, until switched off', async () => {
  test.setTimeout(180_000);
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, makeRepo());
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  await openPage(page, 'Terminals');
  await page.getByRole('button', { name: 'New terminal' }).first().click();
  await page.getByRole('menuitem', { name: /^Smart/ }).first().click();
  const screen = page.locator('.xterm').filter({ visible: true }).first();
  await expect(page.getByText('Smart', { exact: true }).first()).toBeVisible({ timeout: 30_000 });
  await screen.click();
  const list = page.getByRole('listbox', { name: 'Command suggestions' });
  const help = page.getByTestId('command-help').filter({ visible: true });
  const shot = async (name: string) => void (process.env.ADE_SHOTS && (await page.screenshot({ path: join(process.env.ADE_SHOTS, name) })));

  // Typed again until the shell has its prompt.
  await expect(async () => {
    await page.keyboard.press('Control+c');
    await page.keyboard.type('gi', { delay: 30 });
    await expect(list.getByRole('option', { name: /^git/ }).first()).toBeVisible({ timeout: 3000 });
  }).toPass({ timeout: 60_000 });
  await expect(help).toBeHidden();

  // Tab takes the first, and the complete command is explained.
  await page.keyboard.press('Tab');
  await expect(help).toContainText('Version control', { timeout: 10_000 });
  await page.keyboard.type('sta', { delay: 30 });
  await expect(list.getByRole('option')).toHaveText([/^status/, /^stash/]);
  await shot('help-suggest.png');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  const chosen = (await list.getByRole('option', { selected: true }).textContent()) ?? '';
  await page.keyboard.press('Enter');
  await expect(help.getByRole('heading')).toHaveText(/^git (status|stash)$/);
  expect(chosen.startsWith((await help.getByRole('heading').textContent())!.slice(4))).toBe(true);
  // Nothing has run: Enter only took the suggestion.
  await expect(page.getByText(/exit \d|last exit/)).toHaveCount(0);

  await page.keyboard.press('Control+c');
  await expect(help).toBeHidden();
  await page.keyboard.type('git commit -am "fix" --amend', { delay: 15 });
  await expect(help).toContainText('Replace the last commit with this one');
  await expect(help.getByRole('heading')).toHaveText('git commit');
  await shot('help-panel.png');
  await page.keyboard.press('Control+c');

  // A command that runs gives the command history back.
  await page.keyboard.type('git status', { delay: 15 });
  await expect(help).toContainText('not followed yet');
  await page.keyboard.press('Enter');
  await expect(help).toBeHidden();
  await expect(page.getByRole('main').getByText('last exit 0')).toBeVisible({ timeout: 30_000 });

  // Off, and it stays off.
  await page.keyboard.type('git log ', { delay: 15 });
  await help.getByRole('button', { name: 'Turn off' }).click();
  await expect(help).toBeHidden();
  await page.keyboard.type('--one', { delay: 15 });
  await expect(list).toBeHidden();
  await page.getByRole('button', { name: /^Settings/ }).first().click();
  await expect(page.getByTestId('set-command-help')).not.toBeChecked();
  await app.close();
});
