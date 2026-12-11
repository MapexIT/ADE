import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

async function sendTurn(page: Page, script: string, n: number) {
  await page.getByLabel('Message Fake agent').fill(script);
  await page.getByRole('button', { name: /^Send to (?!agent$)/ }).click();
  await expect(page.getByText(`Turn ${n} · finished`)).toBeVisible({ timeout: 30_000 });
}

test('RV-21: Find the turn names the turn that broke a check, drafts a message and opens the turn', async () => {
  const repo = makeRepo();
  // The check fails once bad.txt exists; turn 3 writes it.
  writeFileSync(
    join(repo, 'check.js'),
    "if (require('fs').existsSync('bad.txt')) { console.log('src/bad.ts(1,1): error TS9999: bad.txt should not be here'); process.exit(1); }\n",
  );
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'demo' }, null, 2));
  execFileSync('git', ['add', '-A'], { windowsHide: true, cwd: repo });
  execFileSync('git', ['commit', '-q', '-m', 'check'], { windowsHide: true, cwd: repo });

  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  await page.keyboard.press('Control+6');
  await page.getByLabel('Name', { exact: true }).fill('check');
  await page.getByLabel('Command').fill('node check.js');
  await page.getByRole('button', { name: 'Save configuration' }).click();
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('');

  await page.keyboard.press('Control+1');
  await page.keyboard.press('Control+n');
  await page.getByLabel('What should the agent do?').fill('edit one.txt one\nsay Turn one done.');
  await page.getByLabel('Title (optional)').fill('Turns task');
  await page.getByRole('radio', { name: /Fake agent/ }).check();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByRole('heading', { name: 'Turns task' })).toBeVisible();
  await expect(page.getByText('Turn 1 · finished')).toBeVisible({ timeout: 30_000 });
  await sendTurn(page, 'edit two.txt two\nsay Turn two done.', 2);
  await sendTurn(page, 'edit bad.txt oops\nsay I added bad.txt.', 3);
  await sendTurn(page, 'edit four.txt four\nsay Turn four done.', 4);

  await page.keyboard.press('Control+7');
  const checks = page.getByRole('region', { name: 'Checks' });
  await checks.getByRole('button', { name: 'Choose checks' }).click();
  await checks.getByRole('checkbox', { name: /^check/ }).check();
  await checks.getByRole('button', { name: 'Choose checks' }).click();
  await checks.getByRole('button', { name: 'Run checks' }).click();
  await expect(checks.getByText(/^Failed · exit 1$/)).toBeVisible({ timeout: 30_000 });

  await checks.getByRole('button', { name: 'Find the turn' }).click();
  const estimate = checks.getByRole('group', { name: 'Find the turn' });
  await expect(estimate).toContainText(/About \d runs of node check\.js, about \d+ (s|min) \(the last run took \d+ s\)\. The session is not touched\./);
  await expect(estimate.getByRole('checkbox', { name: /Run each point twice/ })).not.toBeChecked();
  await estimate.getByRole('button', { name: 'Start' }).click();

  const result = checks.getByRole('group', { name: 'Find the turn result' });
  await expect(result.getByRole('button', { name: 'Began in turn 3 of 4' })).toBeVisible({ timeout: 60_000 });
  await expect(result.getByRole('img', { name: 'After turn 2: passes' })).toBeVisible();
  await expect(result.getByRole('img', { name: 'After turn 3: fails' })).toBeVisible();
  await expect(result.getByText('Turn 3', { exact: true })).toBeVisible();

  await result.getByRole('button', { name: 'Began in turn 3 of 4' }).click();
  const card = result.getByRole('region', { name: 'Turn 3' });
  await expect(card).toContainText('edit bad.txt oops');
  await expect(card).toContainText('I added bad.txt.');
  await expect(card).toContainText('This turn changed 1 file; none is named by the failure');
  await expect(card.getByRole('button', { name: 'Fork from before it' })).toBeVisible();
  await expect(card.getByRole('button', { name: 'Undo to before it' })).toBeVisible();
  if (process.env.ADE_SHOTS) await checks.screenshot({ path: `${process.env.ADE_SHOTS}/find-the-turn.png` });

  // Open the turn's changes selects turn 3 in Review.
  await card.getByRole('button', { name: "Open the turn's changes" }).click();
  await expect(page.getByRole('group', { name: 'Turn', exact: true }).getByRole('button', { name: 'Turn 3' })).toHaveAttribute('aria-pressed', 'true');

  // Tell the agent fills the message box; nothing is sent.
  await card.getByRole('button', { name: 'Tell the agent' }).click();
  const box = page.getByRole('textbox', { name: 'Message Fake agent' });
  await expect(box).toHaveValue(/The check "check" \(node check\.js\) fails:/);
  await expect(box).toHaveValue(/src\/bad\.ts:1 {2}TS9999/);
  await expect(box).toHaveValue(/It passed after turn 2 and fails after turn 3\./);
  await expect(box).toHaveValue(/Fix this without undoing the later turns\.$/);
  await page.waitForTimeout(1000);
  await expect(page.getByText('Turn 5 · finished')).toHaveCount(0);
  await expect(page.getByText(/Turn 5/)).toHaveCount(0);
  await app.close();
});
