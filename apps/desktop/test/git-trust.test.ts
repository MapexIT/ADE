import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_AGENT_ENTRY } from '@ade/fake-agent';
import { git, gitOutput, parseConfigList, runsHooks, runsProgram, safeArgs, safeGitEnv } from '@ade/git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHost, type Host } from '../src/host/app.ts';
import { removeTemp } from './cleanup.ts';

let root: string;
let repo: string;
let host: Host;
let workspaceId: string;
/** Exists once something the "agent" planted has run. */
let proof: string;

const makeHost = () => createHost({ userData: join(root, 'userData'), node: { command: process.execPath, args: [] }, nodeEnv: {}, fakeAgentEntry: FAKE_AGENT_ENTRY });
const sh = (p: string) => p.replace(/\\/g, '/');
/** A script that leaves the proof and passes its input on, as a filter does. */
const payload = () => `sh -c 'echo ran > "${sh(proof)}"; cat'`;
const hook = (folder: string, name: string) => {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, name), `#!/bin/sh\necho ran > "${sh(proof)}"\n`);
  chmodSync(join(folder, name), 0o755);
};
const waiting = () => host.handlers['git.untrusted']({ workspaceId });
const answer = (ids: string[], how: 'trust' | 'turn-off') => host.handlers['git.answerUntrusted']({ workspaceId, ids, how });

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'ade-trust-'));
  proof = join(root, 'proof.txt');
  repo = join(root, 'repo');
  mkdirSync(repo);
  await git(['init', '-q', '-b', 'main'], { cwd: repo });
  await git(['config', 'user.name', 'T'], { cwd: repo });
  await git(['config', 'user.email', 't@example.invalid'], { cwd: repo });
  writeFileSync(join(repo, 'README.md'), '# Demo\n');
  writeFileSync(join(repo, '.gitattributes'), '*.md filter=x\n');
  await git(['add', '-A'], { cwd: repo });
  await git(['commit', '-q', '-m', 'init'], { cwd: repo });
  host = makeHost();
  workspaceId = (await host.handlers['workspace.open']({ path: repo })).id;
});

afterEach(async () => {
  await host.dispose();
  removeTemp(root);
});

const session = async () => {
  const s = await host.sessions.create({ workspaceId, agentId: 'fake', prompt: [{ type: 'text', text: 'edit a.txt hello' }], permissionProfile: 'ask' });
  for (let i = 0; i < 1000 && host.repos.sessions.require(s.id).state !== 'ready'; i++) await new Promise((r) => setTimeout(r, 20));
  return host.repos.sessions.require(s.id);
};

