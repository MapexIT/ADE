import { expect, test, type Page } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

/**
 * SR-11. The fake agent stands in for Codex (`ADE_FAKE_STAND_INS`), so "Codex" stops on a usage limit and the session
 * can be handed to the Fake agent, with no real agent or network.
 */
async function open(page: Page, prompt: string, title: string) {
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill(prompt);
  await page.getByLabel('Title (optional)').fill(title);
  await page.getByRole('radio', { name: /Codex/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
}

const LIMIT = 'Usage limit reached. Try again in 3 seconds.';

test('SR-11: a usage limit card, an armed resume, and Continue with another agent', async () => {
  test.setTimeout(120_000);
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir(), { ADE_FAKE_STAND_INS: 'codex' });
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  // Resume exactly at the reset the agent gave.
  await page.keyboard.press('Control+,');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByLabel('Minutes after a usage limit resets before resuming').fill('0');
  // The dialog's own Save, in its footer (sections have their own Save buttons above it).
  await settings.getByRole('button', { name: 'Save', exact: true }).last().click();
  await expect(settings).toBeHidden();

  await open(page, `edit notes.txt half done\nfail ${LIMIT}`, 'Limit task');
  const card = page.getByRole('region', { name: 'Usage limit' });
  await expect(card).toContainText(/Codex reached its usage limit\. It (says|said) the limit resets at \d\d:\d\d/);
  await expect(card).toContainText(LIMIT);
  // The card takes the place of the bare error notice.
  await expect(page.getByText(`Error: ${LIMIT}`)).toHaveCount(0);
  await expect(page.getByRole('complementary', { name: 'Sessions' })).toContainText('Codex reached its usage limit');

  const cli = page.getByRole('button', { name: /^Coding CLIs: / });
  await cli.click();
  await expect(page.getByTestId('cli-quota-codex')).toContainText('Usage limit reported');
  await page.keyboard.press('Escape');

  await card.getByRole('button', { name: /^Resume at \d\d:\d\d$/ }).click();
  await card.getByLabel('Message to send').fill('say Back at work.');
  // A few seconds ahead, so the chip is seen before it fires.
  const at = new Date(Date.now() + 6_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  await card
    .getByLabel('Resume at (your local time)')
    .fill(`${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`);
  await card.getByRole('button', { name: 'Arm' }).click();
  const header = page.getByTestId('session-header').filter({ has: page.getByRole('heading', { name: 'Limit task' }) });
  await expect(header.getByRole('status')).toContainText(/Resumes at \d\d:\d\d/);
  await expect(header.getByRole('button', { name: 'Cancel the armed resume' })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Sessions' })).toContainText(/Waiting for a usage limit · resumes at \d\d:\d\d/);

  // At that time the message goes as an ordinary prompt and the session works again.
  await expect(page.getByText('Back at work.', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Turn 2 · finished')).toBeVisible();
  await expect(header.getByRole('status')).toHaveCount(0);
  await expect(card).toContainText('This limit is over');

  // A second session stops the same way and continues with another agent.
  await open(page, `edit other.txt draft\nfail ${LIMIT}`, 'Switch task');
  const second = page.getByRole('region', { name: 'Usage limit' }).last();
  await expect(second).toContainText('Codex reached its usage limit');
  await second.getByRole('button', { name: 'Continue with another agent…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Continue with another agent' });
  const brief = dialog.getByLabel('Brief for the new agent');
  await expect(brief).toHaveValue(/The last turn was cut off by a usage limit\. These files changed in it:\n- other\.txt/);
  // Other installed agents are listed too; the fake agent is the one that needs no sign-in.
  await dialog.getByRole('radio', { name: /Fake agent/ }).check();
  await expect(dialog).toContainText('No limit reported');
  // The brief is editable; the fake agent acts on this added line.
  await brief.fill(`${await brief.inputValue()}\nsay Took over.`);
  await dialog.getByRole('button', { name: 'Hand off to Fake agent' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Handed off from Codex to Fake agent.')).toBeVisible();
  await expect(page.getByText('Took over.', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(second).toContainText('Handed to another agent.');
  await app.close();
});
