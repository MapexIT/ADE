import { expect, test, type Page } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

async function open(page: Page, prompt: string, title: string) {
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill(prompt);
  await page.getByLabel('Title (optional)').fill(title);
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
}

async function send(page: Page, text: string, turn: number) {
  const box = page.getByRole('textbox', { name: 'Message Fake agent' });
  await box.fill(text);
  await page.getByRole('button', { name: /^Send to (?!agent$)/ }).click();
  await expect(page.getByText(`Turn ${turn} · finished`)).toBeVisible();
}

test('WA-13: the context chip says nearly full, and Fresh start continues in a new conversation', async () => {
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  await open(page, 'plan Read; Patch\nusage 100000 200000\nsay Halfway there.', 'Context task');
  await expect(page.getByText('Turn 1 · finished')).toBeVisible();

  const header = page.getByTestId('session-header').filter({ has: page.getByRole('heading', { name: 'Context task' }) });
  await expect(header.getByRole('button', { name: /^Context 50%\./ })).toBeVisible();
  // The usage line no longer calls context "tokens"; the agent reported only cost.
  await expect(header).toContainText('$0.01');
  await expect(header).not.toContainText('100,000 tokens');

  await send(page, 'usage 170000 200000\nsay Nearly full now.', 2);
  const chip = header.getByRole('button', { name: /^Context 85% · nearly full\./ });
  await expect(chip).toBeVisible();
  await expect(page.getByText(/^Warning: The agent's context is 85% full\./)).toHaveCount(1);
  await expect(page.getByRole('complementary', { name: 'Sessions' })).toContainText('Context 85% · nearly full');

  await chip.click();
  const pop = page.getByRole('dialog', { name: 'Context' });
  await expect(pop).toContainText('170,000 of 200,000 tokens in context (85%)');
  await expect(pop.getByRole('list', { name: 'Fill at each turn end' }).getByRole('listitem')).toHaveCount(2);
  await pop.getByRole('button', { name: 'Fresh start' }).click();

  const dialog = page.getByRole('dialog', { name: 'Fresh start' });
  const brief = dialog.getByLabel('Brief', { exact: true });
  await expect(brief).toHaveValue(/Your last message before the fresh start:\n> Nearly full now\./);
  await expect(brief).toHaveValue(/The plan so far:\n- In progress: Read/);
  await expect(dialog).toContainText(/About [\d,]+ tokens, \d+% of the window/);
  await dialog.getByRole('checkbox', { name: "The agent's last message" }).uncheck();
  await expect(brief).not.toHaveValue(/Your last message before the fresh start/);
  await expect(brief).toHaveValue(/The task, in the user's words:/);
  // The brief is editable; the fake agent acts on this added line.
  await brief.fill(`${await brief.inputValue()}\nusage 4000 200000`);
  await dialog.getByRole('button', { name: 'Start fresh' }).click();
  await expect(dialog).toBeHidden();

  await expect(page.getByRole('separator', { name: 'Fresh start · context 85% to 2%' })).toBeVisible();
  await expect(header.getByRole('button', { name: /^Context 2%\./ })).toBeVisible();
  await expect(page.getByText('Turn 3 · finished')).toBeVisible();
  // The earlier conversation stays readable above the divider.
  await expect(page.getByText('Halfway there.', { exact: true })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Sessions' })).not.toContainText('nearly full');
  await app.close();
});

test('WA-13: a compaction card offers Remind and Not needed', async () => {
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  await open(page, 'usage 150000 200000\nsay Working.', 'Compaction task');
  await expect(page.getByText('Turn 1 · finished')).toBeVisible();
  await send(page, 'usage 41000 200000\nsay Shorter now.', 2);

  const card = page.getByRole('region', { name: 'The agent shortened its memory' });
  await expect(card).toContainText('The agent shortened its memory here (150,000 to 41,000 tokens). Earlier instructions may have been summarised.');
  await card.getByRole('button', { name: 'Remind' }).click();
  const box = page.getByRole('textbox', { name: 'Message Fake agent' });
  await expect(box).toHaveValue(/^Your memory of this conversation was just shortened/);
  await box.fill('');
  await card.getByRole('button', { name: 'Not needed' }).click();
  await expect(card).toContainText('Marked as not needed.');
  await expect(card.getByRole('button', { name: 'Remind' })).toHaveCount(0);
  await app.close();
});
