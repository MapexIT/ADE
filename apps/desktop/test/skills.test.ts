import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { excludePaths, isInside, parseSkillMd, renderSkillMd } from '../src/host/skills.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let home: string;
let host: Host;

const ID = {
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
};

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-skills-'));
  repo = join(root, 'repo');
  home = join(root, 'home');
  mkdirSync(repo);
  mkdirSync(home);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo, env: ID });
  host = createHost({
    userData: join(root, 'userData'),
    node: { command: process.execPath, args: [] },
    nodeEnv: {},
    fakeAgentEntry: FAKE_AGENT_ENTRY,
    homeDir: home,
  });
});

afterEach(async () => {
  await host.dispose();
  removeTemp(root);
});

function waitFor<T>(check: () => T | undefined | null | false, timeoutMs = 15_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const v = check();
      if (v) return resolve(v);
      if (Date.now() - started > timeoutMs) return reject(new Error('timed out waiting'));
      setTimeout(tick, 20);
    };
    tick();
  });
}

describe('SKILL.md', () => {
  it('round-trips and reports problems', () => {
    const text = renderSkillMd(
      'release-notes',
      'Use when writing release notes: lists changes by area.',
      '# Steps\n\n1. Read the log.',
    );
    expect(text.startsWith('---\nname: release-notes\ndescription: ')).toBe(true);
    expect(parseSkillMd(text, 'release-notes')).toMatchObject({ name: 'release-notes', problems: [] });
    expect(parseSkillMd('no frontmatter', 'x').problems[0]).toContain('no frontmatter');
    expect(parseSkillMd('---\nname: other\n---\nbody', 'x').problems).toHaveLength(2);
  });

  it('reads a SKILL.md saved with a byte order mark, as Windows editors do', () => {
    const text = `\uFEFF${renderSkillMd('notes', 'Use for notes.', 'Body.')}`.replace(/\n/g, '\r\n');
    expect(parseSkillMd(text, 'notes')).toMatchObject({ name: 'notes', description: 'Use for notes.', problems: [] });
  });
});

