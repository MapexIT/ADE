import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { removeTemp } from '../test/cleanup.ts';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

/** The demo repository plus `src/a`, `src/b` and `docs`, committed. */
function territoryRepo(): string {
  const repo = makeRepo();
  for (const dir of [['src', 'a'], ['src', 'b'], ['docs']]) mkdirSync(join(repo, ...dir), { recursive: true });
  writeFileSync(join(repo, 'src', 'a', 'x.ts'), 'export const x = 1;\n');
  writeFileSync(join(repo, 'src', 'a', 'z.ts'), 'export const z = 1;\n');
  writeFileSync(join(repo, 'src', 'b', 'y.ts'), 'export const y = 1;\n// a longer file so b is not the smallest folder\n');
  writeFileSync(join(repo, 'docs', 'guide.md'), '# Guide\n');
  const git = (...args: string[]) => execFileSync('git', args, { windowsHide: true, cwd: repo });
  git('add', '-A');
  git('commit', '-q', '-m', 'territory');
  return repo;
}

async function fillAndStart(page: Page, title: string, prompt: string) {
  await page.getByLabel('What should the agent do?').fill(prompt);
  await page.getByLabel('Title (optional)').fill(title);
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  await expect(page.getByText('Turn 1 · finished')).toBeVisible();
}

async function startSession(page: Page, title: string, prompt: string) {
  await page.keyboard.press('Control+n');
  await fillAndStart(page, title, prompt);
}

/** Opens Territory and the `src` folder; returns the map. */
async function openSrc(page: Page) {
  await page.keyboard.press('Control+Shift+t');
  const root = page.getByRole('treegrid', { name: 'Territory map of the repository' });
  await expect(root).toBeVisible();
  await root.locator('[data-cell="src"]').click();
  const map = page.getByRole('treegrid', { name: 'Territory map of src' });
  await expect(map).toBeVisible();
  return map;
}

