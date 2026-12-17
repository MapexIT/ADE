/**
 * CO-17: the Sentinel never merges. It works on a pull request until it is approved; merging is the user's, on GitHub.
 * A request of its session to merge or push is refused before any rule, profile or person could allow it. Pure.
 * It reads the raw text, so a command inside `bash -c "…"` counts too; a text that only mentions one is refused as
 * well, which costs a retry and not a merge.
 */

const ARG = String.raw`(?:"[^"]*"|'[^']*'|[^\s;&|]+)`;
/** Options between a program and its subcommand, each with a value or without: `git -C "a b" push`. */
const OPTS = String.raw`(?:\s+-${ARG}(?:\s+(?!(?:push|pr|merge|send-pack|subtree)\b)(?!-)${ARG})?)*`;
const END = String.raw`(?:\.exe|\.cmd)?["']?`;

const REFUSED = [
  // git push, also under its other names
  new RegExp(String.raw`\bgit${END}${OPTS}\s+(?:push|send-pack|subtree\s+push)\b`, 'i'),
  new RegExp(String.raw`\bgh${END}${OPTS}\s+pr${OPTS}\s+merge\b`, 'i'),
  new RegExp(String.raw`\bglab${END}${OPTS}\s+mr${OPTS}\s+(?:merge|accept)\b`, 'i'),
  new RegExp(String.raw`\bhub${END}${OPTS}\s+(?:merge|push)\b`, 'i'),
  // GitHub's API: REST addresses that merge or move a branch, and the GraphQL mutations
  /\/pulls\/[^\s/"']+\/merge\b/i,
  /\brepos\/[^\s"']+\/(?:merges|merge-upstream|git\/refs)\b/i,
  /\b(?:mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest|mergeBranch|updateRefs?|createCommitOnBranch)\b/i,
  // Tools of MCP servers: merge_pull_request, mergePullRequest, push_files
  /(?:^|[^a-z])(?:merge[_-]?(?:pull[_-]?request|pr)|(?:enable|set)[_-]?(?:pr[_-]?)?auto[_-]?merge|push[_-]files|(?:create[_-]or[_-]update|createOrUpdate)[_-]?file|update[_-]?pull[_-]?request[_-]?branch|pull[_-]?request[_-]?review[_-]?write|add[_-]?issue[_-]?comment)(?![a-z])/i,
  /github[\s\S]*delete[_-]file\b|\bdelete[_-]file\b[\s\S]*github/i,
  // A file written straight to a branch over the API; reading one is fine
  /(?=[\s\S]*\b(?:PUT|DELETE)\b)[\s\S]*\brepos\/[^\s"']+\/contents\b/i,
  // The login and the Git settings ADE gave it, taken away or replaced
  /(?:\bunset\s+|\s-u\s*|\benv:\\?|\bexport\s+|\bset\s+)(?:GH_(?:ENTERPRISE_)?TOKEN|GITHUB_TOKEN|GIT_CONFIG_\w+)|\b(?:GH_(?:ENTERPRISE_)?TOKEN|GITHUB_TOKEN|GIT_CONFIG_\w+)["']?\s*=|\bgh(?:\.exe)?\s+auth\b/i,
];

/** Requests that only touch files: their text is file content, which may well mention a push. */
const FILES = new Set(['read', 'edit', 'delete', 'move', 'search', 'think', 'switch_mode']);

export function sentinelRefuses(request: { title: string; detail: string | null; kind: string | null }): boolean {
  if (FILES.has(request.kind ?? '')) return false;
  const texts = [request.title, request.detail ?? ''];
  return REFUSED.some((re) => texts.some((t) => re.test(t)));
}

/** Where a push from a Sentinel session goes: Git has no such transport, and says so by this name. */
const NOWHERE = 'ade-sentinel-does-not-push::';

/**
 * What the Sentinel's CLI gets on top of its environment, for commands it runs without asking (the user may have
 * allowed `gh` in the CLI's own settings): GitHub's CLI finds a login that GitHub refuses, and Git sends every push
 * nowhere. Fetching stays as it is. `remotes` is what the repository's remotes say: the longest match wins in Git, so
 * whole addresses beat a rule of the user's own, and an address set by hand for pushing is left out of push rules.
 */
export function sentinelEnv(remotes: { urls: readonly string[]; pushUrls: readonly string[] } = { urls: [], pushUrls: [] }): Record<string, string> {
  const config = [
    ...['', ...remotes.urls].map((from) => [`url.${NOWHERE}${from}.pushInsteadOf`, from] as const),
    ...remotes.pushUrls.map((url) => [`url.${NOWHERE}${url}.insteadOf`, url] as const),
  ];
  return {
    GH_TOKEN: 'ade-sentinel-does-not-merge',
    GH_ENTERPRISE_TOKEN: 'ade-sentinel-does-not-merge',
    GIT_CONFIG_COUNT: String(config.length),
    ...Object.fromEntries(config.flatMap(([key, value], i) => [[`GIT_CONFIG_KEY_${i}`, key], [`GIT_CONFIG_VALUE_${i}`, value]])),
  };
}

/**
 * ADE posts the agent's comments from the user's account, and bots take orders from comments: "/merge", "bors r+",
 * "@dependabot squash and merge", "@mergifyio queue". A comment with such a line is not posted. Pure.
 */
const BOT_ORDER =
  /^[\s>*_`-]*(?:\/(?:merge|squash|rebase-merge|automerge|auto-merge|lgtm|approve|shipit|ship-it|queue|integrate|submit)\b|bors\b.*\b(?:r\+|r=|merge|p=)|@[\w-]+(?:\[bot\])?[\s,:]+(?:please\s+)?(?:r\+|r=|(?:merge|squash|queue|automerge|auto-merge|approve|integrate|submit)\b))/im;
export const ordersMerge = (comment: string): boolean => BOT_ORDER.test(comment);