describe('skills (SK-01 to SK-05)', () => {
  it('builds repository and personal skills and lists installed ones (SK-02, SK-03)', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    mkdirSync(join(repo, '.claude', 'skills', 'by-hand'), { recursive: true });
    writeFileSync(
      join(repo, '.claude', 'skills', 'by-hand', 'SKILL.md'),
      renderSkillMd('by-hand', 'Hand-made.', 'Body'),
    );

    const saved = await host.handlers['skills.save']({
      workspaceId: ws.id,
      location: 'repository',
      name: 'house-style',
      description: 'Use for code style.',
      body: 'Use tabs.',
      overwrite: false,
    });
    expect(saved).toMatchObject({ id: 'repo:house-style', location: 'repository', problems: [] });
    expect(readFileSync(join(repo, '.ade', 'skills', 'house-style', 'SKILL.md'), 'utf8')).toContain(
      'Use tabs.',
    );
    await expect(
      host.handlers['skills.save']({
        workspaceId: ws.id,
        location: 'repository',
        name: 'house-style',
        description: 'x',
        body: '',
        overwrite: false,
      }),
    ).rejects.toMatchObject({ code: 'exists' });
    await host.handlers['skills.save']({
      workspaceId: null,
      location: 'personal',
      name: 'my-notes',
      description: 'Mine.',
      body: 'Notes.',
      overwrite: false,
    });

    const list = await host.handlers['skills.list']({ workspaceId: ws.id });
    expect(list.map((s) => `${s.location}:${s.name}`)).toEqual([
      'repository:house-style',
      'personal:my-notes',
      'installed:by-hand',
    ]);
    expect(list[2]!.agentFolder).toBe('.claude/skills');
    expect(
      (await host.handlers['skills.read']({ workspaceId: ws.id, id: 'repo:house-style' })).content,
    ).toContain('name: house-style');
  });

  it('finds skills in every CLI folder, nested synced ones and Claude Code plugins (SK-02)', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const put = (dir: string, name: string) => {
      mkdirSync(join(dir, name), { recursive: true });
      writeFileSync(join(dir, name, 'SKILL.md'), renderSkillMd(name, `About ${name}.`, 'Body'));
    };
    put(join(repo, '.gemini', 'skills'), 'repo-gemini');
    put(join(repo, '.opencode', 'skills'), 'repo-opencode');
    put(join(home, '.claude', 'skills'), 'user-claude');
    put(join(home, '.claude', 'skills', 'synced', 'bucket-1'), 'synced-one');
    put(join(home, '.codex', 'skills', '.system'), 'codex-system');
    put(join(home, '.config', 'opencode', 'skills'), 'user-opencode');
    put(join(home, '.gemini', 'skills'), 'user-gemini');
    const plugin = join(home, '.claude', 'plugins', 'cache', 'acme', 'tools', '1.0.0');
    put(join(plugin, 'skills'), 'plugin-skill');
    const elsewhere = join(home, '.claude', 'plugins', 'cache', 'acme', 'other', '1.0.0');
    put(join(elsewhere, 'skills'), 'other-project-skill');
    writeFileSync(
      join(home, '.claude', 'plugins', 'installed_plugins.json'),
      JSON.stringify({
        version: 2,
        plugins: {
          'tools@acme': [{ scope: 'user', installPath: plugin }],
          'other@acme': [{ scope: 'project', installPath: elsewhere, projectPath: join(root, 'another-repo') }],
        },
      }),
    );

    const found = (await host.handlers['skills.list']({ workspaceId: ws.id })).filter((s) => s.location === 'installed');
    const by = Object.fromEntries(found.map((s) => [s.name, { folder: s.agentFolder, readBy: s.readBy }]));
    expect(by).toEqual({
      'repo-opencode': { folder: '.opencode/skills', readBy: ['opencode'] },
      'repo-gemini': { folder: '.gemini/skills', readBy: ['gemini'] },
      'user-claude': { folder: '~/.claude/skills', readBy: ['claude-code', 'opencode'] },
      'synced-one': { folder: '~/.claude/skills', readBy: ['claude-code'] },
      'codex-system': { folder: '~/.codex/skills', readBy: ['codex'] },
      'user-opencode': { folder: '~/.config/opencode/skills', readBy: ['opencode'] },
      'user-gemini': { folder: '~/.gemini/skills', readBy: ['gemini'] },
      'plugin-skill': { folder: 'Claude Code plugin tools', readBy: ['claude-code'] },
    });
    // A nested skill opens like any other.
    const synced = found.find((s) => s.name === 'synced-one')!;
    expect((await host.handlers['skills.read']({ workspaceId: ws.id, id: synced.id })).content).toContain('About synced-one.');
  });

  it('loads skills into one session only, outside the change set (SK-01)', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    await host.handlers['skills.save']({
      workspaceId: ws.id,
      location: 'repository',
      name: 'house-style',
      description: 'Style.',
      body: 'Use tabs.',
      overwrite: false,
    });
    await git(['add', '-A'], { cwd: repo });
    await git(['commit', '-q', '-m', 'skill'], { cwd: repo, env: ID });

    const session = await host.handlers['sessions.create']({
      workspaceId: ws.id,
      agentId: 'fake',
      prompt: [{ type: 'text', text: 'edit a.txt hi' }],
      permissionProfile: 'auto-edit',
      bringChanges: false,
      skills: ['house-style'],
    });
    await waitFor(() => host.repos.sessions.require(session.id).state === 'ready');
    expect(existsSync(join(session.worktreePath!, '.agents', 'skills', 'house-style', 'SKILL.md'))).toBe(
      true,
    );
    const changes = await host.handlers['sessions.changes']({ sessionId: session.id, turnIndex: null });
    expect(changes.map((c) => c.path)).toEqual(['a.txt']);
    expect(
      host.repos.events.list(session.id).some((e) => e.type === 'notice' && e.text.includes('house-style')),
    ).toBe(true);

    const missing = await host.handlers['sessions.create']({
      workspaceId: ws.id,
      agentId: 'fake',
      prompt: [{ type: 'text', text: 'say hi' }],
      permissionProfile: 'ask',
      bringChanges: false,
      skills: ['nope'],
    });
    await waitFor(() => host.repos.sessions.require(missing.id).state === 'interrupted');
    expect(
      host.repos.events.list(missing.id).some((e) => e.type === 'notice' && e.text.includes('nope')),
    ).toBe(true);
  });

  it('syncs a skill to the agents and never touches a hand-installed one (SK-05)', async () => {
    await host.handlers['skills.save']({
      workspaceId: null,
      location: 'personal',
      name: 'my-notes',
      description: 'Mine.',
      body: 'Notes.',
      overwrite: false,
    });
    const synced = await host.handlers['skills.sync']({
      workspaceId: null,
      id: 'personal:my-notes',
      enabled: true,
    });
    expect(synced.syncedTo).toEqual(['claude-code', 'codex', 'opencode', 'gemini']);
    expect(existsSync(join(home, '.claude', 'skills', 'my-notes', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(home, '.agents', 'skills', 'my-notes', 'SKILL.md'))).toBe(true);
    // Synced copies are not listed again as installed.
    expect(
      (await host.handlers['skills.list']({ workspaceId: null })).filter((s) => s.name === 'my-notes'),
    ).toHaveLength(1);

    // Saving again updates the synced copies.
    await host.handlers['skills.save']({
      workspaceId: null,
      location: 'personal',
      name: 'my-notes',
      description: 'Mine.',
      body: 'Updated.',
      overwrite: true,
    });
    expect(readFileSync(join(home, '.claude', 'skills', 'my-notes', 'SKILL.md'), 'utf8')).toContain(
      'Updated.',
    );

    const off = await host.handlers['skills.sync']({
      workspaceId: null,
      id: 'personal:my-notes',
      enabled: false,
    });
    expect(off.syncedTo).toEqual([]);
    expect(existsSync(join(home, '.claude', 'skills', 'my-notes'))).toBe(false);

    mkdirSync(join(home, '.claude', 'skills', 'my-notes'), { recursive: true });
    writeFileSync(
      join(home, '.claude', 'skills', 'my-notes', 'SKILL.md'),
      renderSkillMd('my-notes', 'By hand.', 'x'),
    );
    await expect(
      host.handlers['skills.sync']({ workspaceId: null, id: 'personal:my-notes', enabled: true }),
    ).rejects.toMatchObject({ code: 'exists' });
    expect(readFileSync(join(home, '.claude', 'skills', 'my-notes', 'SKILL.md'), 'utf8')).toContain(
      'By hand.',
    );
  });

  it('saving a repository skill leaves the synced copy of a personal one with the same name alone (SK-05)', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    await host.handlers['skills.save']({ workspaceId: ws.id, location: 'personal', name: 'twin', description: 'Mine.', body: 'Personal notes.', overwrite: false });
    await host.handlers['skills.sync']({ workspaceId: ws.id, id: 'personal:twin', enabled: true });
    const saved = await host.handlers['skills.save']({ workspaceId: ws.id, location: 'repository', name: 'twin', description: 'Ours.', body: 'Team notes.', overwrite: false });
    expect(saved.syncedTo).toEqual([]);
    const copy = join(home, '.claude', 'skills', 'twin', 'SKILL.md');
    expect(readFileSync(copy, 'utf8')).toContain('Personal notes.');
    await expect(host.handlers['skills.sync']({ workspaceId: ws.id, id: 'repo:twin', enabled: true })).rejects.toMatchObject({ code: 'exists' });
    await host.handlers['skills.sync']({ workspaceId: ws.id, id: 'repo:twin', enabled: false });
    expect(readFileSync(copy, 'utf8')).toContain('Personal notes.');
  });

  it('syncs to no folder when one of them holds a hand-installed skill of the same name (SK-05)', async () => {
    await host.handlers['skills.save']({ workspaceId: null, location: 'personal', name: 'clash', description: 'Mine.', body: 'Notes.', overwrite: false });
    // Only the second folder (~/.agents/skills) holds a skill ADE did not install.
    mkdirSync(join(home, '.agents', 'skills', 'clash'), { recursive: true });
    writeFileSync(join(home, '.agents', 'skills', 'clash', 'SKILL.md'), renderSkillMd('clash', 'By hand.', 'x'));
    await expect(host.handlers['skills.sync']({ workspaceId: null, id: 'personal:clash', enabled: true })).rejects.toMatchObject({ code: 'exists' });
    expect(existsSync(join(home, '.claude', 'skills', 'clash'))).toBe(false);
    const listed = (await host.handlers['skills.list']({ workspaceId: null })).find((s) => s.id === 'personal:clash');
    expect(listed?.syncedTo).toEqual([]);
  });

  it('drafts a skill with an agent in a normal session (SK-04)', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const session = await host.handlers['skills.draft']({
      workspaceId: ws.id,
      agentId: 'fake',
      name: 'triage',
      description: 'How we triage bugs.',
    });
    expect(session.title).toBe('Draft skill: triage');
    const first = await waitFor(() =>
      host.repos.events.list(session.id).find((e) => e.type === 'user.message'),
    );
    expect(
      first?.type === 'user.message' && first.content[0]?.type === 'text' && first.content[0].text,
    ).toContain('.ade/skills/triage/SKILL.md');
  });
});

