import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { removeTemp } from '../test/cleanup.ts';
import { launch, makeRepo, stubDirectoryPicker, userDataDir } from './helpers.ts';

const FLOW = `
name: Shared lint flow
nodes:
  - { id: lint, type: command, run: [node, -e, "require('fs').writeFileSync('ran.txt', 'yes')"] }
  - { id: check, type: gate, question: "Looks right?" }
edges:
  - { from: lint, to: check }
`;

async function stubSave(app: ElectronApplication, path: string) {
  await app.evaluate(({ dialog }, p) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: p })) as typeof dialog.showSaveDialog;
  }, path);
}

test('HI-15: export a workflow and import it into a fresh profile and repository', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'ade-e2e-share-'));
  const file = join(outDir, 'shared.json');
  const repoA = makeRepo();
  mkdirSync(join(repoA, '.ade', 'workflows'), { recursive: true });
  writeFileSync(join(repoA, '.ade', 'workflows', 'lint.yaml'), FLOW);
  const dataA = userDataDir();
  const repoB = makeRepo();
  const dataB = userDataDir();
  try {
    // Machine A: export from the Workflows screen.
    const a = await launch(dataA);
    await a.page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(a.app, repoA);
    await a.page.keyboard.press('Control+o');
    await expect(a.page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
    await a.page.getByRole('button', { name: 'Workflows', exact: true }).click();
    const listA = a.page.getByRole('complementary', { name: 'Workflows' });
    await listA.getByRole('button', { name: /Shared lint flow/ }).click();
    await stubSave(a.app, file);
    await listA.getByRole('button', { name: 'Export', exact: true }).click();
    const exportDialog = a.page.getByRole('dialog', { name: 'Export workflows' });
    await expect(exportDialog.getByRole('checkbox', { name: /Shared lint flow/ })).toBeChecked();
    await exportDialog.getByRole('button', { name: 'Export 1 workflow' }).click();
    await expect(a.page.getByText(/Exported 1 item to/)).toBeVisible();
    await a.app.close();

    const text = readFileSync(file, 'utf8');
    const parsed = JSON.parse(text) as { format: string; version: number; items: { kind: string; name: string }[] };
    expect(parsed).toMatchObject({ format: 'ade-export', version: 1, items: [{ kind: 'workflow', name: 'Shared lint flow' }] });
    expect(text).not.toContain(dirname(repoA));
    expect(text).not.toContain('\r');

    // Machine B: a fresh profile and another repository.
    const b = await launch(dataB);
    await b.page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(b.app, repoB);
    await b.page.keyboard.press('Control+o');
    await expect(b.page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
    await b.page.getByRole('button', { name: 'Workflows', exact: true }).click();
    const listB = b.page.getByRole('complementary', { name: 'Workflows' });
    await expect(listB.getByRole('button', { name: /Shared lint flow/ })).toHaveCount(0);
    await b.app.evaluate(({ dialog }, p) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as typeof dialog.showOpenDialog;
    }, file);
    await listB.getByRole('button', { name: 'Import', exact: true }).click();
    const preview = b.page.getByRole('dialog', { name: 'Import from a file' });
    await expect(preview.getByText('Shared lint flow')).toBeVisible();
    await expect(preview.getByText('New', { exact: true })).toBeVisible();
    // Nothing changes before the import is confirmed.
    expect(existsSync(join(repoB, '.ade'))).toBe(false);
    await preview.getByRole('button', { name: 'Import 1 item' }).click();
    await expect(b.page.getByText('Import finished: added 1.')).toBeVisible();
    await expect(listB.getByRole('button', { name: /Shared lint flow/ })).toBeVisible();
    expect(readFileSync(join(repoB, '.ade', 'workflows', 'lint.yaml'), 'utf8')).toContain('Shared lint flow');
    // Importing ran nothing.
    expect(existsSync(join(repoB, 'ran.txt'))).toBe(false);

    // Importing again offers Keep both, Replace and Skip for the clash.
    await listB.getByRole('button', { name: 'Import', exact: true }).click();
    await expect(preview.getByText(/added as "Shared lint flow \(imported\)"/)).toBeVisible();
    await expect(preview.getByRole('combobox', { name: 'Shared lint flow' })).toHaveValue('keep-both');
    await preview.getByRole('button', { name: 'Cancel' }).click();
    await b.app.close();
  } finally {
    for (const dir of [outDir, dirname(repoA), dirname(repoB), dataA, dataB]) removeTemp(dir);
  }
});

test('HI-15: export a skill with its owner from the Skills screen and import it on another profile', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'ade-e2e-share-skill-'));
  const file = join(outDir, 'skill.json');
  const repoA = makeRepo();
  mkdirSync(join(repoA, '.ade', 'skills', 'house-style'), { recursive: true });
  writeFileSync(join(repoA, '.ade', 'skills', 'house-style', 'SKILL.md'), '---\nname: house-style\ndescription: Use when writing code here.\n---\n\nUse two spaces.\n');
  const repoB = makeRepo();
  try {
    const a = await launch(userDataDir());
    await a.page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(a.app, repoA);
    await a.page.keyboard.press('Control+o');
    await expect(a.page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
    await a.page.getByRole('button', { name: 'Skills', exact: true }).click();
    await a.page.getByRole('complementary', { name: 'Skill library' }).getByRole('button', { name: /house-style/ }).click();
    await stubSave(a.app, file);
    await a.page.getByRole('button', { name: 'Export', exact: true }).click();
    const dialog = a.page.getByRole('dialog', { name: 'Export skills' });
    await expect(dialog.getByRole('checkbox', { name: /house-style/ })).toBeChecked();
    await dialog.getByRole('button', { name: 'Export 1 skill' }).click();
    await expect(a.page.getByText(/Exported 1 item to/)).toBeVisible();
    await a.app.close();

    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { items: { kind: string; name: string; owner: { user: string; machine: string } }[] };
    const owner = parsed.items[0]!.owner;
    expect(parsed.items).toMatchObject([{ kind: 'skill', name: 'house-style', location: 'repository' }]);
    expect(owner.user.length * owner.machine.length).toBeGreaterThan(0);

    const b = await launch(userDataDir());
    await b.page.getByRole('button', { name: 'Done' }).click();
    await stubDirectoryPicker(b.app, repoB);
    await b.page.keyboard.press('Control+o');
    await expect(b.page.getByRole('button', { name: 'Switch workspace' })).toContainText('demo-repo');
    await b.page.getByRole('button', { name: 'Skills', exact: true }).click();
    await b.app.evaluate(({ dialog }, p) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as typeof dialog.showOpenDialog;
    }, file);
    await b.page.getByRole('button', { name: 'Import', exact: true }).click();
    const preview = b.page.getByRole('dialog', { name: 'Import from a file' });
    await expect(preview.getByText(`Owner: ${owner.user} on ${owner.machine}`)).toBeVisible();
    await preview.getByRole('button', { name: 'Import 1 item' }).click();
    await expect(b.page.getByText('Import finished: added 1.')).toBeVisible();
    await b.page.getByRole('complementary', { name: 'Skill library' }).getByRole('button', { name: /house-style/ }).click();
    await expect(b.page.getByText(`Owner: ${owner.user} on ${owner.machine}`)).toBeVisible();
    expect(readFileSync(join(repoB, '.ade', 'skills', 'house-style', 'SKILL.md'), 'utf8')).toContain('owner-machine:');
    await b.app.close();
  } finally {
    removeTemp(outDir);
  }
});
