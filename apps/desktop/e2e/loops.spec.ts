import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Locator } from '@playwright/test';
import { removeTemp } from '../test/cleanup.ts';
import { launch, makeRepo, openPage, stubDirectoryPicker, userDataDir } from './helpers.ts';

/**
 * PL-22, PL-23 gate. Open Loops with Ctrl Shift N and from the menu, build a loop from a recipe, see it get stuck, open
 * it from Needs you, change a step, resume with a word, see it pass, make a lesson of a note and review the one result.
 */
const shot = (name: string) => (process.env.ADE_SHOTS ? { path: join(process.env.ADE_SHOTS, `loops-${name}.png`) } : null);

test('PL-22: a loop gets stuck, is resumed with a word from the user, passes, and leaves a lesson and one result', async () => {
  test.setTimeout(180_000);
  const repo = makeRepo();
  const root = dirname(repo);
  writeFileSync(join(repo, 'check.js'), "const f=require('fs');const got=f.existsSync('out.txt')?f.readFileSync('out.txt','utf8').trim():'nothing';if(got==='right')process.exit(0);console.log('expected right but got '+got);process.exit(1);\n");
  execFileSync('git', ['add', '-A'], { cwd: repo, windowsHide: true });
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'check'], { cwd: repo, windowsHide: true });
  const { app, page } = await launch(userDataDir());
  const errors: string[] = [];
  // Monaco's late menu of a closed diff is not an error of ADE (`isNoise`).
  page.on('pageerror', (e) => e.message.startsWith('AbstractContextKeyService has been disposed') || errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const snap = async (name: string) => {
    const s = shot(name);
    if (s) await page.screenshot(s);
  };
  // A big window on any screen: the same pixels hold more of the page.
  const zoom = (factor: number) => app.evaluate(({ BrowserWindow }, f) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(f), factor);
  /** The ring stands in the middle of its page, with as much on its left as on its right. */
  const centred = async (ring: Locator, page: Locator) =>
    expect
      .poll(async () => {
        const [r, p] = [(await ring.boundingBox())!, (await page.boundingBox())!];
        return Math.abs(r.x + r.width / 2 - (p.x + p.width / 2));
      })
      .toBeLessThan(12);
  /** Where a step is once it has stopped gliding. */
  const settled = async (step: Locator) => {
    let was = '';
    await expect
      .poll(async () => {
        const now = JSON.stringify(await step.boundingBox());
        const same = now === was;
        was = now;
        return same;
      }, { intervals: [150] })
      .toBe(true);
    return (await step.boundingBox())!;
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
    const maker = screen.getByRole('region', { name: 'New loop' });
    const ring = maker.getByTestId('loop-ring');
    await expect(maker.getByRole('heading', { name: 'Build a loop, or start from a recipe' })).toBeVisible();
    // The ring shows the recipe under the pointer.
    await maker.getByRole('button', { name: /^Writer and reviewer/ }).hover();
    await expect(ring.getByRole('listitem')).toHaveCount(2);
    await expect(ring).toContainText('Reviewer');
    if (process.env.ADE_SHOTS) await page.waitForTimeout(900);
    await snap('empty');
    const small = (await ring.boundingBox())!.width;
    await zoom(0.6);
    await centred(ring, maker);
    expect((await ring.boundingBox())!.width).toBeGreaterThan(small * 1.2);
    if (process.env.ADE_SHOTS) await page.waitForTimeout(600);
    await snap('empty-big');
    await zoom(1);

    // A loop of the user's own starts empty and is built on the ring.
    await maker.getByRole('button', { name: /^Your own loop/ }).click();
    await expect(ring.getByRole('listitem')).toHaveCount(0);
    await expect(maker.getByRole('status')).toContainText('Put a worker on the ring first');
    await snap('own');
    await ring.getByRole('button', { name: 'First worker' }).click();
    const add = maker.getByRole('group', { name: 'Add a step' });
    for (const what of ['Add check', 'Add reviewer', 'Add worker', 'Add backlog']) await add.getByRole('button', { name: what }).click();
    await expect(ring.getByRole('listitem')).toHaveCount(5);
    if (process.env.ADE_SHOTS) await page.waitForTimeout(900);
    await snap('built');
    // In a big window the ring grows and a step is still dragged to where the pointer is.
    await zoom(0.6);
    await centred(ring, maker);
    if (process.env.ADE_SHOTS) await page.waitForTimeout(600);
    await snap('built-big');
    const last = await settled(ring.getByRole('button', { name: 'Edit Backlog' }));
    const first = (await ring.getByRole('button', { name: 'Edit Worker', exact: true }).boundingBox())!;
    await page.mouse.move(last.x + last.width / 2, last.y + last.height / 2);
    await page.mouse.down();
    await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2, { steps: 12 });
    await page.mouse.up();
    await expect(ring.getByRole('listitem').first()).toContainText('Backlog');
    await zoom(1);
    // Dragged round the ring, the second worker goes to second place.
    const node = ring.getByRole('button', { name: 'Edit Worker 2' });
    const from = await settled(node);
    const to = (await ring.getByRole('button', { name: 'Edit Worker', exact: true }).boundingBox())!;
    await page.mouse.move(from.x + 26, from.y + 26);
    await page.mouse.down();
    await page.mouse.move(to.x + 26, to.y + 26, { steps: 12 });
    await page.mouse.up();
    await expect(ring.getByRole('listitem').nth(1)).toContainText('Worker 2');
    await maker.getByRole('button', { name: 'Other recipes' }).click();

    // From a recipe.
    await maker.getByRole('button', { name: /^Fix until checks pass/ }).click();
    const dialog = maker;
    await expect(dialog.getByTestId('loop-start')).toBeDisabled();
    await dialog.getByRole('textbox', { name: 'Goal', exact: true }).fill('out.txt says right');
    const worker = dialog.getByTestId('loop-step');
    const check = async () => {
      await ring.getByRole('button', { name: 'Edit Check' }).click();
      return dialog.getByLabel('Command');
    };
    await worker.getByLabel('CLI', { exact: true }).selectOption('fake');
    await worker.getByLabel(/^Instructions/).fill('edit out.txt round one\nsay LEARNED: The check reads the file out.txt in the root folder.');
    await (await check()).fill('node check.js');
    await expect(dialog.getByTestId('loop-plan')).toContainText('At most 10 rounds');
    await dialog.getByLabel('Rounds without progress').fill('2');
    // A small amount stays what was typed, key by key.
    const dollars = dialog.getByLabel('US dollars at most');
    await dollars.pressSequentially('0.05');
    await expect(dollars).toHaveValue('0.05');
    await dollars.fill('');
    await dialog.getByLabel('Command').fill('node check.js && echo hi');
    await expect(dialog.getByRole('status')).toContainText('only a shell understands');
    await dialog.getByLabel('Command').fill('node check.js');
    await snap('dialog');
    // Another page and back: what was written is still there.
    await page.keyboard.press('Control+1');
    await page.keyboard.press('Control+Shift+N');
    await expect(dialog.getByRole('textbox', { name: 'Goal', exact: true })).toHaveValue('out.txt says right');
    await dialog.getByRole('button', { name: 'Save as recipe' }).click();
    await dialog.getByTestId('loop-start').click();
    await expect(dialog).toBeHidden();

    const status = screen.getByTestId('loop-status');
    await expect(screen.getByTestId('loop-track')).toContainText('Worker');
    await expect(screen.getByTestId('loop-track')).toHaveAttribute('data-mode', 'running');
    if (process.env.ADE_SHOTS) await page.waitForTimeout(900);
    await snap('running');
    await expect(status).toContainText('made no progress', { timeout: 60_000 });
    await snap('stuck');
    await zoom(0.6);
    await centred(screen.getByTestId('loop-track'), screen.getByRole('region', { name: 'Fix until checks pass' }));
    if (process.env.ADE_SHOTS) await page.waitForTimeout(600);
    await snap('stuck-big');
    await zoom(1);
    if (process.env.ADE_SHOTS) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(960, 800));
      await page.waitForTimeout(400);
      await snap('narrow');
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1424, 860));
    }
    // Needs you opens the loop.
    await page.keyboard.press('Control+1');
    await page.getByRole('button', { name: /Needs you/ }).first().click();
    await page.getByRole('dialog').getByText(/made no progress/).click();
    await expect(screen).toBeVisible();
    // Typed while paused, then the steps changed: the words are still there.
    await screen.getByTestId('loop-paused').getByRole('textbox').fill('a word');
    await screen.getByRole('button', { name: 'Change the steps' }).click();
    const change = page.getByRole('dialog', { name: 'Change the steps' });
    await change.getByRole('button', { name: 'Add check' }).click();
    await expect(change.getByLabel('Name of step 2')).toBeFocused();
    await snap('change');
    await change.getByRole('button', { name: 'Remove Check 2', exact: true }).click();
    await change.getByRole('button', { name: 'Edit Worker' }).click();
    await change.getByLabel('Name of step 1').fill('Fixer');
    await change.getByRole('button', { name: 'Save steps' }).click();
    await expect(screen.getByTestId('loop-track')).toContainText('Fixer');
    await expect(screen.getByTestId('loop-paused').getByRole('textbox')).toHaveValue('a word');

    const paused = screen.getByTestId('loop-paused');
    await paused.getByRole('textbox').fill('edit out.txt right\nsay LEARNED: Lower case letters matter here.');
    await paused.getByRole('button', { name: 'Resume' }).click();
    await expect(status).toContainText('Done after', { timeout: 60_000 });
    const ledger = screen.getByTestId('loop-ledger');
    await expect(ledger).toContainText('You told this round: edit out.txt right');
    await expect(screen.getByTestId('loop-track')).toHaveAttribute('data-mode', 'done');
    if (process.env.ADE_SHOTS) await page.waitForTimeout(500);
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
    // The saved recipe is offered for the next loop.
    await page.keyboard.press('Control+Shift+N');
    await screen.getByRole('button', { name: 'New loop' }).click();
    await maker.getByRole('button', { name: /^Fix until checks pass Worker/ }).click();
    await expect(dialog.getByRole('textbox', { name: 'Goal', exact: true })).toHaveValue('out.txt says right');
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    removeTemp(root);
  }
});
