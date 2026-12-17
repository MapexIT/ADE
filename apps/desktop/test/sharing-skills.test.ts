import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXPORT_FORMAT, parseExport, type ExportItemOf } from '@ade/contracts';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { localOwner } from '../src/host/sharing.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
const hosts: Host[] = [];

async function workspace(name: string) {
  const repo = join(root, name);
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'init'], { cwd: repo });
  const userData = join(root, `${name}-data`);
  const host = createHost({ userData, node: { command: process.execPath, args: [] }, nodeEnv: {}, homeDir: join(root, `${name}-home`) });
  hosts.push(host);
  const ws = await host.handlers['workspace.open']({ path: repo });
  return { repo: ws.rootPath, host, ws, personal: join(userData, 'skills') };
}

const save = (host: Host, workspaceId: string, location: 'repository' | 'personal', name: string, body = 'Do the thing.') =>
  host.handlers['skills.save']({ workspaceId, location, name, description: `Use for ${name}.`, body, overwrite: false });

const envelope = (items: unknown[]) => JSON.stringify({ format: EXPORT_FORMAT, version: 1, exportedAt: new Date().toISOString(), items });
const skillItem = (over: Partial<ExportItemOf<'skill'>> = {}): ExportItemOf<'skill'> => ({
  kind: 'skill',
  name: 'release-notes',
  description: 'Use when writing release notes.',
  body: 'Write them short.',
  location: 'personal',
  owner: { user: 'alex', machine: 'LAPTOP-7' },
  files: [{ path: 'templates/notes.md', content: '# Notes\n' }],
  ...over,
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ade-share-skills-'));
});

afterEach(async () => {
  for (const h of hosts.splice(0)) await h.dispose();
  removeTemp(root);
});

