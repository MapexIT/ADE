import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launch, makeRepo, openPage, stubDirectoryPicker, userDataDir } from './helpers.ts';

const shot = async (page: Page, name: string) => {
  if (!process.env.ADE_SHOTS) return;
  mkdirSync(process.env.ADE_SHOTS, { recursive: true });
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(process.env.ADE_SHOTS, name) });
};

test('SM-11: finds commands by what they printed, while they run, in the terminal and after a restart', async () => {
  test.setTimeout(180_000);
  const repo = makeRepo();
  writeFileSync(join(repo, 'build.mjs'), "for (let i = 1; i <= 60; i++) console.log(i === 41 ? 'Error: Frobnicator jammed at step 41' : `step ${i} fine`);\nprocess.exitCode = 3;\n");
  writeFileSync(join(repo, 'serve.mjs'), "console.log('Listening on http://localhost:4567/wibble');\nsetInterval(() => {}, 1000);\n");
  const profile = userDataDir();
  let { app, page } = await launch(profile);
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  await openPage(page, 'Terminals');
  await page.getByRole('button', { name: 'New terminal' }).first().click();
  await page.getByRole('menuitem', { name: /^Smart/ }).first().click();
  const screen = page.locator('.xterm').filter({ visible: true }).first();
  const main = page.getByRole('main');
  await expect(screen).toBeVisible({ timeout: 30_000 });
  await screen.click();
  const block = page.getByRole('region', { name: 'Command block, failed' });
  await expect(async () => {
    await page.keyboard.press('Control+c');
    await page.keyboard.type('node build.mjs', { delay: 10 });
    await page.keyboard.press('Enter');
    await expect(block.first()).toBeVisible({ timeout: 6000 });
  }).toPass({ timeout: 60_000 });
  await page.keyboard.type('node serve.mjs', { delay: 10 });
  await page.keyboard.press('Enter');
  await expect(main.getByRole('button', { name: 'Stop' })).toBeVisible({ timeout: 20_000 });

  // The button above the blocks; the command has none of these words but one.
  await main.getByRole('button', { name: 'Search commands and output' }).click();
  const dialog = page.getByRole('dialog', { name: 'Command history' });
  const field = dialog.getByLabel('Search commands and output');
  const rows = dialog.locator('li[data-row]');
  const output = dialog.getByRole('region', { name: 'Output', exact: true });
  await expect(field).toBeFocused();
  await expect(rows.first()).toContainText('node serve.mjs');
  await shot(page, 'search-recent.png');
  await field.fill('build frobnic');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Error: Frobnicator jammed at step 41');
  await expect(output).toContainText('41');
  await shot(page, 'search-output.png');
  await expect(output.getByRole('listitem')).toHaveCount(5);
  await dialog.getByRole('button', { name: 'All 60 lines' }).click();
  await expect(output.getByRole('listitem')).toHaveCount(60);

  // A command that still runs is found by its output so far.
  await field.fill('wibble');
  await expect(rows.first()).toContainText('node serve.mjs');
  await expect(rows.first()).toContainText('running');
  await expect(output).toContainText('http://localhost:4567/wibble');
  await dialog.getByRole('button', { name: 'Failed only' }).click();
  await expect(dialog).toContainText('No command or output has all of these words.');
  await dialog.getByRole('button', { name: 'Failed only' }).click();

  // To its block, filtered to what was found.
  await field.fill('frobnic');
  await dialog.getByRole('button', { name: 'Show in terminal' }).click();
  await expect(dialog).toBeHidden();
  await expect(block.last().getByLabel('Filter lines')).toHaveValue('frobnic');
  await expect(block.last().getByRole('list', { name: 'Shown lines' })).toContainText('Frobnicator jammed');
  await shot(page, 'search-in-terminal.png');
  await app.close();

  // After a restart there is no terminal, and the output is still found.
  ({ app, page } = await launch(profile));
  await openPage(page, 'Terminals');
  await page.keyboard.press('Control+Shift+f');
  const again = page.getByRole('dialog', { name: 'Command history' });
  await again.getByLabel('Search commands and output').fill('jammed');
  await expect(again.locator('li[data-row]')).toHaveCount(1);
  await expect(again.getByRole('region', { name: 'Output', exact: true })).toContainText('Frobnicator jammed');
  await expect(again.getByRole('button', { name: 'Paste' })).toBeDisabled();
  await page.setViewportSize({ width: 960, height: 640 });
  await shot(page, 'search-restart.png');
  await app.close();
});
