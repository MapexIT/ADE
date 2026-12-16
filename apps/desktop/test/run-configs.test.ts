import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createHost } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

describe('CR-16 deleting run configurations', () => {
  it('deletes a configuration you added, hides a detected one until restored', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ade-runcfg-'));
    const repo = join(root, 'repo');
    mkdirSync(repo);
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { test: 'vitest', build: 'tsc' } }));
    execFileSync('git', ['init', '-q', '-b', 'main'], { windowsHide: true, cwd: repo });
    const host = createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {} });
    try {
      const h = host.handlers;
      const workspaceId = (await h['workspace.open']({ path: repo })).id;
      // Asking again, as every visit to the page does, gives the same configurations the same ids.
      expect(await h['runs.configs']({ workspaceId })).toEqual(await h['runs.configs']({ workspaceId }));
      const mine = await h['runs.saveConfig']({ workspaceId, name: 'Lint', command: ['pnpm', 'lint'], cwd: '.' });

      const names = async () => (await h['runs.configs']({ workspaceId })).map((c) => c.name).sort();
      expect(await names()).toEqual(['Lint', 'npm build', 'npm test']);

      // Yours: removed for good.
      expect(await h['runs.deleteConfig']({ workspaceId, id: mine.id })).toEqual({ removed: 'deleted' });
      expect(await names()).toEqual(['npm build', 'npm test']);

      // Detected: hidden, and detection does not bring it back.
      const test = (await h['runs.configs']({ workspaceId })).find((c) => c.name === 'npm test')!;
      expect(await h['runs.deleteConfig']({ workspaceId, id: test.id })).toEqual({ removed: 'hidden' });
      expect(await names()).toEqual(['npm build']);
      expect(await h['runs.hiddenConfigs']({ workspaceId })).toEqual({ count: 1 });

      // A configuration that is gone cannot be deleted twice.
      await expect(h['runs.deleteConfig']({ workspaceId, id: test.id })).rejects.toThrow('no longer exists');

      expect(await h['runs.restoreConfigs']({ workspaceId })).toEqual({ restored: 1 });
      expect(await names()).toEqual(['npm build', 'npm test']);
      expect(await h['runs.hiddenConfigs']({ workspaceId })).toEqual({ count: 0 });
    } finally {
      await host.dispose();
      removeTemp(root);
    }
  });
});
