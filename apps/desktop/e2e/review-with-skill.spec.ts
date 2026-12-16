import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { removeTemp } from '../test/cleanup.ts';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

const PULL = 'https://github.com/acme/demo/pull/7';

test('AP-14: a review request starts a session with a chosen review skill, and says when there is none', async () => {
  const repo = makeRepo();
  const root = dirname(repo);
  const bare = join(root, 'remote.git');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { windowsHide: true, cwd, encoding: 'utf8' }).trim();
  git(root, 'init', '-q', '--bare', '-b', 'main', bare);
  git(repo, 'remote', 'add', 'origin', 'https://github.com/acme/demo.git');
  git(repo, 'config', `url.${bare.replaceAll('\\', '/')}.insteadOf`, 'https://github.com/acme/demo.git');
  git(repo, 'push', '-q', 'origin', 'main');
  const base = git(repo, 'rev-parse', 'HEAD');
  // Someone else's pull request, only on the remote.
  const author = join(root, 'author');
  git(root, 'clone', '-q', bare, author);
  writeFileSync(join(author, 'retry.txt'), 'twice\n');
  git(author, 'add', '-A');
  git(author, '-c', 'user.name=Alice', '-c', 'user.email=alice@example.invalid', 'commit', '-q', '-m', 'retry');
  git(author, 'push', '-q', 'origin', 'HEAD:refs/pull/7/head');
  const head = git(author, 'rev-parse', 'HEAD');
  const stateFile = join(root, 'fake-gh.json');
  writeFileSync(
    stateFile,
    JSON.stringify({
      requested: [{ number: 7, title: 'Add a retry', url: PULL, createdAt: new Date().toISOString(), isDraft: false, author: { login: 'alice' } }],
      rest: {
        pull: { title: 'Add a retry', body: 'The call fails now and then.', user: { login: 'alice' }, base: { ref: 'main', sha: base }, head: { ref: 'retry', sha: head }, additions: 1, deletions: 0, changed_files: 1 },
        files: [{ filename: 'retry.txt' }],
      },
    }),
  );
  const shot = async (name: string) => {
    if (process.env.ADE_SHOTS) await page.screenshot({ path: `${process.env.ADE_SHOTS}/${name}.png` });
  };
  const { app, page } = await launch(userDataDir(), { ADE_FAKE_GH_ENTRY: resolve(__dirname, 'fixtures/fake-gh.mjs'), ADE_FAKE_GH_STATE: stateFile });
  try {
    await page.getByRole('button', { name: 'Done' }).click();
    // One check of GitHub, as the watch makes every three minutes (it is off in end-to-end runs).
    await page.getByRole('button', { name: /Coding CLIs/ }).click();
    await page.getByRole('button', { name: /Check again/ }).first().click();
    const bell = page.getByRole('button', { name: /^Needs you: 1/ });
    await expect(bell).toBeVisible();
    await page.keyboard.press('Escape');

    // The repository is not open yet: the dialog says so and offers to open it.
    await bell.click();
    await shot('request');
    await page.getByRole('button', { name: 'Review with a skill: #7 Add a retry' }).click();
    const dialog = page.getByRole('dialog', { name: 'Review with a skill' });
    await expect(dialog).toContainText('acme/demo is not open in ADE.');
    await expect(dialog.getByRole('button', { name: 'Start review' })).toBeDisabled();
    await shot('not-open');
    await stubDirectoryPicker(app, repo);
    await dialog.getByRole('button', { name: 'Open a repository' }).click();

    // No review skill: it says so, and nothing is chosen for the user.
    await dialog.getByLabel('Agent').selectOption({ label: 'Fake agent' });
    await expect(dialog.getByTestId('no-review-skill')).toContainText('No review skill for Fake agent.');
    await expect(dialog.getByRole('radio', { name: /^No skill/ })).not.toBeChecked();
    await expect(dialog.getByRole('button', { name: 'Start review' })).toBeDisabled();
    await shot('no-skill');
    await dialog.getByRole('button', { name: 'Cancel' }).click();

    // With two skills that review, either can be chosen, and the message names it with the pull request's data.
    for (const [name, description] of [['pr-review', 'Review a pull request for bugs and missing tests.'], ['security-review', 'Review changes for security problems.'], ['release-notes', 'Writes release notes.']] as const) {
      mkdirSync(join(repo, '.ade', 'skills', name), { recursive: true });
      writeFileSync(join(repo, '.ade', 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\nRead the diff.\n`);
    }
    await bell.click();
    await page.getByRole('button', { name: 'Review with a skill: #7 Add a retry' }).click();
    await dialog.getByLabel('Agent').selectOption({ label: 'Fake agent' });
    await expect(dialog.getByRole('radio', { name: /^pr-review/ })).toBeChecked();
    await expect(dialog.getByRole('radio', { name: /^release-notes/ })).toHaveCount(0);
    const message = dialog.getByLabel('First message');
    await message.fill(`${await message.inputValue()}\n\nLook at the retries first.`);
    await dialog.getByRole('radio', { name: /^security-review/ }).check();
    await expect(message).toHaveValue(/Look at the retries first\.$/);
    await expect(message).toHaveValue(/^Use the "security-review" skill to review pull request #7 in acme\/demo\./);
    await expect(message).toHaveValue(/The call fails now and then\./);
    await shot('choose');
    await dialog.getByRole('button', { name: 'Start review' }).click();

    await expect(dialog).toBeHidden();
    const session = page.getByRole('main', { name: 'Session' });
    await expect(session).toContainText('Review #7 Add a retry');
    await expect(session).toContainText('Loaded skills for this session: security-review');
    await expect(session.getByText('Turn 1 · finished')).toBeVisible({ timeout: 20_000 });
    await shot('session');

    // Looking again offers that session.
    await bell.click();
    await page.getByRole('button', { name: 'Review with a skill: #7 Add a retry' }).click();
    await expect(dialog).toContainText('You already have a review session for this pull request.');
    await expect(dialog.getByRole('radio', { name: /^security-review/ })).toBeChecked();
    // More options: New session, with everything filled in and asking first.
    await dialog.getByRole('button', { name: 'More options' }).click();
    const options = page.getByRole('dialog', { name: 'New session' });
    await expect(options.getByLabel('Title (optional)')).toHaveValue('Review #7 Add a retry');
    await expect(options).toContainText('Skills loaded for this session only: security-review');
    await expect(options.getByLabel('Permission profile')).toHaveValue('ask');
    await shot('options');
    await options.getByRole('button', { name: 'Cancel' }).click();
  } finally {
    await app.close();
    removeTemp(root);
  }
});
