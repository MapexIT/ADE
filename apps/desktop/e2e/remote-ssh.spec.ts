import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launch, makeRepo, openPage, userDataDir } from './helpers.ts';

/**
 * HI-17 gate: add a remote workspace and run a session in it. ADE_REMOTE_TEST_HOME makes this machine stand in for the
 * remote one (ADE's helper runs with Electron's Node instead of over ssh; only with the fake agent), so the whole path
 * runs: connection test, remote worktree, agent, review and landing.
 */
test('HI-17: add a remote workspace, run a session there, land a file into the remote checkout', async () => {
  const repo = makeRepo();
  const remoteHome = mkdtempSync(join(tmpdir(), 'ade-e2e-remote-home-'));
  // Codex is installed there under its own name, as npm installs it; nothing else is.
  mkdirSync(join(remoteHome, 'bin'));
  const codex = join(remoteHome, 'bin', process.platform === 'win32' ? 'codex.cmd' : 'codex');
  writeFileSync(codex, process.platform === 'win32' ? '@echo codex-cli 0.170.0\r\n' : '#!/bin/sh\necho codex-cli 0.170.0\n');
  chmodSync(codex, 0o755);
  const { app, page } = await launch(userDataDir(), { ADE_REMOTE_TEST_HOME: remoteHome });
  await page.getByRole('button', { name: 'Done' }).click();

  await page.getByRole('button', { name: 'Switch workspace' }).click();
  await page.getByRole('menuitem', { name: 'Add remote workspace…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add remote workspace' });
  await dialog.getByLabel('Host').fill('devbox');
  await dialog.getByLabel('Repository folder on the remote computer').fill(repo);
  await dialog.getByRole('button', { name: 'Test connection' }).click();
  const checks = dialog.getByRole('region', { name: 'Connection test' });
  await expect(checks).toContainText('Connected to devbox');
  await expect(checks).toContainText(`Codex (${codex})`);
  await expect(checks).toContainText('Ready to add.');
  await expect(checks).toContainText(/Folder: Passed. .*is a Git repository/);
  await dialog.getByRole('button', { name: 'Add workspace' }).click();
  await expect(dialog).toBeHidden();
  const switcher = page.getByRole('button', { name: 'Switch workspace' });
  await expect(switcher).toContainText('demo-repo');
  await expect(switcher).toContainText('on devbox');

  // The CLIs page and the agent picker show that machine's CLIs, not this computer's.
  await openPage(page, /^CLIs/);
  const there = page.getByRole('region', { name: 'Coding CLIs on devbox' });
  await expect(there.getByTestId('remote-cli-codex')).toContainText('Installed');
  await expect(there.getByTestId('remote-cli-codex')).toContainText(codex);
  await expect(there.getByTestId('remote-cli-claude-code')).toContainText('claude was not found there');
  await page.screenshot({ path: join(process.env.ADE_REMOTE_SHOTS ?? tmpdir(), 'ade-remote-clis.png') });

  // The new session says the truth about the sandbox on the remote computer.
  await page.keyboard.press('Control+n');
  await expect(page.getByText('Not available for remote workspaces: the session runs on devbox, not sandboxed.')).toBeVisible();
  await expect(page.getByRole('radio', { name: /^Codex/ })).toBeEnabled();
  await expect(page.getByRole('radio', { name: /^Claude Code/ })).toBeDisabled();
  await page.getByLabel('What should the agent do?').fill('edit one.txt first');
  await page.getByLabel('Title (optional)').fill('Remote edit');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'Remote edit' })).toBeVisible();
  await expect(page.getByText('Turn 1 · finished')).toBeVisible({ timeout: 30_000 });
  // The session says it is a remote workspace's and that its machine is connected.
  await expect(page.getByTestId('session-remote')).toHaveText('Remote · devbox · Connected');
  await expect(page.getByRole('complementary', { name: 'Sessions' }).getByText(/Remote · devbox · Connected/).first()).toBeVisible();
  await page.screenshot({ path: process.env.ADE_REMOTE_SHOTS ? join(process.env.ADE_REMOTE_SHOTS, 'remote-session.png') : join(tmpdir(), 'ade-remote-session.png') });

  // Review and land: the file goes into the checkout on the remote computer, only on this explicit action.
  await page.keyboard.press('Control+2');
  const files = page.getByRole('complementary', { name: 'Changed files' });
  await expect(files.getByRole('button', { name: 'one.txt' })).toBeVisible();
  expect(existsSync(join(repo, 'one.txt'))).toBe(false);
  await page.getByRole('button', { name: 'Apply to my checkout' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Apply to my checkout' }).click();
  await expect.poll(() => existsSync(join(repo, 'one.txt')) && readFileSync(join(repo, 'one.txt'), 'utf8')).toBe('first');
  // The worktree lived in the remote computer's home folder.
  expect(existsSync(join(remoteHome, '.ade-remote', 'worktrees'))).toBe(true);

  // A page that does not run on a remote workspace yet says so in words.
  await openPage(page, /^Worktrees/);
  await expect(page.getByText('The Worktrees page: not available for remote workspaces')).toBeVisible();
  await app.close();
});
