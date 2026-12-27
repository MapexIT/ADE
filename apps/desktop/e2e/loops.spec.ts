import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { removeTemp } from '../test/cleanup.ts';
import { launch, makeRepo, openPage, stubDirectoryPicker, userDataDir } from './helpers.ts';

/**
 * PL-22, PL-23 gate. Open Loops from the menu and with Ctrl Shift N, build a loop whose two CLIs take turns, watch it
 * pass in round 2, make a lesson of what it learned, and see its result in Review. Then a loop that gets stuck, which
 * is resumed from Needs you with a word.
 */
const shot = (name: string) => (process.env.ADE_SHOTS ? { path: join(process.env.ADE_SHOTS, `loops-${name}.png`) } : null);

test('PL-22: a loop with two models passes in its second round and leaves a lesson and one result', async () => {
  test.setTimeout(180_000);
  const repo = makeRepo();
  const root = dirname(repo);
  writeFileSync(join(repo, 'check.js'), "const f=require('fs');const got=f.existsSync('out.txt')?f.readFileSync('out.txt','utf8').trim():'nothing';if(got==='right')process.exit(0);console.log('expected right but got '+got);process.exit(1);\n");
  execFileSync('git', ['add', '-A'], { cwd: repo, windowsHide: true });
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'check'], { cwd: repo, windowsHide: true });
  const { app, page } = await launch(userDataDir());
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const snap = async (name: string) => {
    const s = shot(name);
    if (s) await page.screenshot(s);
  };
  try {
    await page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(app, repo);
    await page.keyboard.press('Control+o');
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

    const nav = page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /^Loops/ });
    await page.keyboard.press('Control+Shift+N');
    await expect(nav).toHaveAttribute('aria-current', 'page');
    await page.keyboard.press('Control+1');
    await openPage(page, /^Loops/);
    const screen = page.getByRole('main', { name: 'Loops' });
    await expect(screen.getByRole('heading', { name: 'Pick a recipe for your first loop' })).toBeVisible();
    await snap('empty');

    // From a recipe on the empty page.
    await screen.getByRole('button', { name: /^Fix until checks pass/ }).click();
    const dialog = page.getByRole('dialog', { name: 'New loop' });
    await expect(dialog.getByTestId('loop-start')).toBeDisabled();
    await dialog.getByRole('textbox', { name: 'Goal', exact: true }).fill('out.txt says right');
    const steps = dialog.getByTestId('loop-step');
    const worker = steps.first();
    await worker.getByLabel('CLI', { exact: true }).selectOption('fake');
    await worker.getByLabel(/^Instructions/).fill('edit out.txt round one\nsay LEARNED: The check reads the file out.txt in the root folder.');
    await steps.nth(1).getByLabel('Command').fill('node check.js');
    await expect(dialog.getByTestId('loop-plan')).toContainText('At most 10 rounds');
    await dialog.getByLabel('Rounds without progress').fill('2');
    await snap('dialog');
    // Closed by mistake: what was written is still there.
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await screen.getByRole('button', { name: 'New loop' }).click();
    await expect(dialog.getByRole('textbox', { name: 'Goal', exact: true })).toHaveValue('out.txt says right');
    await dialog.getByTestId('loop-start').click();
    await expect(dialog).toBeHidden();

    const status = screen.getByTestId('loop-status');
    await expect(screen.getByTestId('loop-track')).toContainText('Worker');
    await snap('running');
    await expect(status).toContainText('made no progress', { timeout: 60_000 });
    await snap('stuck');

    // Needs you opens the loop; a word from the user goes into the next round.
    await page.keyboard.press('Control+1');
    await page.getByRole('button', { name: /Needs you/ }).first().click();
    await page.getByRole('dialog').getByText(/made no progress/).click();
    await expect(screen).toBeVisible();
    const paused = screen.getByTestId('loop-paused');
    await paused.getByRole('textbox').fill('edit out.txt right');
    await paused.getByRole('button', { name: 'Resume' }).click();
    await expect(status).toContainText('Done after', { timeout: 60_000 });
    const ledger = screen.getByTestId('loop-ledger');
    await expect(ledger).toContainText('You told this round: edit out.txt right');
    await snap('done');

    // What it learned becomes a lesson only here.
    const notes = screen.getByTestId('loop-notes');
    await notes.getByRole('button', { name: 'Make it a lesson' }).click();
    await page.getByRole('dialog', { name: 'Make it a lesson' }).getByRole('button', { name: 'Add lesson' }).click();
    await expect(notes.getByText('Lesson', { exact: true })).toBeVisible();

    await screen.getByTestId('loop-result').getByRole('button', { name: 'Review the result' }).click();
    await expect(page.getByRole('button', { name: 'Apply to my checkout' })).toBeEnabled();
    await expect(page.getByRole('main').getByText('out.txt').filter({ visible: true }).first()).toBeVisible();
    await snap('review');
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    removeTemp(root);
  }
});
