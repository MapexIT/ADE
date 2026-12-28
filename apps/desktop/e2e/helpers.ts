import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, type ElectronApplication, type Page } from '@playwright/test';

export function makeRepo(name = 'demo-repo'): string {
  const root = mkdtempSync(join(tmpdir(), 'ade-e2e-'));
  const repo = join(root, name);
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', args, { windowsHide: true, cwd: repo });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'E2E');
  git('config', 'user.email', 'e2e@example.invalid');
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'node -e "process.exit(1)"' } }, null, 2));
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  return repo;
}

export async function launch(userData: string, env: Record<string, string> = {}): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: [resolve(__dirname, '../out/main/index.js')],
    env: {
      ...process.env,
      ADE_USER_DATA_DIR: userData,
      ADE_ENABLE_FAKE_AGENT: '1',
      ADE_FAKE_CHUNK_DELAY_MS: '0',
      // Off screen, never focused, no tray icon or notifications, so a run does not disturb the desktop.
      // ADE_E2E_VISIBLE=1 shows the windows, to watch a test.
      ADE_E2E_QUIET: process.env.ADE_E2E_VISIBLE === '1' ? '0' : '1',
      ...env,
    },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  return { app, page };
}

export async function stubDirectoryPicker(app: ElectronApplication, path: string) {
  await app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as typeof dialog.showOpenDialog;
  }, path);
}

export const userDataDir = () => mkdtempSync(join(tmpdir(), 'ade-e2e-data-'));

/**
 * Opens a page from the top bar: its tab when it has one (the core pages, and the open page), otherwise its entry in
 * the More menu.
 */
export async function openPage(page: Page, name: string | RegExp) {
  const nav = page.getByRole('navigation', { name: 'Main' });
  // While a dialog is open or closing, the bar cannot be reached and no tab would be found.
  await expect(nav.getByRole('button', { name: /^More pages/ })).toBeVisible();
  const exact = typeof name === 'string';
  const tab = nav.getByRole('button', { name, exact });
  if (await tab.count()) return tab.click();
  await nav.getByRole('button', { name: /^More pages/ }).click();
  await page.getByRole('menuitem', { name, exact }).click();
}

/** The window counts as not focused, as when the user looks elsewhere: a finished turn on screen is then told. */
export async function lookAway(page: Page): Promise<void> {
  await page.evaluate(() => {
    Object.defineProperty(document, 'hasFocus', { value: () => false, configurable: true });
    window.dispatchEvent(new Event('blur'));
  });
}
