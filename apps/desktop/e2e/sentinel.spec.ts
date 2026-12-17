import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { removeTemp } from '../test/cleanup.ts';
import { launch, makeRepo, openPage, stubDirectoryPicker, userDataDir } from './helpers.ts';

const ISSUE = 'https://github.com/acme/demo/issues/3';
const PULL = 'https://github.com/acme/demo/pull/7';
const said = (n: number, body: string, authorAssociation = 'MEMBER') => ({
  id: `c${n}`,
  url: `${ISSUE}#c${n}`,
  body,
  createdAt: new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString(),
  authorAssociation,
  author: { login: authorAssociation === 'MEMBER' ? 'ana' : 'stranger', __typename: 'User' },
});

function setup() {
  const repo = makeRepo();
  const root = dirname(repo);
  const bare = join(root, 'remote.git');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { windowsHide: true, cwd, encoding: 'utf8' }).trim();
  git(root, 'init', '-q', '--bare', '-b', 'main', bare);
  git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/demo.git');
  git(repo, 'config', `url.${bare.replaceAll('\\', '/')}.insteadOf`, 'https://github.com/acme/demo.git');
  git(repo, 'push', '-q', 'origin', 'main', 'main:refs/heads/login', 'main:refs/pull/7/head');
  const base = { body: 'What to do', state: 'OPEN', authorAssociation: 'MEMBER', author: { login: 'e2e' } };
  const state = {
    requested: [{ number: 7, title: 'Login', url: PULL, createdAt: new Date().toISOString(), isDraft: false, author: { login: 'ana' } }],
    sentinel: {
      items: {
        [ISSUE]: { ...base, id: 'I3', title: 'The button is dead', comments: { nodes: [] as unknown[] } },
        [PULL]: { ...base, id: 'P7', title: 'Login', mergeable: 'CONFLICTING', headRefName: 'login', headRefOid: git(repo, 'rev-parse', 'HEAD'), baseRefName: 'main', isCrossRepository: false, body: 'edit login.txt merged', statusCheckRollup: null },
      },
    },
  };
  const file = join(root, 'fake-gh.json');
  const save = () => writeFileSync(file, JSON.stringify(state));
  save();
  return {
    repo,
    root,
    bare,
    git,
    say: (...nodes: unknown[]) => {
      state.sentinel.items[ISSUE]!.comments = { nodes };
      save();
    },
    posted: (): { body: string }[] => (existsSync(`${file}.posted.json`) ? (JSON.parse(readFileSync(`${file}.posted.json`, 'utf8')) as { body: string }[]) : []),
    env: { ADE_FAKE_GH_ENTRY: resolve(__dirname, 'fixtures/fake-gh.mjs'), ADE_FAKE_GH_STATE: file },
  };
}

