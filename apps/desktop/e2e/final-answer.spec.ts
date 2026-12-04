import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('WA-17: a finished turn sets its final answer apart with a copy button', async () => {
  const repo = makeRepo();
  const data = userDataDir();
  const { app, page } = await launch(data);
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('think Looking around\nsay All done: the answer is 42.');
  await page.getByLabel('Title (optional)').fill('Answer task');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByText('Turn 1 · finished')).toBeVisible();

  const answer = page.getByRole('region', { name: 'Final answer' });
  await expect(answer).toContainText('All done: the answer is 42.');
  const copy = answer.getByRole('button', { name: 'Copy final answer' });
  await copy.click();
  await expect(answer.getByText('Copied', { exact: true })).toBeVisible();
  const clip = await app.evaluate(({ clipboard }) => clipboard.readText());
  expect(clip).toBe('All done: the answer is 42.');
  if (process.env.ADE_SHOTS) await page.screenshot({ path: `${process.env.ADE_SHOTS}/final-answer.png` });
  await app.close();
});

test('WA-18: agent replies show as Markdown by default, and the header switches them to plain text', async () => {
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('say Changed **two files**: see `src/a.ts` and [the docs](https://example.com).');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByText('Turn 1 · finished')).toBeVisible();

  const answer = page.getByRole('region', { name: 'Final answer' });
  await expect(answer.locator('strong')).toHaveText('two files');
  await expect(answer.locator('code')).toHaveText('src/a.ts');
  await expect(answer.getByRole('link', { name: 'the docs' })).toHaveAttribute('href', 'https://example.com');
  const toggle = page.getByTestId('reply-format');
  await expect(toggle).toHaveText('Markdown');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');

  await toggle.click();
  await expect(toggle).toHaveText('Plain text');
  await expect(answer).toContainText('Changed **two files**: see `src/a.ts`');
  await expect(answer.locator('strong')).toHaveCount(0);
  // The copy button copies what the agent sent, whichever way it shows.
  await answer.getByRole('button', { name: 'Copy final answer' }).click();
  expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe('Changed **two files**: see `src/a.ts` and [the docs](https://example.com).');
  await app.close();
});

test('ST-11: the agent suggests the next prompt in the empty chat box; Tab or the button takes it', async () => {
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('say Done.\nsuggest say Running the tests now');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByText('Turn 1 · finished')).toBeVisible();

  const box = page.getByRole('textbox', { name: /^Message Fake agent in / });
  const hint = page.getByTestId('prompt-suggestion');
  await expect(hint).toContainText('Suggested by the agent:');
  await expect(hint).toContainText('say Running the tests now');
  await expect(box).toHaveAttribute('placeholder', 'say Running the tests now');
  // Tab in the empty box takes it, to edit or send.
  await box.focus();
  await page.keyboard.press('Tab');
  await expect(box).toHaveValue('say Running the tests now');
  await expect(box).toBeFocused();
  await expect(hint).toBeHidden();
  // Cleared, the suggestion is offered again; the button takes it too.
  await box.fill('');
  await hint.getByRole('button', { name: /Use suggestion/ }).click();
  await expect(box).toHaveValue('say Running the tests now');
  await expect(box).toBeFocused();
  // Sending it spends the suggestion.
  await box.press('Enter');
  await expect(page.getByText('Turn 2 · finished')).toBeVisible();
  await expect(hint).toBeHidden();
  // Without a suggestion, Tab moves focus as usual.
  await box.focus();
  await page.keyboard.press('Tab');
  await expect(box).not.toBeFocused();
  // Settings can switch suggestions off; one already offered goes at once.
  await box.fill('say Again.\nsuggest say Later');
  await box.press('Enter');
  await expect(page.getByText('Turn 3 · finished')).toBeVisible();
  await expect(hint).toContainText('say Later');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  const toggle = settings.getByRole('checkbox', { name: /Show the agent's suggested next prompt/ });
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await settings.getByRole('button', { name: 'Save', exact: true }).last().click();
  await expect(settings).toBeHidden();
  await expect(hint).toBeHidden();
  await expect(box).not.toHaveAttribute('placeholder', 'say Later');
  await app.close();
});
