import { expect, test, type Page } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

async function startSession(page: Page, title: string, prompt: string) {
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill(prompt);
  await page.getByLabel('Title (optional)').fill(title);
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
}

test('CO-16: crosstalk shows peers to an agent, claims are cards, and a note reaches its peer only when the user delivers it', async () => {
  const repo = makeRepo();
  // The fake agent advertises HTTP MCP so ADE passes it the crosstalk server.
  const { app, page } = await launch(userDataDir(), { ADE_FAKE_MCP_HTTP: '1' });
  try {
    await page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(app, repo);
    await page.keyboard.press('Control+o');
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

    // Off by default; switched on for this workspace in the MCP dialog.
    await page.keyboard.press('Control+k');
    await page.keyboard.type('MCP servers');
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'MCP servers' });
    const row = dialog.getByRole('list', { name: 'MCP servers' }).getByRole('listitem', { name: /^ade-crosstalk, / });
    await expect(row).toContainText('This workspace');
    await expect(row).toContainText('Off');
    await row.getByRole('switch', { name: 'Pass ade-crosstalk to new sessions in this workspace' }).click();
    await expect(row.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // B works on the docs; A looks at its peers, claims a folder and leaves B a note.
    await startSession(page, 'Docs work', 'plan Write the guide; Review it\nedit docs/guide.md Hello');
    await expect(page.getByText('Turn 1 · finished')).toBeVisible();
    await startSession(
      page,
      'Auth work',
      [
        'mcptool ade-crosstalk list_peers',
        'mcptool ade-crosstalk claim {"paths":["src/auth/**"],"reason":"Refactoring sign-in"}',
        'mcptool ade-crosstalk leave_note {"to":"Docs work","text":"I am moving README.md. Please leave it to me."}',
        'say Done.',
      ].join('\n'),
    );
    await expect(page.getByText('Turn 1 · finished')).toBeVisible();
    // Ordinary tool cards, a claim card and a note card in A's timeline.
    // The agent's work is folded into a line (WA-01); unfolded, the tool calls show.
    await page.getByTestId('work-line').first().click();
    await expect(page.getByText('ade-crosstalk: list_peers').first()).toBeVisible();
    const claim = page.getByRole('region', { name: 'Claim' });
    await expect(claim).toContainText('src/auth/**');
    await expect(claim).toContainText('A claim, not a lock.');
    await expect(claim).toContainText('Refactoring sign-in');
    const sent = page.getByRole('region', { name: 'Note for another session' });
    await expect(sent).toContainText('Docs work');
    await expect(sent).toContainText('Waiting for you in Needs you');
    if (process.env.SHOT) {
      await claim.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${process.env.SHOT}/crosstalk-sender.png` });
    }

    // The note waits in Needs you; nothing reached B.
    await page.getByRole('button', { name: /^Needs you: 1/ }).click();
    const inbox = page.getByRole('dialog', { name: 'Needs you' });
    const item = inbox.getByRole('option').filter({ hasText: 'Note from Auth work for Docs work' });
    await expect(item).toContainText('I am moving README.md. Please leave it to me.');
    await expect(item).toContainText('It reaches Docs work only if you deliver it.');
    if (process.env.SHOT) await inbox.screenshot({ path: `${process.env.SHOT}/crosstalk-needs-you.png` });

    // Edit, then deliver.
    await item.getByRole('button', { name: 'Edit the note for Docs work' }).click();
    await item.getByLabel('Edit the note for Docs work').fill('I am moving README.md. Please leave it to me until I land.');
    await item.getByRole('button', { name: 'Deliver edited note' }).click();
    await expect(inbox.getByRole('option').filter({ hasText: 'Note from' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(sent).toContainText('Delivered by you, edited');

    // In B: the message, labelled as delivered by the user.
    const card = page.getByRole('complementary', { name: 'Sessions' }).getByText('Docs work', { exact: true });
    await expect(card).toHaveCount(1); // for a moment it is in two groups, while it moves from one to the other
    await card.click();
    await expect(page.getByTestId('session-header-name')).toHaveText(/Docs work/);
    const label = page.getByTestId('note-from');
    await expect(label).toContainText('Note from');
    await expect(label).toContainText('Auth work');
    await expect(label).toContainText('delivered by you');
    await expect(page.getByText('Please leave it to me until I land.')).toBeVisible();
    if (process.env.SHOT) {
      await label.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${process.env.SHOT}/crosstalk-target.png` });
    }
  } finally {
    await app.close();
  }
});