const shot = async (page: Page, name: string) => {
  if (!process.env.ADE_SHOTS) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${process.env.ADE_SHOTS}/${name}.png` });
};

async function chooseFakeAgent(page: Page) {
  await page.keyboard.press('Control+,');
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Sentinel' }).click();
  const cli = page.getByLabel('CLI for new sessions');
  await expect(cli).toHaveValue('claude-code');
  await cli.selectOption('fake');
  await shot(page, 'settings');
  await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Settings' })).toHaveCount(0);
}

test('CO-17: watch an issue, a comment starts a session that answers, and it all survives a restart', async () => {
  const f = setup();
  const data = userDataDir();
  let { app, page } = await launch(data, f.env);
  try {
    await page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(app, f.repo);
    await page.getByRole('button', { name: 'Open a repository' }).first().click();
    await page.keyboard.press('Control+Shift+W');
    await expect(page.getByRole('heading', { name: 'Sentinel', level: 1 })).toBeVisible();
    await shot(page, 'start');
    await chooseFakeAgent(page);

    await page.getByRole('button', { name: /^GitHub/ }).click();
    // Projects need one more permission; the page says which command gives it.
    await page.getByRole('button', { name: /^A project item/ }).click();
    await expect(page.getByRole('alert')).toContainText('gh auth refresh -s read:project');
    await page.getByRole('navigation', { name: 'Steps' }).getByRole('button', { name: 'GitHub' }).click();
    await page.getByRole('button', { name: /^An issue/ }).click();
    // The repository that is open in ADE comes first.
    await expect(page.getByRole('list', { name: 'Repositories' }).getByRole('button').first()).toContainText('acme/demo');
    await page.getByRole('searchbox').fill('demo');
    await page.getByRole('button', { name: /^acme\/demo/ }).click();
    await page.getByRole('button', { name: /The button is dead/ }).click();
    await expect(page.getByLabel('Sessions for it work in')).toContainText('demo-repo');
    await shot(page, 'picked');
    await page.getByRole('button', { name: 'Put Sentinel on' }).click();
    const card = page.getByRole('group', { name: 'acme/demo#3 The button is dead' });
    await expect(card).toContainText('No session yet');
    await expect(card.getByRole('button', { name: 'Open acme/demo#3 on GitHub' })).toBeVisible();

    f.say(said(1, 'say <sentinel-comment>It works again.</sentinel-comment>'));
    await page.getByRole('button', { name: 'Check now' }).click();
    await expect(card).toContainText('The session has finished and waits for news.', { timeout: 20_000 });
    await expect.poll(() => f.posted().map((p) => p.body)).toEqual(['It works again.\n\n(Created by @e2e + ADE Sentinel + Fake agent)']);

    await page.getByRole('button', { name: 'Activity', exact: true }).click();
    const activity = page.getByRole('complementary', { name: 'Sentinel activity' });
    await expect(activity.getByRole('listitem')).toHaveCount(4);
    await shot(page, 'activity');
    await activity.getByRole('button', { name: 'Comments' }).click();
    await expect(activity.getByRole('listitem')).toHaveCount(1);
    await expect(activity.getByRole('listitem')).toContainText('Commented on acme/demo#3 on behalf of @e2e, using Fake agent: It works again.');

    // The same flyout as Peek, on the right: one at a time, and Esc closes it.
    const box = async (name: string | RegExp) => {
      await page.waitForTimeout(300);
      return page.getByRole('complementary', { name }).boundingBox();
    };
    const place = await box('Sentinel activity');
    await page.getByRole('button', { name: 'Peek at a session' }).click();
    await expect(activity).toHaveCount(0);
    expect(await box(/^Peek:/)).toEqual(place);
    // The open flyout covers the button, so by keyboard.
    await page.getByRole('button', { name: 'Activity', exact: true }).press('Enter');
    await expect(page.getByRole('complementary', { name: /^Peek:/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(activity).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Activity', exact: true })).toBeFocused();

    await card.getByRole('button', { name: 'Open the session for acme/demo#3' }).click();
    await expect(page.getByRole('main', { name: 'Session' }).getByText('Sentinel', { exact: true })).toBeVisible();
    await shot(page, 'session');

    // Someone from outside writes while ADE is closed.
    await app.close();
    f.say(said(1, 'x'), said(2, 'say hello from outside', 'NONE'));
    ({ app, page } = await launch(data, f.env));
    await expect(page.getByRole('button', { name: 'Sentinel, 1 watched item needs you' })).toBeVisible({ timeout: 20_000 });
    await openPage(page, /^Sentinel/);
    const waits = page.getByRole('region', { name: 'Waiting for you on acme/demo#3' });
    await expect(waits).toContainText('Comment by stranger: say hello from outside');
    await shot(page, 'held');
    await waits.getByRole('button', { name: 'Let the Sentinel handle it' }).click();
    await expect(waits).toHaveCount(0);
    await expect(card2(page)).toContainText('The session has finished and waits for news.', { timeout: 20_000 });

    await page.getByRole('button', { name: 'Stop watching acme/demo#3' }).click();
    await expect(page.getByText('Nothing is watched yet.')).toBeVisible();
  } finally {
    await app.close();
    removeTemp(f.root);
  }
});
const card2 = (page: Page) => page.getByRole('group', { name: 'acme/demo#3 The button is dead' });

test('CO-17: put the Sentinel on a pull request from Needs you, and push its work only with the button', async () => {
  const f = setup();
  const { app, page } = await launch(userDataDir(), f.env);
  try {
    await page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(app, f.repo);
    await page.getByRole('button', { name: 'Open a repository' }).first().click();
    await openPage(page, 'Sentinel');
    await chooseFakeAgent(page);
    await page.getByRole('button', { name: /Coding CLIs/ }).click();
    await page.getByRole('button', { name: /Check again/ }).first().click();
    const bell = page.getByRole('button', { name: /^Needs you: 1/ });
    await expect(bell).toBeVisible();
    await page.keyboard.press('Escape');
    await bell.click();
    await page.getByRole('button', { name: 'Put Sentinel on: #7 Login' }).click();
    await shot(page, 'needs-you');
    await page.getByRole('button', { name: 'Show in Sentinel: #7 Login' }).click();
    const card = page.getByRole('group', { name: 'acme/demo#7 Login' });
    await expect(card).toContainText('Merge conflict');
    // It never merges: the button on the pull request only opens GitHub.
    await app.evaluate(({ shell }) => {
      shell.openExternal = async (url: string) => void ((globalThis as { opened?: string }).opened = url);
    });
    await card.getByRole('button', { name: 'Merge acme/demo#7 on GitHub' }).click();
    await expect.poll(() => app.evaluate(() => (globalThis as { opened?: string }).opened)).toBe(PULL);
    const push = card.getByRole('button', { name: 'Push to pull request' });
    await expect(push).toBeEnabled({ timeout: 20_000 });
    const before = f.git(f.bare, 'rev-parse', 'refs/heads/login');
    await push.click();
    await expect(card).toContainText('The changes go to login.');
    await shot(page, 'push');
    expect(f.git(f.bare, 'rev-parse', 'refs/heads/login')).toBe(before);
    await card.getByRole('button', { name: 'Commit and push' }).click();
    await expect.poll(() => f.git(f.bare, 'log', '-1', '--format=%s', 'refs/heads/login')).toBe('Handle news on acme/demo#7');

    // More work, not pushed: stopping keeps the session until the user has looked.
    await card.getByRole('button', { name: 'Open the session for acme/demo#7' }).click();
    const box = page.getByRole('textbox', { name: /^Message / });
    await box.fill('edit more.txt more');
    await box.press('Enter');
    await expect(page.getByText('Turn 2 · finished')).toBeVisible({ timeout: 20_000 });
    await openPage(page, 'Sentinel');
    await card.getByRole('button', { name: 'Stop watching acme/demo#7' }).click();
    await expect(card).toContainText('Stopped');
    await expect(card).toContainText('look at them, then end the session');
    await shot(page, 'stopped');
    await card.getByRole('button', { name: 'Push to pull request' }).click();
    await card.getByRole('button', { name: 'Commit and push' }).click();
    await expect(page.getByText('Nothing is watched yet.')).toBeVisible({ timeout: 20_000 });
  } finally {
    await app.close();
    removeTemp(f.root);
  }
});

test('PL-18: with Always on, closing the window hides it and ADE keeps running', async () => {
  const f = setup();
  const { app, page } = await launch(userDataDir(), f.env);
  try {
    await page.getByRole('button', { name: 'Done' }).click();
    const save = page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Save', exact: true });
    const always = page.locator('#settings-general').getByRole('checkbox', { name: /^Always on/ }); // a setting for all of ADE
    await page.keyboard.press('Control+,');
    await expect(always).not.toBeChecked();
    await always.check();
    await shot(page, 'always-on');
    await save.click();
    await page.waitForTimeout(300);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.isVisible()))).toEqual([false]);
    // The page behind the hidden window still works, and the choice was kept.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.showInactive());
    await page.keyboard.press('Control+,');
    await expect(always).toBeChecked();
  } finally {
    await app.close();
    removeTemp(f.root);
  }
});