test('PL-15: Territory maps who works where, finds contests and fences, forecasts, and follows a turn', async () => {
  const repo = territoryRepo();
  const data = userDataDir();
  const { app, page } = await launch(data);
  try {
    await page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(app, repo);
    await page.keyboard.press('Control+o');
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

    // Empty state: the page through its shortcut, before any session.
    await page.keyboard.press('Control+Shift+t');
    await expect(page.getByRole('heading', { name: 'Territory', level: 1 })).toBeVisible();
    await expect(page.getByTestId('territory-no-agents')).toHaveText('No agents at work. Start a session to see where it works.');

    await startSession(page, 'Kestrel', 'edit src/a/x.ts export const x = 2;');

    // Criterion 5: the forecast for src/b is free; Start session here fences the new session to it.
    await page.keyboard.press('Control+Shift+t');
    const forecast = page.getByTestId('territory-forecast');
    const pattern = forecast.getByLabel('Where would the next session work? Fence patterns, separated by commas.');
    await pattern.fill('src/b');
    await expect(forecast.getByRole('status')).toHaveText('Free ground');
    await forecast.getByRole('button', { name: 'Start session here' }).click();
    await expect(page.getByLabel('Fence (CN-10)')).toHaveValue('src/b');
    await fillAndStart(page, 'Heron', 'edit src/b/y.ts export const y = 2;\nblindread README.md');

    // Criterion 1: each mark only in its own cell.
    let map = await openSrc(page);
    const cellA = map.locator('[data-cell="src/a"]');
    const cellB = map.locator('[data-cell="src/b"]');
    await expect(cellA.getByTestId('session-mark')).toHaveCount(1);
    await expect(cellB.getByTestId('session-mark')).toHaveCount(1);
    await expect(cellA).toHaveAttribute('aria-label', /Changed by 1 session \(\+1 −1\)/);
    await page.getByRole('tab', { name: 'Table' }).click();
    const table = page.getByTestId('territory-table');
    await expect(table.locator('[data-cell="src/a"]')).toContainText('Kestrel');
    await expect(table.locator('[data-cell="src/a"]')).not.toContainText('Heron');
    await expect(table.locator('[data-cell="src/b"]')).toContainText('Heron');
    await expect(table.locator('[data-cell="src/b"]')).not.toContainText('Kestrel');
    await page.getByRole('tab', { name: 'Map' }).click();

    // Criterion 2: a third session in src/a contests it.
    await startSession(page, 'Wren', 'edit src/a/z.ts export const z = 2;');
    map = await openSrc(page);
    await expect(map.locator('[data-cell="src/a"]')).toContainText('Contested: 2 sessions');
    await expect(map.locator('[data-cell="src/a"]')).toHaveAttribute('aria-label', /Contested: 2 sessions/);
    await expect(map.locator('[data-cell="src/a"]').getByTestId('session-mark')).toHaveCount(2);

    // Criterion 3: the fence on src/b is an outline and is in the side panel.
    await expect(map.locator('[data-cell="src/b"]').getByTestId('territory-fence')).toBeVisible();
    await map.locator('[data-cell="src/b"]').click();
    const panel = page.getByTestId('territory-panel');
    await expect(panel).toContainText('Fenced here: src/b');
    await expect(panel).toContainText('Changing 1 file (+1 −2)');
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/territory-map.png` });

    // Keyboard: the tree grid moves with the arrows, largest cell first (b holds more bytes than a).
    await map.locator('[data-cell="src/b"]').focus();
    await page.keyboard.press('ArrowDown');
    await expect(map.locator('[data-cell="src/a"]')).toBeFocused();
    await expect(panel).toContainText('Contested: 2 sessions');

    // Criterion 4: the forecast lists both sessions in src/a, and docs is free ground.
    await pattern.fill('src/a/**');
    const hits = forecast.getByRole('list', { name: 'What this ground meets' });
    await expect(hits.getByRole('listitem')).toHaveCount(2);
    await expect(hits).toContainText('Kestrel');
    await expect(hits).toContainText('Wren');
    await expect(hits).not.toContainText('Heron');
    await pattern.fill('docs/**');
    await expect(forecast.getByRole('status')).toHaveText('Free ground');

    // Criterion 6: the table shows the same cells, in the same order, with the same state.
    const mapCells = await map.getByTestId('territory-cell').evaluateAll((els) => els.map((e) => e.getAttribute('data-cell')));
    await page.getByRole('tab', { name: 'Table' }).click();
    const rowCells = await table.getByTestId('territory-row').evaluateAll((els) => els.map((e) => e.getAttribute('data-cell')));
    expect(rowCells).toEqual(mapCells);
    await expect(table.locator('[data-cell="src/a"]')).toContainText('Contested: 2 sessions');
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/territory-table.png` });
    await page.getByRole('tab', { name: 'Map' }).click();

    // Criterion 7: a turn sent from the peek updates the map without leaving the page.
    await map.locator('[data-cell="src/a"]').click();
    await panel.locator('li').filter({ hasText: 'Kestrel' }).getByRole('button', { name: 'Peek' }).click();
    const peek = page.getByRole('complementary', { name: 'Peek: Kestrel' });
    const message = peek.getByLabel('Message Fake agent');
    await message.fill('edit docs/guide.md # Guide 2');
    await message.press('Enter');
    await expect(message).toHaveValue('');
    await page.keyboard.press('Escape');
    await page.getByRole('navigation', { name: 'Folder path' }).getByRole('button', { name: 'Repository' }).click();
    const root = page.getByRole('treegrid', { name: 'Territory map of the repository' });
    await expect(root.locator('[data-cell="docs"]')).toHaveAttribute('aria-label', /Changed by 1 session/, { timeout: 20_000 });
    await expect(page.getByRole('heading', { name: 'Territory', level: 1 })).toBeVisible();
  } finally {
    await app.close();
    removeTemp(dirname(repo));
    removeTemp(data);
  }
});