describe('sharing skills (HI-15)', () => {
  it('says which skill cannot be shared instead of writing a file nobody can import', async () => {
    const { host, ws, repo } = await workspace('a');
    mkdirSync(join(repo, '.ade', 'skills', 'My Skill'), { recursive: true });
    writeFileSync(join(repo, '.ade', 'skills', 'My Skill', 'SKILL.md'), '---\nname: My Skill\ndescription: Mine.\n---\nBody\n');
    await expect(host.handlers['sharing.export']({ workspaceId: ws.id, kinds: ['skill'] })).rejects.toThrow(/"My Skill" cannot be shared\. name: use lower-case/);
  });

  it('exports library skills with their text files and the local owner, never installed ones', async () => {
    const { host, ws, repo, personal } = await workspace('a');
    await save(host, ws.id, 'repository', 'code-review', `Read ${join(repo, 'docs')} first.`);
    await save(host, ws.id, 'personal', 'my-style');
    mkdirSync(join(repo, '.ade', 'skills', 'code-review', 'scripts'), { recursive: true });
    writeFileSync(join(repo, '.ade', 'skills', 'code-review', 'scripts', 'check.sh'), 'echo ok\n');
    writeFileSync(join(repo, '.ade', 'skills', 'code-review', 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
    // A skill another tool installed stays out.
    mkdirSync(join(repo, '.claude', 'skills', 'theirs'), { recursive: true });
    writeFileSync(join(repo, '.claude', 'skills', 'theirs', 'SKILL.md'), '---\nname: theirs\ndescription: Not ours.\n---\nBody\n');

    expect((await host.handlers['sharing.counts']({ workspaceId: ws.id })).skill).toBe(2);
    const out = await host.handlers['sharing.export']({ workspaceId: ws.id, kinds: ['skill'] });
    expect(out.count).toBe(2);
    expect(out.fileName).toMatch(/^ade-skill-\d{4}-\d{2}-\d{2}\.json$/);
    expect(out.content).not.toContain(repo);
    expect(out.content).not.toContain(personal);
    const parsed = parseExport(out.content);
    if (!parsed.ok) throw new Error(parsed.error);
    const owner = localOwner();
    expect(owner.user.length).toBeGreaterThan(0);
    expect(owner.machine.length).toBeGreaterThan(0);
    expect(parsed.envelope.items).toEqual([
      {
        kind: 'skill',
        name: 'code-review',
        description: 'Use for code-review.',
        body: expect.stringMatching(/^Read \.[\\/]docs first\.$/),
        location: 'repository',
        owner,
        files: [{ path: 'scripts/check.sh', content: 'echo ok\n' }],
      },
      { kind: 'skill', name: 'my-style', description: 'Use for my-style.', body: 'Do the thing.', location: 'personal', owner, files: [] },
    ]);

    // Narrowed to one skill, the file is named after it.
    const one = await host.handlers['sharing.export']({ workspaceId: ws.id, kinds: ['skill'], skillIds: ['personal:my-style'] });
    expect([one.count, one.fileName.startsWith('ade-my-style-')]).toEqual([1, true]);
  });

  it('imports into the library it came from, keeps the owner and shows it, and re-exports with the same owner', async () => {
    const b = await workspace('b');
    const content = envelope([skillItem(), skillItem({ name: 'repo-rules', location: 'repository', files: [] })]);
    const preview = await b.host.handlers['sharing.preview']({ workspaceId: b.ws.id, content });
    expect(preview.items.map((i) => [i.kind, i.name, i.conflict, i.owner])).toEqual([
      ['skill', 'release-notes', null, { user: 'alex', machine: 'LAPTOP-7' }],
      ['skill', 'repo-rules', null, { user: 'alex', machine: 'LAPTOP-7' }],
    ]);
    expect(existsSync(join(b.personal, 'release-notes'))).toBe(false);
    const result = await b.host.handlers['sharing.import']({ workspaceId: b.ws.id, content, decisions: preview.items.map((i) => ({ index: i.index, resolution: 'add' })) });
    expect(result).toEqual({ added: 2, replaced: 0, skipped: 0 });

    const md = readFileSync(join(b.personal, 'release-notes', 'SKILL.md'), 'utf8');
    expect(md).toContain('name: release-notes');
    expect(md).toMatch(/metadata:\n\s+owner: alex\n\s+owner-machine: LAPTOP-7/);
    expect(readFileSync(join(b.personal, 'release-notes', 'templates', 'notes.md'), 'utf8')).toBe('# Notes\n');
    expect(existsSync(join(b.repo, '.ade', 'skills', 'repo-rules', 'SKILL.md'))).toBe(true);

    const list = await b.host.handlers['skills.list']({ workspaceId: b.ws.id });
    expect(list.find((s) => s.id === 'personal:release-notes')).toMatchObject({ owner: { user: 'alex', machine: 'LAPTOP-7' }, problems: [] });

    // Editing it keeps the owner; sharing it on keeps the original owner too.
    await b.host.handlers['skills.save']({ workspaceId: b.ws.id, location: 'personal', name: 'release-notes', description: 'Changed.', body: 'New body.', overwrite: true });
    expect((await b.host.handlers['skills.list']({ workspaceId: b.ws.id })).find((s) => s.id === 'personal:release-notes')?.owner).toEqual({ user: 'alex', machine: 'LAPTOP-7' });
    const again = parseExport((await b.host.handlers['sharing.export']({ workspaceId: b.ws.id, kinds: ['skill'], skillIds: ['personal:release-notes'] })).content);
    if (!again.ok) throw new Error(again.error);
    expect(again.envelope.items[0]).toMatchObject({ description: 'Changed.', owner: { user: 'alex', machine: 'LAPTOP-7' }, files: [{ path: 'templates/notes.md' }] });
  });

  it('keeps what the frontmatter sets, and says so before the import', async () => {
    const a = await workspace('a');
    const dir = join(a.personal, 'guarded');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'SKILL.md'), '---\nname: guarded\ndescription: Only by hand.\ndisable-model-invocation: true\nallowed-tools: [Read, Grep]\n---\n\nSteps.\n');
    const { content } = await a.host.handlers['sharing.export']({ workspaceId: a.ws.id, kinds: ['skill'] });
    const b = await workspace('b');
    const preview = await b.host.handlers['sharing.preview']({ workspaceId: b.ws.id, content });
    expect(preview.items[0]!.settings).toEqual(['disable-model-invocation: true', 'allowed-tools: ["Read","Grep"]']);
    await b.host.handlers['sharing.import']({ workspaceId: b.ws.id, content, decisions: [{ index: 0, resolution: 'add' }] });
    const text = readFileSync(join(b.personal, 'guarded', 'SKILL.md'), 'utf8');
    expect(text).toContain('disable-model-invocation: true');
    expect(text).toContain('allowed-tools:');
  });

  it('keeps both under a valid skill name, and replace swaps the whole folder in place', async () => {
    const { host, ws, repo } = await workspace('a');
    await save(host, ws.id, 'repository', 'release-notes', 'Local version.');
    writeFileSync(join(repo, '.ade', 'skills', 'release-notes', 'old.txt'), 'old\n');
    const content = envelope([skillItem()]);

    const preview = await host.handlers['sharing.preview']({ workspaceId: ws.id, content });
    expect(preview.items[0]).toMatchObject({ conflict: 'release-notes', canKeepBoth: true, renamed: 'release-notes-imported' });
    await host.handlers['sharing.import']({ workspaceId: ws.id, content, decisions: [{ index: 0, resolution: 'keep-both' }] });
    const kept = readFileSync(join(root, 'a-data', 'skills', 'release-notes-imported', 'SKILL.md'), 'utf8');
    expect(kept).toContain('name: release-notes-imported');
    expect((await host.handlers['sharing.preview']({ workspaceId: ws.id, content })).items[0]!.renamed).toBe('release-notes-imported-2');

    // Replace writes where the clashing skill lives (the repository here), and drops its old files.
    const res = await host.handlers['sharing.import']({ workspaceId: ws.id, content, decisions: [{ index: 0, resolution: 'replace' }] });
    expect(res).toEqual({ added: 0, replaced: 1, skipped: 0 });
    const dir = join(repo, '.ade', 'skills', 'release-notes');
    expect(readFileSync(join(dir, 'SKILL.md'), 'utf8')).toContain('Write them short.');
    expect(existsSync(join(dir, 'old.txt'))).toBe(false);
    expect(existsSync(join(dir, 'templates', 'notes.md'))).toBe(true);
    expect(existsSync(join(root, 'a-data', 'skills', 'release-notes'))).toBe(false);
  });

  it('refuses files that leave the skill folder, bad names and a missing owner before changing anything', async () => {
    const { host, ws, personal } = await workspace('a');
    const cases: [unknown, string][] = [
      [skillItem({ files: [{ path: '../evil.txt', content: 'x' }] }), 'files.0.path'],
      [skillItem({ files: [{ path: 'C:/evil.txt', content: 'x' }] }), 'files.0.path'],
      [skillItem({ files: [{ path: 'SKILL.md', content: 'x' }] }), 'files.0.path'],
      [skillItem({ name: 'Bad Name' }), 'name'],
      [{ ...skillItem(), owner: undefined }, 'owner'],
    ];
    for (const [item, where] of cases) {
      await expect(host.handlers['sharing.preview']({ workspaceId: ws.id, content: envelope([item]) })).rejects.toMatchObject({
        code: 'invalid_export',
        message: expect.stringContaining(`Item 1 (skills) is not valid: ${where}`),
      });
    }
    expect(existsSync(personal)).toBe(false);
  });
});
