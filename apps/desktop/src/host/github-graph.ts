import { RpcError } from '@ade/contracts';
import type { CredentialCache, Runner } from './connectors.ts';
import type { GitHubFetch } from './review-requests.ts';

/**
 * CO-17: GitHub's GraphQL API with the login ADE already uses: the user's own `gh` when it is signed in, otherwise the
 * token from Settings (through `gh`, or directly when `gh` is not installed).
 */

export interface GraphError {
  type?: string;
  message?: string;
  path?: (string | number)[];
}
export interface GraphAnswer<T> {
  data: Partial<T>;
  errors: GraphError[];
}

const TIMEOUT_MS = 30_000;

/** An answer from stdout: with partial errors `gh` writes the JSON and then its own message after it. Pure. */
export function readGraphAnswer<T>(stdout: string): GraphAnswer<T> | null {
  const text = stdout.trim();
  for (const candidate of [text, text.slice(0, text.lastIndexOf('}') + 1), text.split(/\r?\n(?=gh: )|(?<=\})gh: /)[0]!]) {
    try {
      const body = JSON.parse(candidate) as { data?: Partial<T> | null; errors?: GraphError[] } | null;
      if (body && typeof body === 'object' && ('data' in body || 'errors' in body)) return { data: body.data ?? {}, errors: Array.isArray(body.errors) ? body.errors : [] };
    } catch {
      // try the next reading
    }
  }
  return null;
}

/** What to tell the user about a failed call. Pure. */
export function graphProblem(errors: GraphError[], stderr = ''): string {
  const scopes = errors.find((e) => e.type === 'INSUFFICIENT_SCOPES' || /required scopes/i.test(e.message ?? ''));
  if (scopes) return 'Your GitHub login may not read projects yet. Run "gh auth refresh -s read:project" in a terminal once, then try again.';
  return (errors[0]?.message ?? stderr.trim().split(/\r?\n/)[0] ?? '').slice(0, 300) || 'GitHub did not answer.';
}

export interface GitHubGraphDeps {
  creds: CredentialCache;
  run: Runner;
  gh: string | null;
  fetch?: GitHubFetch;
  apiBase?: string;
}

export class GitHubGraph {
  private own: boolean | null = null;
  constructor(private readonly deps: GitHubGraphDeps) {}

  /** A token was stored or removed, or the user signed in: ask again which login works. */
  reset(): void {
    this.own = null;
  }

  private async env(): Promise<NodeJS.ProcessEnv> {
    const base = { ...process.env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0' };
    const token = this.deps.creds.get('github');
    if (!token) return base;
    this.own ??= (await this.deps.run(this.deps.gh!, ['auth', 'status'], base).catch(() => ({ code: 1 }))).code === 0;
    return this.own ? base : { ...base, GH_TOKEN: token };
  }

  /** A `gh` call that gives up after 30 seconds, so one hung call cannot stop the watching. */
  async gh(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
    if (!this.deps.gh) return { code: 1, stdout: '', stderr: 'The GitHub CLI (gh) is not installed.' };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
      timer = setTimeout(() => resolve({ code: 124, stdout: '', stderr: 'GitHub did not answer in time.' }), TIMEOUT_MS);
      timer.unref?.();
    });
    const call = this.deps.run(this.deps.gh, args, await this.env()).catch((err: Error) => ({ code: 1, stdout: '', stderr: err.message }));
    return Promise.race([call, late]).finally(() => clearTimeout(timer));
  }

  /** A query or mutation. Partial errors come back with the data; an answer without any data throws. */
  async query<T>(query: string, variables: Record<string, string> = {}): Promise<GraphAnswer<T>> {
    const answer = this.deps.gh ? await this.viaGh<T>(query, variables) : await this.viaFetch<T>(query, variables);
    if (!Object.values(answer.data).some((v) => v !== null && v !== undefined) && answer.errors.length) throw new RpcError('github_failed', graphProblem(answer.errors));
    return answer;
  }

  private async viaGh<T>(query: string, variables: Record<string, string>): Promise<GraphAnswer<T>> {
    const res = await this.gh(['api', 'graphql', '-f', `query=${query}`, ...Object.entries(variables).flatMap(([k, v]) => ['-f', `${k}=${v}`])]);
    const answer = readGraphAnswer<T>(res.stdout);
    if (answer) return answer;
    this.reset();
    throw new RpcError('github_failed', graphProblem([], res.stderr));
  }

  private async viaFetch<T>(query: string, variables: Record<string, string>): Promise<GraphAnswer<T>> {
    const token = this.deps.creds.get('github');
    if (!this.deps.fetch || !token) throw new RpcError('no_gh', 'GitHub is not connected. Install the GitHub CLI (gh) and sign in, or store a GitHub token in Settings.');
    const res = await this.deps
      .fetch(`${this.deps.apiBase ?? 'https://api.github.com'}/graphql`, {
        method: 'POST',
        headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'ADE' },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      .catch(() => null);
    const answer = res ? readGraphAnswer<T>(JSON.stringify(await res.json().catch(() => null))) : null;
    if (!answer) throw new RpcError('github_failed', res ? `GitHub answered ${res.status}.` : 'GitHub could not be reached.');
    return answer;
  }
}