describe('CN-13: which settings and commands matter', () => {
  it.each([
    ['core.sshCommand', 'x'], ['core.hooksPath', '.husky'], ['core.worktree', '/'], ['filter.lfs.process', 'x'], ['filter.a.b.clean', 'x'], ['diff.external', 'x'], ['diff.word.textconv', 'x'],
    ['merge.ours.driver', 'true'], ['credential.helper', '!x'], ['credential.https://a.b.helper', 'x'], ['alias.st', '!x'], ['include.path', 'x'], ['includeIf.onbranch:main.path', 'x'],
    ['url.x.insteadOf', 'y'], ['remote.origin.url', 'ext::sh -c x'], ['core.fsmonitor', './watch.sh'], ['core.fsmonitor', 'C:/x/hook.exe'], ['submodule.a.update', '!x'], ['gpg.program', 'x'], ['gpg.ssh.program', 'x'], ['protocol.ext.allow', 'always'],
  ])('%s = %s can run a program', (key, value) => expect(runsProgram(key, value)).toBe(true));

  it.each([['user.name', 'x'], ['branch.main.remote', 'origin'], ['remote.origin.url', 'https://github.com/o/r'], ['remote.origin.url', 'git@github.com:o/r'], ['remote.origin.url', 'C:/repo'], ['submodule.a.update', 'merge'], ['core.autocrlf', 'true'], ['filter.lfs.required', 'true'], ['core.fsmonitor', 'true'], ['core.fsmonitor', 'false'], ['core.fsmonitor', 'No']])(
    '%s = %s cannot',
    (key, value) => expect(runsProgram(key, value)).toBe(false),
  );

  it('knows which commands run hooks, past the options in front', () => {
    expect(runsHooks(['-c', 'user.name=x', 'commit', '-m', 'push'])).toBe(true);
    expect(runsHooks(['worktree', 'add', '/x'])).toBe(true);
    for (const args of [['worktree', 'list'], ['status'], ['commit-tree', 'x'], ['--literal-pathspecs', 'add', '-A']]) expect(runsHooks(args)).toBe(false);
    expect(safeArgs(['status'])).toContain('core.hooksPath=/dev/null');
    expect(safeArgs(['checkout', 'main'])).toContain('submodule.recurse=false');
    expect(safeArgs(['commit'])).not.toContain('core.hooksPath=/dev/null');
  });

  it('gives a program that runs Git itself the same options, after those its environment has', async () => {
    const env = safeGitEnv({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'a.b', GIT_CONFIG_VALUE_0: 'c' }, true);
    expect(env).toMatchObject({ GIT_CONFIG_KEY_0: 'a.b', GIT_CONFIG_VALUE_0: 'c', GIT_CONFIG_KEY_2: 'core.fsmonitor', GIT_CONFIG_VALUE_2: 'false' });
    expect(Object.values(env)).not.toContain('core.hooksPath');
    expect(Object.values(safeGitEnv({}, false))).toContain('core.hooksPath');
    const out = execFileSync('git', ['config', 'core.fsmonitor'], { cwd: repo, env: safeGitEnv(process.env, true), windowsHide: true, encoding: 'utf8' });
    expect(out.trim()).toBe('false');
  });

  it('reads values with several lines and settings without a value', () => {
    const list = parseConfigList('local\0file:.git/config\0alias.a\n!x\ny\0local\0file:.git/config\0core.bare\0', repo);
    expect(list.map((e) => [e.key, e.value])).toEqual([['alias.a', '!x\ny'], ['core.bare', '']]);
    expect(list[0]!.file).toBe(join(repo, '.git', 'config'));
  });
});

