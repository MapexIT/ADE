import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

const shot = async (page: Page, name: string) => {
  if (process.env.ADE_SHOTS) await page.screenshot({ path: `${process.env.ADE_SHOTS}/${name}.png` });
};
const resize = (app: ElectronApplication, width: number, height: number) =>
  app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]!.setSize(w!, h!), [width, height]);

async function openGit(repo: string) {
  const { app, page } = await launch(userDataDir());
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  await page.keyboard.press('Control+9');
  const git = page.getByRole('main', { name: 'Git' });
  await expect(git.getByTestId('git-loading')).toHaveCount(0);
  return { app, page, git, errors };
}

test('HI-18: branches, staging, commits, conflicts, stashes, worktrees and undo, all from the Git page', async () => {
  test.setTimeout(240_000);
  const repo = makeRepo();
  const run = (...args: string[]) => execFileSync('git', args, { windowsHide: true, cwd: repo, encoding: 'utf8' }).trim();
  run('config', 'core.autocrlf', 'false');
  const remote = join(dirname(repo), 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote], { windowsHide: true });
  writeFileSync(join(repo, 'list.txt'), 'one\ntwo\nthree\n');
  run('add', '-A');
  run('commit', '-q', '-m', 'Add the list');

  const { app, page, git, errors } = await openGit(repo);
  const last = git.getByLabel('Last action', { exact: true });
  const tools = git.getByRole('toolbar', { name: 'Git actions' });
  const dialog = page.getByRole('dialog');
  const menu = async (name: string | RegExp, item: string | RegExp) => {
    await git.getByRole('button', { name, exact: typeof name === 'string' }).first().click();
    await page.getByRole('menuitem', { name: item }).click();
  };

  // A branch of its own, made and switched to.
  await tools.getByRole('button', { name: 'Branch', exact: true }).click();
  await dialog.getByLabel('Name').fill('feature/list');
  await page.keyboard.press('Enter');
  await expect(last).toContainText('Created feature/list and switched to it.');
  await expect(tools.getByLabel('Current branch')).toContainText('feature/list');

  // Stage one line of two, commit it, and the other stays.
  writeFileSync(join(repo, 'list.txt'), 'ONE\ntwo\nthree\nfour\n');
  writeFileSync(join(repo, 'new file.txt'), 'new\n');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await git.getByRole('button', { name: /^Uncommitted changes/ }).click();
  const changes = git.getByRole('region', { name: 'Changes', exact: true });
  await expect(changes.getByRole('list', { name: 'Not staged' })).toContainText('new file.txt');
  await changes.getByRole('button', { name: /list\.txt changed/ }).click();
  await changes.getByRole('checkbox', { name: /^Added line 4: four/ }).check();
  await shot(page, 'git-changes');
  await changes.getByRole('button', { name: 'Stage chosen lines' }).click();
  await expect(changes.getByRole('list', { name: 'Staged', exact: true })).toContainText('list.txt');
  expect(run('show', ':list.txt')).toBe('one\ntwo\nthree\nfour');
  await changes.getByRole('textbox', { name: 'Commit message' }).fill('Add four');
  await changes.getByRole('button', { name: 'Commit 1 file' }).click();
  await expect(last).toContainText('Committed as');
  expect(run('log', '-1', '--format=%s')).toBe('Add four');
  await expect(changes.getByRole('list', { name: 'Not staged' })).toContainText('list.txt');

  // Stash the rest, new file included, then pop it, then throw it away and undo that.
  await tools.getByRole('button', { name: 'Stash', exact: true }).click();
  await dialog.getByLabel('Name (optional)').fill('the rest');
  await dialog.getByRole('button', { name: 'Stash' }).click();
  await expect(last).toContainText('Stashed your changes.');
  expect(run('status', '--porcelain')).toBe('');
  await menu(/^Actions for On feature\/list: the rest/, /^Apply and remove/);
  await expect(last).toContainText('Applied the stash and removed it');
  expect(existsSync(join(repo, 'new file.txt'))).toBe(true);
  await changes.getByRole('button', { name: 'Discard all…' }).click();
  await dialog.getByRole('button', { name: 'Discard' }).click();
  await expect(last).toContainText('Discarded the changes in 2 files.');
  expect(existsSync(join(repo, 'new file.txt'))).toBe(false);
  await last.getByRole('button', { name: 'Undo' }).click();
  await expect(last).toContainText('Undone');
  expect(readFileSync(join(repo, 'list.txt'), 'utf8')).toBe('ONE\ntwo\nthree\nfour\n');
  run('add', '-A');
  run('commit', '-q', '-m', 'Shout');

  // Another branch changed the same line: the dialog says so before anything happens, and the conflict is resolved here.
  run('switch', '-q', 'main');
  writeFileSync(join(repo, 'list.txt'), 'first\ntwo\nthree\n');
  run('commit', '-q', '-am', 'Name the first');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(tools.getByLabel('Current branch')).toContainText('main');
  await menu('Actions for feature/list', /^Merge into main/);
  await expect(dialog.getByRole('region', { name: 'What will happen' })).toContainText('1 file will conflict');
  await shot(page, 'git-merge');
  await dialog.getByRole('button', { name: 'Merge' }).click();
  const progress = git.getByRole('region', { name: 'In progress' });
  await expect(progress).toContainText('Merging');
  await expect(changes.getByRole('list', { name: 'Conflicts' })).toContainText('list.txt');
  await shot(page, 'git-conflict');
  await changes.getByRole('button', { name: 'Use the other branch’s version' }).click();
  await progress.getByRole('button', { name: 'Continue' }).click();
  await expect(last).toContainText('Finished the merge.');
  expect(readFileSync(join(repo, 'list.txt'), 'utf8')).toBe('ONE\ntwo\nthree\nfour\n');
  await tools.getByRole('button', { name: 'Undo the last Git action' }).click();
  await expect(last).toContainText('Undone: Merge feature/list.');
  expect(run('log', '-1', '--format=%s')).toBe('Name the first');

  // A worktree for the branch, and the page works inside it.
  await menu('Actions for feature/list', /^Check out in a new worktree/);
  await dialog.getByRole('button', { name: 'Create worktree' }).click();
  await expect(last).toContainText('Added a worktree');
  await menu('Actions for demo-repo-feature-list', /^Work here/);
  await expect(tools.getByRole('button', { name: /^Working in demo-repo-feature-list/ })).toBeVisible();
  await expect(tools.getByLabel('Current branch')).toContainText('feature/list');

  // Rewrite its two commits into one.
  const graph = git.getByRole('listbox', { name: 'Commit graph' });
  await graph.getByRole('option', { name: /^Add four/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Edit commits from here/ }).click();
  await dialog.getByLabel('What to do with Shout').selectOption('squash');
  await dialog.getByLabel('Message for Shout').fill('Change the list');
  await shot(page, 'git-edit-commits');
  await dialog.getByRole('button', { name: 'Rewrite 2 commits' }).click();
  await expect(last).toContainText('Rewrote the commits.');
  expect(run('log', '--format=%s', 'feature/list', '-2').split('\n')).toEqual(['Change the list', 'Add the list']);

  // A remote, a first push, and a tag.
  await git.getByRole('button', { name: 'Add a remote' }).click();
  await dialog.getByLabel('Address').fill(remote);
  await dialog.getByRole('button', { name: 'Add remote' }).click();
  await expect(last).toContainText('Added origin.');
  await tools.getByRole('button', { name: 'Push', exact: true }).click();
  await dialog.getByRole('button', { name: 'Push' }).click();
  await expect(last).toContainText('Pushed feature/list to origin.');
  await expect(git.getByRole('list', { name: 'Branches on origin' })).toContainText('feature/list');

  // Anything else goes through the command box; what Git printed is shown.
  await tools.getByRole('button', { name: 'Tools' }).click();
  await page.getByRole('menuitem', { name: /^Run a Git command/ }).click();
  await dialog.getByLabel('Git command').fill('log -1 --format=%s');
  await dialog.getByRole('button', { name: 'Run' }).click();
  await expect(dialog.getByLabel('Output')).toContainText('Change the list');
  await dialog.getByRole('button', { name: 'Close' }).click();

  expect(errors).toEqual([]);
  await resize(app, 1440, 900);
  await shot(page, 'git-1440');
  await app.close();
});

