import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { removeTemp } from '../test/cleanup.ts';
import { launch, makeRepo, stubDirectoryPicker, userDataDir, openPage } from './helpers.ts';

async function startSession(page: Page, title: string, prompt: string) {
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill(prompt);
  await page.getByLabel('Title (optional)').fill(title);
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  await expect(page.getByText('Turn 1 · finished')).toBeVisible();
}

/**
 * CN-11 gate. Runs against the production build; with ADE_E2E_DEV_URL set (a plain Vite server for the renderer, see
 * docs/DECISIONS.md) the same steps run against the development renderer, StrictMode included.
 */
test('CN-11: measure, slim with setup before the next prompt, a port from another worktree, remove a landed worktree', async () => {
  const repo = makeRepo();
  const root = dirname(repo);
  const node = process.execPath.replace(/\\/g, '/');
  writeFileSync(join(repo, '.gitignore'), 'node_modules/\n');
  mkdirSync(join(repo, '.ade'));
  writeFileSync(join(repo, '.ade', 'workspace.yaml'), `setup:\n  - ["${node}", "-e", "const f = require('fs'); f.mkdirSync('node_modules', { recursive: true }); f.appendFileSync('node_modules/setup-ran.txt', 'x')"]\n`);
  execFileSync('git', ['add', '-A'], { windowsHide: true, cwd: repo });
  execFileSync('git', ['commit', '-q', '-m', 'setup'], { windowsHide: true, cwd: repo });
  const probe = join(root, 'probe.json');
  writeFileSync(probe, JSON.stringify({ processes: [], ports: [] }));
  const data = userDataDir();
  const dev = process.env.ADE_E2E_DEV_URL;
  const { app, page } = await launch(data, { ADE_FAKE_PROBE: probe, ...(dev ? { ELECTRON_RENDERER_URL: dev } : {}) });
  try {
    await page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(app, repo);
    await page.keyboard.press('Control+o');
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

    await startSession(page, 'Fix login', 'say ready');
    await startSession(page, 'Add export', 'edit export.txt rows\ncmd curl http://localhost:3000/health');

    const wsFolder = join(data, 'worktrees', readdirSync(join(data, 'worktrees')).find((n) => n.startsWith('demo-repo'))!);
    const folderOf = (prefix: string) => join(wsFolder, readdirSync(wsFolder).find((n) => n.startsWith(prefix))!);
    const fixLogin = folderOf('fix-login-');
    const addExport = folderOf('add-export-');
    mkdirSync(join(fixLogin, 'node_modules', 'pkg'), { recursive: true });
    for (let i = 0; i < 3; i++) writeFileSync(join(fixLogin, 'node_modules', 'pkg', `f${i}.bin`), Buffer.alloc(600 * 1024, 1));

    // The page opens with Ctrl Shift D and from the top bar's More menu; while it is open it is a tab too.
    const nav = page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /^Worktrees/ });
    await page.keyboard.press('Control+Shift+D');
    await expect(nav).toHaveAttribute('aria-current', 'page');
    await expect(nav).toHaveAttribute('aria-keyshortcuts', 'Control+Shift+D');
    await page.keyboard.press('Control+1');
    await expect(nav).toHaveCount(0);
    await openPage(page, /^Worktrees/);
    await expect(nav).toHaveAttribute('aria-current', 'page');
    const screen = page.getByRole('main', { name: 'Worktrees' });
    const table = screen.getByRole('table', { name: 'Worktrees of this workspace' });
    await expect(table.getByRole('row')).toHaveCount(4);
    const rowOf = (title: string) => table.getByRole('row').filter({ has: page.getByRole('button', { name: new RegExp(`^${title}`) }) });
    await expect(rowOf('Your checkout')).toContainText('Never removed');
    await expect(rowOf('Add export')).toContainText('Only here: 1 uncommitted file');
    await expect(rowOf('Fix login')).toContainText('Not measured');

    // Measure all: the ignored folder is what can be rebuilt.
    await screen.getByRole('button', { name: 'Measure all' }).click();
    await expect(rowOf('Fix login')).toContainText('1.8 MB can be rebuilt');
    await expect(screen.getByTestId('worktrees-totals')).toContainText('2 worktrees');
    await rowOf('Fix login').getByRole('button', { name: /^Fix login/ }).click();
    await expect(screen.getByRole('region', { name: 'Folders' })).toContainText('node_modules');

    // Slim: a preview, one confirmation; the folder goes, the tracked files stay.
    await rowOf('Fix login').getByRole('button', { name: 'Slim Fix login' }).click();
    const slim = page.getByRole('dialog', { name: 'Slim Fix login?' });
    await expect(slim).toContainText('node_modules');
    await expect(slim).toContainText('Total: 1.8 MB');
    await slim.getByRole('button', { name: 'Delete 1.8 MB' }).click();
    await expect(slim).toBeHidden();
    await expect.poll(() => existsSync(join(fixLogin, 'node_modules'))).toBe(false);
    expect(readFileSync(join(fixLogin, 'README.md'), 'utf8')).toMatch(/^# Demo/);
    await expect(rowOf('Fix login')).toContainText('Setup runs before the next prompt');

    // The next prompt runs the workspace setup first, which brings back what it makes.
    await rowOf('Fix login').getByRole('button', { name: 'More for Fix login' }).click();
    await page.getByRole('menuitem', { name: 'Open in Sessions' }).click();
    await expect(page.getByRole('heading', { name: 'Fix login' })).toBeVisible();
    await page.getByLabel('Message Fake agent').fill('say Again.');
    await page.getByRole('button', { name: /^Send to (?!agent$)/ }).click();
    // PL-11: just switched to this session, so the composer may ask once more.
    const confirmSend = page.getByRole('button', { name: /^Confirm send to/ });
    if (await confirmSend.isVisible().catch(() => false)) await confirmSend.click();
    await expect(page.getByText('Again.', { exact: true })).toBeVisible();
    await expect(page.getByText('This worktree was slimmed, so the workspace setup runs before the next prompt.')).toBeVisible();
    expect(readFileSync(join(fixLogin, 'node_modules', 'setup-ran.txt'), 'utf8')).toBe('x');

    // A dev server from Fix login holds port 3000; Add export called it. The page says so and drafts a message.
    writeFileSync(
      probe,
      JSON.stringify({
        processes: [{ pid: 4242, parentPid: 1, name: 'node', exe: null, commandLine: `node ${join(fixLogin, 'server.js')} --port 3000`, cwd: null, memoryBytes: 52_428_800, startedAt: Date.now() - 2 * 3_600_000 }],
        ports: [{ port: 3000, pid: 4242, address: '127.0.0.1:3000' }],
      }),
    );
    await page.keyboard.press('Control+Shift+D');
    await screen.getByRole('button', { name: 'Refresh' }).click();
    await expect(rowOf('Fix login').getByLabel('Port 3000')).toBeVisible();
    await expect(rowOf('Fix login')).toContainText('1 process');
    await expect(nav).toHaveAccessibleName(/needs attention: Port 3000 answers from another worktree/);
    await rowOf('Add export').getByRole('button', { name: /^Add export/ }).click();
    const ports = screen.getByRole('region', { name: 'Ports' });
    await expect(ports).toContainText('Answers from another worktree');
    await expect(ports).toContainText('Port 3000 answers from Fix login (node, started 2 h ago). Add export called it once since.');
    await ports.getByRole('button', { name: 'Tell the agent' }).click();
    await expect(page.getByLabel('Message Fake agent')).toHaveValue(/Port 3000 on this machine is held by a process \(node, pid 4242\)/);
    await expect(page.getByText('Turn 2 · finished')).toBeHidden();

    // Land Add export, then remove its worktree: the history stays in the Sessions list.
    await page.getByLabel('Message Fake agent').fill('');
    await page.keyboard.press('Control+2');
    await page.getByRole('button', { name: 'Apply to my checkout' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Apply to my checkout' }).click();
    await expect.poll(() => existsSync(join(repo, 'export.txt'))).toBe(true);
    await page.keyboard.press('Control+Shift+D');
    await expect(rowOf('Add export')).toContainText(/Landed today/);
    await expect(rowOf('Add export')).toContainText('Nothing to lose');
    await rowOf('Add export').getByRole('button', { name: 'Remove Add export' }).click();
    const remove = page.getByRole('dialog', { name: 'Remove this worktree?' });
    await expect(remove).toContainText('Nothing is lost');
    await remove.getByRole('button', { name: 'Remove worktree' }).click();
    await expect(remove).toBeHidden();
    await expect.poll(() => existsSync(addExport)).toBe(false);
    await expect(rowOf('Add export')).toHaveCount(0);
    await page.keyboard.press('Control+1');
    await expect(page.getByRole('button', { name: /Add export/ }).first()).toBeVisible();
  } finally {
    await app.close();
    removeTemp(root);
    removeTemp(data);
  }
});