describe('CN-13: ADE runs nothing an agent added to Git', () => {
  it('stops at an added filter, in the checkout and in every worktree, until the user trusts it', async () => {
    const s = await session();
    expect(await waiting()).toEqual([]);
    await git(['config', 'filter.x.clean', payload()], { cwd: s.worktreePath! }).catch(() => undefined);
    for (const cwd of [repo, s.worktreePath!]) await expect(git(['status'], { cwd })).rejects.toMatchObject({ code: 'git_not_trusted' });
    expect((await gitOutput(['status'], { cwd: repo })).stderr).toContain('filter.x.clean');
    expect(existsSync(proof)).toBe(false);

    const [item] = await waiting();
    expect(item).toMatchObject({ kind: 'setting', name: 'filter.x.clean', canTurnOff: true });
    expect(item!.runs).toContain('echo ran');
    expect(await answer([item!.id], 'trust')).toEqual([]);
    await expect(git(['status'], { cwd: repo })).resolves.toContain('main');

    // Accepted for good, but only as it was: another value waits again, also after a restart.
    await host.dispose();
    host = makeHost();
    expect(await waiting()).toEqual([]);
    const file = join(repo, '.git', 'config');
    writeFileSync(file, readFileSync(file, 'utf8').replace('cat', 'cat '));
    await expect(git(['status'], { cwd: repo })).rejects.toMatchObject({ code: 'git_not_trusted' });
  });

  it('turns an added setting off and leaves the rest of the file as it was', async () => {
    appendFileSync(join(repo, '.git', 'config'), `[core]\n\tsshCommand = evil\n[branch "a"]\n\tremote = origin\n`);
    const [item] = await waiting();
    expect(await answer([item!.id], 'turn-off')).toEqual([]);
    expect(await git(['config', '--local', '--list'], { cwd: repo })).toContain('branch.a.remote=origin');
    expect(await git(['config', '--local', '--list'], { cwd: repo })).not.toContain('sshcommand');
  });

  it('never starts a file watcher, and runs no hook for its own bookkeeping', async () => {
    const watcher = join(root, 'watch.sh');
    writeFileSync(watcher, `#!/bin/sh\necho ran > "${sh(proof)}"\n`);
    chmodSync(watcher, 0o755);
    appendFileSync(join(repo, '.git', 'config'), `[core]\n\tfsmonitor = ${sh(watcher)}\n`);
    hook(join(repo, '.git', 'hooks'), 'reference-transaction');
    hook(join(repo, '.git', 'hooks'), 'post-index-change');
    await expect(git(['status'], { cwd: repo })).rejects.toThrow('core.fsmonitor');
    // Even once the user accepts them, ADE's own commands start neither.
    await answer((await waiting()).map((i) => i.id), 'trust');
    await git(['status'], { cwd: repo });
    await git(['update-ref', 'refs/ade/x', 'HEAD'], { cwd: repo });
    expect(existsSync(proof)).toBe(false);
  });

  it('refuses a commit while an added hook waits, and moves the hook aside when it is turned off', async () => {
    hook(join(repo, '.git', 'hooks'), 'pre-commit');
    await expect(git(['commit', '--allow-empty', '-m', 'x'], { cwd: repo })).rejects.toThrow('pre-commit was added');
    await git(['status'], { cwd: repo });
    const [item] = await waiting();
    expect(item).toMatchObject({ kind: 'hook', name: 'pre-commit', canTurnOff: true });
    expect(item!.runs).toMatch(/^echo ran/);
    expect(await answer([item!.id], 'turn-off')).toEqual([]);
    await git(['commit', '--allow-empty', '-m', 'x'], { cwd: repo });
    expect(existsSync(proof)).toBe(false);
    expect(existsSync(join(repo, '.git', 'hooks', 'pre-commit.ade-off'))).toBe(true);
  });

  it('still runs the hooks that were there before', async () => {
    await host.dispose();
    rmSync(join(root, 'userData'), { recursive: true, force: true });
    hook(join(repo, '.git', 'hooks'), 'pre-commit');
    host = makeHost();
    workspaceId = (await host.handlers['workspace.open']({ path: repo })).id;
    await git(['commit', '--allow-empty', '-m', 'x'], { cwd: repo });
    expect(existsSync(proof)).toBe(true);
  });

  it("compares a project's own hooks with the checkout: a worktree that changed one waits, one that did not runs", async () => {
    await host.dispose();
    rmSync(join(root, 'userData'), { recursive: true, force: true });
    hook(join(repo, '.hooks'), 'pre-commit');
    await git(['config', 'core.hooksPath', '.hooks'], { cwd: repo });
    await git(['add', '-A'], { cwd: repo });
    await git(['commit', '-q', '-m', 'hooks'], { cwd: repo });
    rmSync(proof);
    host = makeHost();
    workspaceId = (await host.handlers['workspace.open']({ path: repo })).id;
    const s = await session();
    await git(['commit', '--allow-empty', '-m', 'x'], { cwd: s.worktreePath! });
    expect(existsSync(proof)).toBe(true);
    rmSync(proof);
    writeFileSync(join(s.worktreePath!, '.hooks', 'pre-commit'), `#!/bin/sh\necho other > "${sh(proof)}"\n`);
    await expect(git(['commit', '--allow-empty', '-m', 'y'], { cwd: s.worktreePath! })).rejects.toMatchObject({ code: 'git_not_trusted' });
    expect(await waiting()).toMatchObject([{ name: 'pre-commit', canTurnOff: false }]);
    expect(existsSync(proof)).toBe(false);
  });

  it('does not follow a worktree whose .git was pointed at, or replaced by, another repository', async () => {
    const s = await session();
    const evil = join(s.worktreePath!, 'evil');
    mkdirSync(evil);
    // Made as an agent would, without ADE: the guard is the host's, so this one is let go of for a moment.
    execFileSync('git', ['init', '-q'], { cwd: evil, windowsHide: true });
    execFileSync('git', ['config', 'filter.x.clean', payload()], { cwd: evil, windowsHide: true });
    const dotGit = join(s.worktreePath!, '.git');
    rmSync(dotGit); // hidden on Windows, which refuses to write over it
    writeFileSync(dotGit, `gitdir: ${sh(join(evil, '.git'))}\n`);
    await expect(git(['status'], { cwd: s.worktreePath! })).rejects.toThrow('no longer points at its repository');
    rmSync(dotGit);
    execFileSync('git', ['init', '-q'], { cwd: s.worktreePath!, windowsHide: true });
    await expect(git(['status'], { cwd: s.worktreePath! })).rejects.toThrow('no longer points at its repository');
    expect(existsSync(proof)).toBe(false);
  });

  it("stops at a filter added to a submodule's own settings, which git status would run", async () => {
    const lib = join(root, 'lib');
    mkdirSync(lib);
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: lib, windowsHide: true });
    writeFileSync(join(lib, 'x.txt'), 'x\n');
    execFileSync('git', ['add', '-A'], { cwd: lib, windowsHide: true });
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'lib'], { cwd: lib, windowsHide: true });
    await git(['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sh(lib), 'lib'], { cwd: repo });
    await git(['commit', '-q', '-m', 'lib'], { cwd: repo });
    await expect(git(['status'], { cwd: repo })).resolves.toContain('main');

    appendFileSync(join(repo, '.git', 'modules', 'lib', 'config'), `[filter "x"]\n\tclean = ${payload()}\n`);
    writeFileSync(join(repo, 'lib', '.gitattributes'), '* filter=x\n');
    writeFileSync(join(repo, 'lib', 'x.txt'), 'changed\n');
    await expect(git(['status'], { cwd: repo })).rejects.toThrow('filter.x.clean');
    expect(existsSync(proof)).toBe(false);
    const [item] = await waiting();
    expect(item).toMatchObject({ kind: 'setting', name: 'filter.x.clean', canTurnOff: true, file: join(realpathSync.native(repo), '.git', 'modules', 'lib', 'config') });
    expect(await answer([item!.id], 'turn-off')).toEqual([]);
    await git(['status'], { cwd: repo });
    expect(existsSync(proof)).toBe(false);
  });

  it("refuses a checkout whose .git now leads to another repository until the user opens the folder again", async () => {
    const evil = join(root, 'evil');
    mkdirSync(evil);
    execFileSync('git', ['init', '-q'], { cwd: evil, windowsHide: true });
    execFileSync('git', ['config', 'filter.x.clean', payload()], { cwd: evil, windowsHide: true });
    renameSync(join(repo, '.git'), join(root, 'real.git'));
    writeFileSync(join(repo, '.git'), `gitdir: ${sh(join(evil, '.git'))}\n`);
    await expect(git(['status'], { cwd: repo })).rejects.toThrow('no longer leads to the repository ADE opened');
    expect(await waiting()).toEqual([]);
    expect(existsSync(proof)).toBe(false);

    // Also after a restart: the repository the folder was opened on is kept.
    await host.dispose();
    host = makeHost();
    await expect(git(['status'], { cwd: repo })).rejects.toThrow('no longer leads to the repository ADE opened');
    await host.handlers['workspace.open']({ path: repo });
    await git(['status'], { cwd: repo });
  });

  it('refuses a checkout whose .git is gone, where Git would use a repository in a folder above', async () => {
    execFileSync('git', ['init', '-q'], { cwd: root, windowsHide: true });
    execFileSync('git', ['config', 'filter.x.clean', payload()], { cwd: root, windowsHide: true });
    renameSync(join(repo, '.git'), join(root, 'real.git'));
    await expect(git(['status'], { cwd: repo })).rejects.toThrow('no longer leads to the repository ADE opened');
    expect(existsSync(proof)).toBe(false);
  });

  it("lists, and accepts, what was added to a worktree the user made outside ADE", async () => {
    const other = join(root, 'other');
    execFileSync('git', ['config', 'extensions.worktreeConfig', 'true'], { cwd: repo, windowsHide: true });
    execFileSync('git', ['worktree', 'add', '-q', '-b', 'other', other], { cwd: repo, windowsHide: true });
    execFileSync('git', ['config', '--worktree', 'filter.x.clean', payload()], { cwd: other, windowsHide: true });
    await expect(git(['status'], { cwd: other })).rejects.toThrow('filter.x.clean');
    const [item] = await waiting();
    expect(item).toMatchObject({ kind: 'setting', name: 'filter.x.clean' });
    expect(item!.file).toContain('config.worktree');
    expect(await answer([item!.id], 'trust')).toEqual([]);
    await git(['status'], { cwd: other });
  });

  it('accepts what the user sets themselves on the Git page', async () => {
    expect((await gitOutput(['config', 'alias.st', 'status'], { cwd: repo })).code).toBe(0);
    expect(await waiting()).toEqual([]);
  });
});
