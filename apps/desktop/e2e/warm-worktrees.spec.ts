import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { removeTemp } from '../test/cleanup.ts';
import { launch, makeRepo, openPage, stubDirectoryPicker, userDataDir } from './helpers.ts';

type PowerHook = { source: { setBattery(on: boolean): void } };
const setBattery = (app: ElectronApplication, on: boolean) =>
  app.evaluate((_electron, value) => (globalThis as unknown as { __adePowerTest: PowerHook }).__adePowerTest.source.setBattery(value), on);

/**
 * CN-14 gate: a spare worktree is made with the workspace setup, a session starts from it with the setup reused and
 * the copy list copied at claim time, the spare is refilled, nothing is made on battery, and Remove deletes a spare.
 */
test('CN-14: warm worktrees', async () => {
  const repo = makeRepo();
  const node = process.execPath.replace(/\\/g, '/');
  writeFileSync(join(repo, '.gitignore'), 'node_modules/\n.env\n');
  mkdirSync(join(repo, '.ade'));
  writeFileSync(
    join(repo, '.ade', 'workspace.yaml'),
    `setup:\n  - ["${node}", "-e", "const f = require('fs'); f.mkdirSync('node_modules', { recursive: true }); f.writeFileSync('node_modules/stamp', process.cwd())"]\ncopy:\n  - .env\n`,
  );
  execFileSync('git', ['add', '-A'], { windowsHide: true, cwd: repo });
  execFileSync('git', ['commit', '-q', '-m', 'setup'], { windowsHide: true, cwd: repo });
  writeFileSync(join(repo, '.env'), 'TOKEN=local\n');
  const data = userDataDir();
  const { app, page } = await launch(data, { ADE_POWER_TEST: '1' });
  try {
    await page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(app, repo);
    await page.keyboard.press('Control+o');
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

    await openPage(page, /^Worktrees/);
    const screen = page.getByRole('main', { name: 'Worktrees' });
    const warm = screen.getByTestId('warm-worktrees');
    await expect(warm.getByRole('heading', { name: 'Warm worktrees' })).toBeVisible();
    await expect(warm.getByLabel('Spare worktrees')).toHaveValue('0');
    await warm.getByLabel('Spare worktrees').selectOption('1');
    const spares = warm.getByTestId('warm-spare');
    await expect(spares).toHaveCount(1);
    await expect(spares.first()).toContainText('Setup matches the checkout', { timeout: 30_000 });
    const sparePath = (await spares.first().locator('.font-mono').textContent())!.trim();
    expect(existsSync(join(sparePath, 'node_modules', 'stamp'))).toBe(true);
    expect(existsSync(join(sparePath, '.env'))).toBe(false);
    // A spare is not a session: the table still has only the checkout.
    await expect(screen.getByRole('table', { name: 'Worktrees of this workspace' }).getByRole('row')).toHaveCount(2);

    // A new session starts from it: setup reused, .env copied in.
    await page.keyboard.press('Control+n');
    await page.getByLabel('What should the agent do?').fill('say ready');
    await page.getByLabel('Title (optional)').fill('Warm start');
    await page.getByRole('radio', { name: /Fake agent/ }).check();
    await page.getByRole('button', { name: 'Start session' }).click();
    await expect(page.getByRole('heading', { name: 'Warm start' })).toBeVisible();
    await expect(page.getByText('Turn 1 · finished')).toBeVisible();
    await expect(page.getByText('Started from a warm worktree, setup reused.').first()).toBeVisible();
    const wsFolder = join(data, 'worktrees', readdirSync(join(data, 'worktrees')).find((n) => n.startsWith('demo-repo'))!);
    const worktree = join(wsFolder, readdirSync(wsFolder).find((n) => n.startsWith('warm-start-'))!);
    expect(readFileSync(join(worktree, 'node_modules', 'stamp'), 'utf8')).toBe(sparePath);
    expect(readFileSync(join(worktree, '.env'), 'utf8')).toBe('TOKEN=local\n');

    // The spare is refilled once the agent is no longer working.
    await openPage(page, /^Worktrees/);
    await expect(spares).toHaveCount(1);
    await expect(spares.first()).toContainText('Setup matches the checkout', { timeout: 30_000 });
    expect((await spares.first().locator('.font-mono').textContent())!.trim()).not.toBe(sparePath);

    // On battery nothing is made, and the page says so; Remove deletes the spare.
    await setBattery(app, true);
    const second = (await spares.first().locator('.font-mono').textContent())!.trim();
    await spares.first().getByRole('button', { name: /^Remove spare worktree/ }).click();
    await expect(spares).toHaveCount(0);
    await expect(warm.getByTestId('warm-note')).toContainText('on battery');
    expect(existsSync(second)).toBe(false);
    await setBattery(app, false);
    await expect(spares).toHaveCount(1, { timeout: 30_000 });

    // None: every spare goes.
    await warm.getByLabel('Spare worktrees').selectOption('0');
    await expect(spares).toHaveCount(0);
  } finally {
    await app.close();
    removeTemp(dirname(repo));
    removeTemp(data);
  }
});
