import { expect, test, type Locator } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

/** Selects `quote` inside the plan text the way a mouse would, then lets go of the button. */
async function select(plan: Locator, quote: string) {
  await plan.evaluate((el, q) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const i = node.textContent?.indexOf(q) ?? -1;
      if (i < 0) continue;
      const range = document.createRange();
      range.setStart(node, i);
      range.setEnd(node, i + q.length);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      break;
    }
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  }, quote);
}

test('AP-13: a plan is reviewed with comments, revised as version 2 with a diff, approved, and readable after a restart', async () => {
  const repo = makeRepo();
  const data = userDataDir();
  let { app, page } = await launch(data);
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  await page.keyboard.press('Control+n');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByLabel('What should the agent do?').fill('planask # Plan\\n\\n1. Add a cache to the loader.\\n2. Write tests.');
  await page.getByLabel('Title (optional)').fill('Plan task');
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'Plan task' })).toBeVisible();

  // A plan review, not an approval card, with exactly the options the agent offered.
  const card = page.getByRole('region', { name: 'Plan to review', exact: true });
  await expect(card).toBeVisible();
  await expect(page.getByRole('region', { name: 'Approval request' })).toHaveCount(0);
  for (const name of ['Yes, and use auto mode', 'Yes, manually approve edits', 'No, keep planning']) await expect(card.getByRole('button', { name })).toBeVisible();
  await expect(card.getByRole('button', { name: 'Send comments' })).toBeDisabled();

  // Selecting text offers Comment; the comment is listed, counted in the pinned bar and in Needs you.
  await select(card.getByRole('document', { name: 'Plan, version 1' }), 'Add a cache');
  await card.getByRole('button', { name: 'Comment', exact: true }).click();
  const comment = card.getByRole('textbox', { name: 'Comment on “Add a cache”' });
  await expect(comment).toBeFocused();
  await comment.fill('Use an LRU cache.');
  await expect(page.getByRole('region', { name: 'Approvals waiting' })).toContainText('Plan to review · 1 comment');
  await page.getByRole('button', { name: /^Needs you/ }).click();
  const inbox = page.getByRole('dialog', { name: 'Needs you' });
  await expect(inbox.getByText('Plan to review · 1 comment')).toBeVisible();
  await expect(inbox.getByRole('button', { name: /^Open the plan/ })).toBeVisible();
  await expect(inbox.getByRole('button', { name: /^Allow once: / })).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Ctrl Enter sends: one note through the reject path, which reaches the agent.
  await comment.focus();
  await page.keyboard.press('Control+Enter');
  await expect(page.getByText('Plan feedback received:', { exact: false })).toBeVisible();
  await expect(page.getByText(/> Add a cache\s+Use an LRU cache\./).first()).toBeVisible();
  await expect(page.getByRole('region', { name: 'Plan, version 1' })).toContainText('1 comment sent');

  // The agent proposes again: version 2, with the change and the earlier comment marked.
  await page.getByLabel('Message Fake agent').fill('planask # Plan\\n\\n1. Add an LRU cache to the loader.\\n2. Write tests.');
  await page.getByRole('button', { name: 'Send' }).click();
  const v2 = page.getByRole('region', { name: 'Plan to review · version 2' });
  await expect(v2).toBeVisible();
  const earlier = v2.getByRole('list', { name: 'Your comments on earlier versions' });
  await expect(earlier).toContainText('Text changed');
  await expect(earlier).toContainText('Use an LRU cache.');
  const toggle = v2.getByRole('button', { name: 'Changes since version 1' });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(v2.getByRole('document', { name: 'Changes since version 1' }).locator('ins')).toContainText('an LRU');

  await v2.getByRole('button', { name: 'Yes, manually approve edits' }).click();
  await expect(page.getByText('Plan approved (exit-plan-default).')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Approvals waiting' })).toHaveCount(0);

  // After a restart the approved plan is rebuilt from events and opens read-only from the header.
  await app.close();
  ({ app, page } = await launch(data));
  await expect(page.getByRole('heading', { name: 'Plan task' })).toBeVisible();
  await page.getByRole('button', { name: /Approved plan/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Approved plan' });
  await expect(dialog).toContainText('Version 2');
  await expect(dialog).toContainText('by you');
  await expect(dialog.getByRole('document', { name: 'Approved plan, version 2' })).toContainText('1. Add an LRU cache to the loader.');
  await expect(dialog.getByRole('textbox')).toHaveCount(0);
  await app.close();
});

test('AP-13: draft comments survive closing ADE and are carried to the next proposal', async () => {
  const repo = makeRepo();
  const data = userDataDir();
  let { app, page } = await launch(data);
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
  await page.keyboard.press('Control+n');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByLabel('What should the agent do?').fill('planask # Plan\\n\\n1. Add a cache to the loader.\\n2. Write tests.');
  await page.getByLabel('Title (optional)').fill('Draft task');
  await page.getByRole('button', { name: 'Start session' }).click();
  const card = page.getByRole('region', { name: 'Plan to review', exact: true });
  await expect(card).toBeVisible();
  await select(card.getByRole('document', { name: 'Plan, version 1' }), 'Write tests');
  await card.getByRole('button', { name: 'Comment', exact: true }).click();
  await card.getByRole('textbox', { name: 'Comment on “Write tests”' }).fill('Cover the cache misses.');
  await expect(page.getByRole('region', { name: 'Approvals waiting' })).toContainText('Plan to review · 1 comment');

  // Closing ADE ends the turn; the draft is not sent and not lost.
  await app.close();
  ({ app, page } = await launch(data));
  await expect(page.getByRole('heading', { name: 'Draft task' })).toBeVisible();
  await page.getByLabel('Message Fake agent').fill('planask # Plan\\n\\n1. Add a cache to the loader.\\n2. Write tests.');
  await page.getByRole('button', { name: 'Send' }).click();
  const next = page.getByRole('region', { name: /^Plan to review/ }).last();
  await expect(next).toBeVisible();
  await expect(next.getByRole('textbox', { name: 'Comment on “Write tests”' })).toHaveValue('Cover the cache misses.');
  await app.close();
});
