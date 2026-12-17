import { describe, expect, it } from 'vitest';
import { ordersMerge, sentinelEnv, sentinelRefuses } from '../src/sentinel-guard.ts';

const run = (detail: string, kind: string | null = 'execute') => sentinelRefuses({ title: 'Run it', detail, kind });

describe('CO-17 the Sentinel never merges', () => {
  it.each([
    'gh pr merge 7 --squash',
    'gh.exe pr merge --auto',
    'gh -R acme/web pr merge 7',
    'gh pr -R acme/web merge 7',
    'npm test && gh pr merge 7',
    'bash -c "gh pr merge 7"',
    'gh api -X PUT repos/acme/web/pulls/7/merge',
    'gh api repos/acme/web/merges -f base=main -f head=feat',
    'gh api -X PATCH repos/acme/web/git/refs/heads/main -f sha=abc',
    "gh api graphql -f query='mutation{mergePullRequest(input:{})}'",
    "gh api graphql -f query='mutation{enablePullRequestAutoMerge(input:{})}'",
    'curl -X PUT https://api.github.com/repos/acme/web/pulls/7/merge',
    'git push',
    'git push origin HEAD:main',
    'git -C "C:\\my repo" push origin main',
    'git -c user.name=x --no-pager push',
    'unset GH_TOKEN; gh pr view',
    'env -u GH_TOKEN gh pr view',
    'GIT_CONFIG_COUNT=0 git fetch',
    '$env:GH_TOKEN = "x"',
    'gh auth login',
    'glab mr merge 3',
    'curl -X PUT https://api.github.com/repos/acme/web/contents/a.txt -d @x',
    'gh api repos/acme/web/contents/a.txt --method DELETE',
  ])('refuses %s', (command) => expect(run(command)).toBe(true));

  it.each(['git merge origin/main', 'git stash push', 'git commit -m "push the limit"', 'gh pr view 7', 'gh pr checks 7', 'git fetch origin', 'npm test', 'gh api repos/acme/web/contents/a.txt', 'grep -rn GITHUB_TOKEN .github', 'git log --merges'])('leaves %s alone', (command) =>
    expect(run(command)).toBe(false),
  );

  it('refuses tools of MCP servers by name, and leaves files that mention a push alone', () => {
    for (const title of ['mcp__github__merge_pull_request', 'github: mergePullRequest', 'enable_pr_auto_merge', 'push_files', 'mcp__github__create_or_update_file', 'mcp__github__delete_file', 'delete_file (github MCP server)', 'update_pull_request_branch', 'pull_request_review_write', 'add_issue_comment']) expect(sentinelRefuses({ title, detail: null, kind: 'other' }), title).toBe(true);
    expect(sentinelRefuses({ title: 'mcp__github__get_pull_request', detail: null, kind: 'other' })).toBe(false);
    expect(run('run: git push origin main', 'edit')).toBe(false);
  });

  it('does not post a comment that tells a bot to merge', () => {
    for (const c of ['/merge', 'Done.\n/lgtm', 'bors r+', '@bors r+', '@bors: r+', '@bors r=ana', '@homu r+\nthanks', '/integrate', '/submit', '@dependabot squash and merge', '@mergifyio queue', '> @dependabot[bot] merge']) expect(ordersMerge(c), c).toBe(true);
    for (const c of ['I solved the merge conflict.', '@ana the merge with main is done', 'See src/merge.ts', 'Ready for you to merge on GitHub.']) expect(ordersMerge(c), c).toBe(false);
  });

  it('gives the CLI no GitHub login and no place to push to', () => {
    const env = sentinelEnv({ urls: ['https://github.com/acme/web'], pushUrls: ['git@github.com:acme/web'] });
    expect(env).toMatchObject({ GH_TOKEN: 'ade-sentinel-does-not-merge', GIT_CONFIG_COUNT: '3', GIT_CONFIG_VALUE_0: '', GIT_CONFIG_VALUE_1: 'https://github.com/acme/web' });
    expect(env.GIT_CONFIG_KEY_2).toBe('url.ade-sentinel-does-not-push::git@github.com:acme/web.insteadOf');
  });
});
