import { expect, test } from '@playwright/test';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

test('HI-05: Settings Save also saves unsaved rules, closing warns about them, and limits are clamped (agent limits too)', async () => {
  const repo = makeRepo();
  const { app, page } = await launch(userDataDir());
  await page.getByRole('button', { name: 'Done' }).click();
  await stubDirectoryPicker(app, repo);
  await page.keyboard.press('Control+o');
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');

  await page.keyboard.press('Control+,');
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  const save = dialog.getByRole('button', { name: 'Save', exact: true });
  await expect(save).toBeEnabled();

  // Turn limits: 0 becomes 1, too large becomes the maximum, empty means no limit.
  const turns = dialog.getByLabel('Maximum turns per session');
  const minutes = dialog.getByLabel('Maximum minutes per turn');
  await turns.fill('0');
  await expect(turns).toHaveValue('1');
  await minutes.fill('99999999');
  await expect(minutes).toHaveValue('35000');
  await minutes.fill('');
  await expect(minutes).toHaveValue('');
  await expect(dialog.getByText('From 1 to 35000. Leave empty for no limit.')).toBeVisible();

  // Agent limits (PL-02, GN-01): one group, both saved; a typed value over the maximum is saved as the maximum.
  const limitsGroup = dialog.getByRole('region', { name: 'Agent limits' });
  await expect(page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Agent limits' })).toBeVisible();
  const sessionsCap = limitsGroup.getByLabel('Agents working at once (normal method)');
  const reasoningCap = limitsGroup.getByLabel('Background agents for reasoning methods');
  await expect(sessionsCap).toHaveValue('3');
  await expect(reasoningCap).toHaveValue('3');
  await expect(limitsGroup.getByText(/do not count towards the sessions limit above/)).toBeVisible();
  await sessionsCap.fill('25');
  await reasoningCap.fill('7');
  // The agent start timeout: 3 minutes by default, saved with the rest.
  const startTimeout = limitsGroup.getByLabel('Agent start timeout (seconds)');
  await expect(startTimeout).toHaveValue('180');
  await expect(limitsGroup.getByText(/first run of an agent can be slow because its adapter installs/)).toBeVisible();
  await startTimeout.fill('45');

  // An unsaved rule: closing warns first.
  const rules = dialog.getByRole('region', { name: 'Workspace rules' });
  await rules.getByRole('button', { name: 'Add rule' }).click();
  await rules.getByLabel('Rule 1 pattern').fill('npm test');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog.getByText('Your rule changes are not saved.')).toBeVisible();
  await expect(dialog).toBeVisible();

  // The footer Save saves the rule with the other settings.
  await save.click();
  await expect(page.getByText('Settings and workspace rules saved.')).toBeVisible();
  await expect(dialog).toBeHidden();

  await page.keyboard.press('Control+,');
  await expect(dialog.getByRole('region', { name: 'Workspace rules' }).getByLabel('Rule 1 pattern')).toHaveValue('npm test');
  await expect(dialog.getByLabel('Maximum turns per session')).toHaveValue('1');
  await expect(dialog.getByLabel('Maximum minutes per turn')).toHaveValue('');
  await expect(dialog.getByLabel('Agents working at once (normal method)')).toHaveValue('20');
  await expect(dialog.getByLabel('Background agents for reasoning methods')).toHaveValue('7');
  await expect(dialog.getByLabel('Agent start timeout (seconds)')).toHaveValue('45');

  // Close without saving discards a new rule change.
  await dialog.getByRole('region', { name: 'Workspace rules' }).getByRole('button', { name: 'Add rule' }).click();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await dialog.getByRole('button', { name: 'Close without saving' }).click();
  await expect(dialog).toBeHidden();
  await page.keyboard.press('Control+,');
  await expect(dialog.getByRole('region', { name: 'Workspace rules' }).getByLabel('Rule 2 pattern')).toHaveCount(0);

  // Agent limits typed and then closed without Save are dropped: opening again shows what is stored.
  await dialog.getByLabel('Agents working at once (normal method)').fill('9');
  await dialog.getByLabel('Background agents for reasoning methods').fill('2');
  await dialog.getByLabel('Agent start timeout (seconds)').fill('600');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.keyboard.press('Control+,');
  await expect(dialog.getByLabel('Agents working at once (normal method)')).toHaveValue('20');
  await expect(dialog.getByLabel('Background agents for reasoning methods')).toHaveValue('7');
  await expect(dialog.getByLabel('Agent start timeout (seconds)')).toHaveValue('45');

  // Each section's own Save button has its own name.
  await expect(dialog.getByRole('button', { name: 'Save Shortcut token' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Save bot token' })).toBeVisible();

  // A start timeout out of range is not saved, says why, and the dialog stays open.
  await dialog.getByLabel('Agent start timeout (seconds)').fill('10');
  await save.click();
  await expect(page.getByText(/The agent start timeout was not saved: Use 0 for no limit, or from 30 to 1800 seconds\./)).toBeVisible();
  await expect(dialog).toBeVisible();
  await app.close();
});