test('HI-12: clicking a commit shows it beside the graph at every window size, and a commit that cannot be read says so', async () => {
  const repo = makeRepo();
  for (const n of [1, 2, 3]) {
    writeFileSync(join(repo, `file-${n}.txt`), `${n}\n`);
    execFileSync('git', ['add', '-A'], { windowsHide: true, cwd: repo });
    execFileSync('git', ['commit', '-q', '-m', `Commit ${n}\n\nWhy ${n}.`], { windowsHide: true, cwd: repo });
  }
  const { app, page, git, errors } = await openGit(repo);
  const graph = git.getByRole('listbox', { name: 'Commit graph' });
  const details = git.getByRole('region', { name: 'Commit details' });
  for (const [i, width] of [1440, 1100, 960].entries()) {
    await resize(app, width, 720);
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(width);
    const height = await page.evaluate(() => innerHeight);
    await graph.getByRole('option', { name: new RegExp(`^Commit ${i + 1},`) }).click();
    await expect(details.getByRole('heading', { name: `Commit ${i + 1}` })).toBeVisible();
    await expect(details).toContainText(`Why ${i + 1}.`);
    await expect(git.getByRole('region', { name: `Diff of file-${i + 1}.txt` })).toContainText(String(i + 1));
    // Beside the graph, never over it, and big enough to read.
    await page.waitForTimeout(250);
    const [g, d, f] = [(await graph.boundingBox())!, (await details.boundingBox())!, (await git.getByRole('region', { name: /^Diff of/ }).boundingBox())!];
    expect(d.x).toBeGreaterThanOrEqual(g.x + g.width);
    expect(g.width).toBeGreaterThan(200);
    expect(d.width).toBeGreaterThan(300);
    expect(f.height).toBeGreaterThan(150);
    expect(f.y + f.height).toBeLessThanOrEqual(height);
    await shot(page, `git-commit-${width}`);
  }

  // Its object is missing (a damaged repository): the page says so instead of waiting for ever, and tries again on a press.
  const hash = execFileSync('git', ['rev-parse', 'HEAD~3'], { windowsHide: true, cwd: repo, encoding: 'utf8' }).trim();
  const object = join(repo, '.git', 'objects', hash.slice(0, 2), hash.slice(2));
  renameSync(object, `${object}.away`);
  await graph.getByRole('option', { name: /^init,/ }).click();
  await expect(details.getByRole('alert')).toContainText('could not be read');
  renameSync(`${object}.away`, object);
  await details.getByRole('button', { name: 'Try again' }).click();
  await expect(details.getByRole('heading', { name: 'init' })).toBeVisible();
  expect(errors).toEqual([]);
  await app.close();
});
