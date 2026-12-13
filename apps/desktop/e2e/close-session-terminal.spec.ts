import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

/** Pids of `node` processes whose command line contains `marker` (read from the OS, not from ADE). */
function nodePidsWith(marker: string): number[] {
  if (process.platform === 'win32') {
    const out = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', `Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -like '*${marker}*' } | ForEach-Object { $_.ProcessId }`],
      { encoding: 'utf8', windowsHide: true },
    );
    return out.split(/\s+/).filter(Boolean).map(Number);
  }
  const pids: number[] = [];
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const args = readFileSync(join('/proc', name, 'cmdline'), 'utf8').split('\0');
      if (/(^|\/)node$/.test(args[0] ?? '') && args.includes(marker)) pids.push(Number(name));
    } catch {
      // gone meanwhile
    }
  }
  return pids;
}

test('TM-06: a session with a terminal running a program in its worktree closes as Discarded, and the program ends', async () => {
  const repo = makeRepo();
  const marker = `ade-e2e-terminal-${Date.now()}`;
  const { app, page } = await launch(userDataDir());
  try {
    await page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(app, repo);
    await page.keyboard.press('Control+o');
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

    await page.keyboard.press('Control+n');
    await page.getByLabel('What should the agent do?').fill('edit notes.txt hello\nhang');
    await page.getByLabel('Title (optional)').fill('Terminal task');
    await page.getByRole('radio', { name: /Fake agent/ }).check();
    await page.getByRole('button', { name: 'Start session' }).click();
    await expect(page.getByRole('region', { name: 'Working' }).getByText('Terminal task')).toBeVisible();

    // A plain terminal in the session's worktree runs a long node program (the shell's folder locks the worktree on Windows).
    await page.keyboard.press('Control+5');
    await page.getByRole('button', { name: 'New terminal' }).first().click();
    await page.getByRole('menuitem', { name: /^Plain · / }).first().click();
    await expect(page.locator('.xterm').last()).toBeVisible();
    await page.waitForTimeout(2500);
    await page.locator('.xterm').last().click();
    await page.keyboard.type(`node -e "setInterval(() => {}, 1000)" ${marker}`);
    await page.keyboard.press('Enter');
    await expect.poll(() => nodePidsWith(marker).length, { timeout: 30_000 }).toBe(1);

    await page.keyboard.press('Control+1');
    const working = page.getByRole('region', { name: 'Working' });
    await working.getByRole('button', { name: /^Close session .*Terminal task/ }).click();
    await working.getByRole('button', { name: /^Confirm closing session .*Terminal task/ }).click();

    await expect(page.getByText(/Closed .*Terminal task\. Its changes are kept as a patch for 30 days\./)).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: /Done · show 1/ }).click();
    await expect(page.getByRole('region', { name: 'Done' }).getByText('Terminal task')).toBeVisible();
    await expect(page.getByText('Stopped to close the session')).toHaveCount(0);
    await expect.poll(() => nodePidsWith(marker).length, { timeout: 15_000 }).toBe(0);

    // The ended session's terminal has left the list.
    await page.keyboard.press('Control+5');
    await expect(page.getByText('No terminal open')).toBeVisible();
  } finally {
    for (const pid of nodePidsWith(marker)) {
      try {
        process.kill(pid);
      } catch {
        // already gone
      }
    }
    await app.close();
  }
});
