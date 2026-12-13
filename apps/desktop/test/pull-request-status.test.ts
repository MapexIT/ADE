import { describe, expect, it } from 'vitest';
import { CredentialCache, type Runner } from '../src/host/connectors.ts';
import { PullRequestService } from '../src/host/pull-requests.ts';

/** Just enough of the host for `status`: one session with a recorded pull request. */
const service = (run: Runner) => {
  const record = { url: 'https://github.com/acme/web/pull/5', number: 5, branch: 'ade/x', openedAt: '2026-12-01T10:00:00Z' };
  const repos = {
    settings: { get: () => ({ s1: record }), set: () => undefined },
    sessions: { get: () => ({ id: 's1', state: 'ready', worktreePath: '/wt/s1' }) },
  };
  return new PullRequestService(repos as never, {} as never, {} as never, new CredentialCache(), {} as never, run, 'gh');
};

describe('RV-12: pull request status with a gh that prints something unexpected', () => {
  it('reads no checks, rather than throwing, when gh pr checks prints a JSON object', async () => {
    const run: Runner = async (_f, args) => {
      if (args[1] === 'view') return { code: 0, stdout: JSON.stringify({ state: 'OPEN', reviewDecision: null, number: 5 }), stderr: '' };
      return { code: 1, stdout: '{"message":"API rate limit exceeded"}', stderr: '' };
    };
    const status = await service(run).status('s1');
    expect(status).toMatchObject({ state: 'OPEN', checks: [] });
  });

  it('skips check entries that are not objects', async () => {
    const run: Runner = async (_f, args) => {
      if (args[1] === 'view') return { code: 0, stdout: '{"state":"OPEN","number":5}', stderr: '' };
      return { code: 0, stdout: JSON.stringify([null, { name: 'build', bucket: 'pass', link: 'l', workflow: 'ci' }]), stderr: '' };
    };
    expect((await service(run).status('s1'))?.checks).toEqual([{ name: 'build', bucket: 'pass', link: 'l', workflow: 'ci' }]);
  });
});
