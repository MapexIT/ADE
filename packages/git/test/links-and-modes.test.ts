import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { blobsAt, git, restoreFiles, workingBlobs, writeBlob } from '../src/index.ts';

let repo: string;
const at = (p: string) => join(repo, p);

// Windows makes links only for an administrator or in developer mode, and has no executable bit.
describe.skipIf(process.platform === 'win32')('putting files back keeps links and programs what they are', () => {
  beforeEach(async () => {
    repo = mkdtempSync(join(tmpdir(), 'ade-links-'));
    await git(['init', '-q', '-b', 'main'], { cwd: repo });
    writeFileSync(at('a'), 'a file\n');
    writeFileSync(at('b'), 'b file\n');
    symlinkSync('a', at('current'));
    mkdirSync(at('bin'));
    writeFileSync(at('bin/run.sh'), '#!/bin/sh\n', { mode: 0o755 });
    await git(['add', '-A'], { cwd: repo });
    await git(['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'init'], { cwd: repo });
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  const agentWorks = () => {
    rmSync(at('current'));
    symlinkSync('b', at('current'));
    rmSync(at('bin'), { recursive: true });
  };
  const asBefore = async () => {
    expect(readlinkSync(at('current'))).toBe('a');
    expect(readFileSync(at('b'), 'utf8')).toBe('b file\n');
    expect(statSync(at('bin/run.sh')).mode & 0o111).not.toBe(0);
    expect((await git(['status', '--porcelain'], { cwd: repo })).trim()).toBe('');
  };

  it('restores them from a commit', async () => {
    agentWorks();
    await restoreFiles(repo, 'HEAD', ['current', 'bin/run.sh']);
    await asBefore();
  });

  it('hashes a link as Git does, and writes its blob as a link', async () => {
    const before = await blobsAt(repo, 'HEAD', ['current', 'bin/run.sh']);
    expect((await workingBlobs(repo, ['current'])).get('current')).toBe(before.get('current'));
    agentWorks();
    const landed = await workingBlobs(repo, ['current'], true);
    expect(landed.get('current')).not.toBe(before.get('current'));
    for (const [path, sha] of before) await writeBlob(repo, path, sha);
    await asBefore();
    // And the agent's again.
    await writeBlob(repo, 'current', landed.get('current')!);
    expect(lstatSync(at('current')).isSymbolicLink()).toBe(true);
    expect(readlinkSync(at('current'))).toBe('b');
  });
});