describe('skills written by hand', () => {
  const skill = (dir: string, front: string) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'SKILL.md'), `---\n${front}\n---\nBody\n`);
  };

  it('finds a skill that is linked in, and syncs its files rather than the link', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    skill(join(root, 'elsewhere', 'linked'), 'name: linked\ndescription: Kept in a repository of its own.');
    mkdirSync(join(repo, '.ade', 'skills'), { recursive: true });
    symlinkSync(join(root, 'elsewhere', 'linked'), join(repo, '.ade', 'skills', 'linked'), 'junction');
    expect((await host.handlers['skills.list']({ workspaceId: ws.id })).map((s) => s.id)).toContain('repo:linked');
    await host.handlers['skills.sync']({ workspaceId: ws.id, id: 'repo:linked', enabled: true });
    const copy = join(home, '.claude', 'skills', 'linked');
    expect(lstatSync(copy).isSymbolicLink()).toBe(false);
    expect(existsSync(join(root, 'elsewhere', 'linked', '.ade-managed'))).toBe(false);
  });

  it('an edit writes to the folder of that skill, never over another one with its name', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    const folder = (name: string) => join(repo, '.ade', 'skills', name);
    skill(folder('copied'), 'name: deploy\ndescription: A copy.');
    skill(folder('deploy'), 'name: deploy\ndescription: The first.');
    const copied = (await host.handlers['skills.list']({ workspaceId: ws.id })).find((s) => s.id === 'repo:copied')!;
    const saved = await host.handlers['skills.save']({ workspaceId: ws.id, location: 'repository', id: copied.id, name: 'deploy', description: 'Changed.', body: 'Steps.', overwrite: true });
    expect(saved.id).toBe(copied.id);
    expect(readFileSync(join(folder('copied'), 'SKILL.md'), 'utf8')).toContain('Changed.');
    expect(readFileSync(join(folder('deploy'), 'SKILL.md'), 'utf8')).toContain('The first.');
  });

  it('keeps the rest of the frontmatter when a skill is edited', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    skill(join(repo, '.ade', 'skills', 'deploy'), 'name: deploy\ndescription: Old.\nallowed-tools: Read, Grep\nmetadata:\n  team: web');
    await host.handlers['skills.save']({ workspaceId: ws.id, location: 'repository', name: 'deploy', description: 'New.', body: 'Steps.', overwrite: true });
    const text = readFileSync(join(repo, '.ade', 'skills', 'deploy', 'SKILL.md'), 'utf8');
    expect(text).toContain('description: New.');
    expect(text).toContain('allowed-tools: Read, Grep');
    expect(text).toContain('team: web');
  });

  it('does not sync a skill whose name leads out of the skills folder', async () => {
    const ws = await host.handlers['workspace.open']({ path: repo });
    skill(join(repo, '.ade', 'skills', 'odd'), 'name: ../../outside\ndescription: Odd.');
    await expect(host.handlers['skills.sync']({ workspaceId: ws.id, id: 'repo:odd', enabled: true })).rejects.toThrow(/cannot be a folder name/);
    expect(existsSync(join(home, 'outside'))).toBe(false);
  });
});

describe('excludePaths (SK-01)', () => {
  it('keeps one ADE block in the exclude file however many sessions load skills', async () => {
    await excludePaths(repo, ['.claude/skills/a']);
    await excludePaths(repo, ['.claude/skills/b']);
    await excludePaths(repo, ['.claude/skills/a']);
    const exclude = readFileSync(join(repo, '.git', 'info', 'exclude'), 'utf8');
    expect(exclude.split('# >>> ADE skills').length - 1).toBe(1);
    expect(exclude).toContain('/.claude/skills/a/\n/.claude/skills/b/\n# <<< ADE skills');
  });

  it('merges the copies earlier versions appended into one block', async () => {
    const file = join(repo, '.git', 'info', 'exclude');
    const old = (p: string) => `# >>> ADE skills (copied into session worktrees)\n/${p}/\n# <<< ADE skills\n`;
    writeFileSync(file, `# mine\n*.log\n${old('.claude/skills/a')}${old('.agents/skills/b')}`);
    await excludePaths(repo, ['.claude/skills/c']);
    expect(readFileSync(file, 'utf8')).toBe('# mine\n*.log\n# >>> ADE skills (copied into session worktrees)\n/.agents/skills/b/\n/.claude/skills/a/\n/.claude/skills/c/\n# <<< ADE skills\n');
  });
});

describe('isInside (HI-15)', () => {
  it('refuses a target on another Windows drive', () => {
    const dir = 'C:\\Users\\me\\skills\\notes';
    const escaped = win32.resolve(dir, 'x', 'Q:', 'escaped.txt');
    expect(escaped.toUpperCase().startsWith('Q:')).toBe(true);
    expect(win32.relative(dir, escaped).startsWith('..')).toBe(false);
    expect(isInside(dir, escaped, win32)).toBe(false);
  });

  it('accepts files in the folder and refuses the folder itself and its parents', () => {
    const dir = 'C:\\Users\\me\\skills\\notes';
    expect(isInside(dir, win32.resolve(dir, 'templates', 'a.md'), win32)).toBe(true);
    expect(isInside(dir, win32.resolve(dir, '..notes'), win32)).toBe(true);
    expect(isInside(dir, dir, win32)).toBe(false);
    expect(isInside(dir, 'C:\\Users\\me\\skills\\notes-other\\a.md', win32)).toBe(false);
    expect(isInside(dir, 'C:\\Users\\me\\a.md', win32)).toBe(false);
    expect(isInside('/home/me/skills/notes', '/home/me/skills/notes/a/b.md', posix)).toBe(true);
    expect(isInside('/home/me/skills/notes', '/home/me/x.md', posix)).toBe(false);
  });
});
