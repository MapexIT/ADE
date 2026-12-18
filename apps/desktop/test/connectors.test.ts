import { describe, expect, it, vi } from 'vitest';
import { CredentialCache, GitHubCliProvider, McpHttpConnection, parseStories, pickSearchTool, type McpConnect, type Runner } from '../src/host/connectors.ts';
import { WorkItemService } from '../src/host/work-items.ts';

describe('GitHubCliProvider', () => {
  it('lists assigned issues through gh with read-only arguments and the stored token', async () => {
    const calls: { args: string[]; token: string | undefined }[] = [];
    const run: Runner = async (_file, args, env) => {
      calls.push({ args, token: env.GH_TOKEN });
      return {
        code: 0,
        stderr: '',
        stdout: JSON.stringify([{ number: 7, title: 'Fix login', body: 'Steps', state: 'open', url: 'https://github.com/o/r/issues/7', repository: { nameWithOwner: 'o/r' }, labels: [{ name: 'bug' }] }]),
      };
    };
    const creds = new CredentialCache();
    creds.set({ github: 'token-from-store' });
    const items = await new GitHubCliProvider(creds, run, 'gh').list();
    expect(items).toEqual([{ ref: 'o/r#7', source: 'github', title: 'Fix login', description: 'Steps', state: 'Open · bug', url: 'https://github.com/o/r/issues/7', group: 'o/r' }]);
    expect(calls[0]?.args.slice(0, 4)).toEqual(['search', 'issues', '--assignee=@me', '--state=open']);
    expect(calls[0]?.token).toBe('token-from-store');
  });

  it('reports a gh failure as an error the panel can show', async () => {
    const run: Runner = async () => ({ code: 1, stdout: '', stderr: 'not logged in' });
    await expect(new GitHubCliProvider(new CredentialCache(), run, 'gh').list()).rejects.toThrow('not logged in');
  });

  it('says gh answered with something unreadable instead of a raw parser error, and skips malformed issues', async () => {
    const odd: Runner = async () => ({ code: 0, stdout: 'A new release of gh is available\n', stderr: '' });
    await expect(new GitHubCliProvider(new CredentialCache(), odd, 'gh').list()).rejects.toThrow(/gh answered with something ADE could not read/);
    const object: Runner = async () => ({ code: 0, stdout: '{"message":"API rate limit exceeded"}', stderr: '' });
    await expect(new GitHubCliProvider(new CredentialCache(), object, 'gh').list()).rejects.toThrow(/gh answered with something ADE could not read/);
    const partial: Runner = async () => ({
      code: 0,
      stderr: '',
      stdout: JSON.stringify([null, { number: 1, title: 'No repository', state: 'open', url: 'u' }, { number: 2, title: 'Fine', state: 'open', url: 'https://github.com/o/r/issues/2', repository: { nameWithOwner: 'o/r' } }]),
    });
    expect((await new GitHubCliProvider(new CredentialCache(), partial, 'gh').list()).map((i) => i.ref)).toEqual(['o/r#2']);
  });
});

describe('Shortcut MCP helpers', () => {
  it('picks a story search tool and its query argument from the server tool list', () => {
    const tools: Parameters<typeof pickSearchTool>[0] = [
      { name: 'get-story', inputSchema: { properties: { id: { type: 'number' } } } },
      { name: 'stories-search', inputSchema: { properties: { query: { type: 'string' }, limit: { type: 'number' } } } },
    ];
    expect(pickSearchTool(tools)).toEqual({ name: 'stories-search', queryArg: 'query' });
    expect(pickSearchTool([{ name: 'list-members' }])).toBeNull();
  });

  it('parses stories from JSON text content and names them sc-<id>', () => {
    const items = parseStories({
      content: [{ type: 'text', text: JSON.stringify({ stories: [{ id: 4821, name: 'Fix login redirect', description: 'd', workflow_state_name: 'In Development', app_url: 'https://app.shortcut.com/x/story/4821' }] }) }],
    });
    expect(items[0]).toMatchObject({ ref: 'sc-4821', title: 'Fix login redirect', state: 'In Development' });
  });
});

describe('WorkItemService', () => {
  it('answers unconnected sources with an empty list and reports connection state', async () => {
    const service = new WorkItemService();
    expect(await service.list('shortcut')).toEqual([]);
    service.register({ source: 'github', connected: async () => true, list: async () => [{ ref: 'o/r#1', source: 'github', title: 'Alpha', description: '', state: 'Open', url: null, group: null }] });
    expect(await service.sources()).toEqual([
      { source: 'shortcut', connected: false },
      { source: 'github', connected: true },
    ]);
    expect(await service.list('github', 'alp')).toHaveLength(1);
    expect(await service.list('github', 'zzz')).toHaveLength(0);
  });
});

describe('workflow summaries', () => {
  it('summarises templates and reports problems for broken files', async () => {
    const { summarise, listWorkflows } = await import('../src/host/workflows.ts');
    const all = await listWorkflows(null);
    expect(all.length).toBeGreaterThanOrEqual(5);
    expect(all.every((w) => w.problems.every((p) => p.level !== 'error'))).toBe(true);
    const broken = summarise('repo:x.yaml', 'repository', '.ade/workflows/x.yaml', 'name: x\nnodes:\n  - { id: a, type: agent, agent: codex, prompt: p }\n  - { id: l, type: land, mode: commit }\nedges:\n  - { from: a, to: l }\n');
    expect(broken.problems.some((p) => p.level === 'error' && p.nodeId === 'l')).toBe(true);
  });
});

describe('Shortcut MCP connection', () => {
  const fakeClient = () => {
    const c = { closed: false, close: async () => void (c.closed = true) };
    return c;
  };

  it('opens a new connection when the server forgot the old one, and sends the request once more', async () => {
    let opened = 0;
    const sent: string[] = [];
    const connect: McpConnect = async () => {
      const n = ++opened;
      return {
        close: async () => undefined,
        callTool: async ({ name }: { name: string }) => {
          sent.push(`${n}:${name}`);
          if (n === 1 && name === 'second') throw Object.assign(new Error('Session not found'), { code: 404 });
          if (name === 'broken') throw Object.assign(new Error('gone'), { code: 404 });
          if (name === 'refused') throw Object.assign(new Error('no'), { code: 500 });
          return { content: [] };
        },
      } as never;
    };
    const conn = new McpHttpConnection('http://stand-in/mcp', () => 'token', connect);
    const client = await conn.ensure();
    await client.callTool({ name: 'first' });
    await client.callTool({ name: 'second' });
    expect(sent).toEqual(['1:first', '1:second', '2:second']);
    // Once only, and never for another failure.
    await expect((await conn.ensure()).callTool({ name: 'broken' })).rejects.toThrow('gone');
    expect(opened).toBe(3);
    await expect((await conn.ensure()).callTool({ name: 'refused' })).rejects.toThrow('no');
    expect(opened).toBe(3);
  });

  it('throws away a connection that was still opening when the token was removed, and opens one per burst of callers', async () => {
    let token: string | null = 'old-token';
    const opened: { token: string; client: ReturnType<typeof fakeClient> }[] = [];
    let release: (() => void) | null = null;
    const connect: McpConnect = async (_url, t) => {
      const client = fakeClient();
      opened.push({ token: t, client });
      if (t === 'old-token') await new Promise<void>((r) => (release = r));
      return client as never;
    };
    const conn = new McpHttpConnection('http://stand-in/mcp', () => token, connect);
    const a = conn.ensure();
    const b = conn.ensure();
    await vi.waitFor(() => expect(release).not.toBeNull());
    expect(opened).toHaveLength(1);
    token = null;
    await conn.close();
    release!();
    await expect(a).rejects.toThrow(/disconnected/);
    await expect(b).rejects.toThrow(/disconnected/);
    expect(opened[0]!.client.closed).toBe(true);
    await expect(conn.ensure()).rejects.toThrow('Not connected.');
    token = 'new-token';
    await conn.ensure();
    expect(opened.map((o) => o.token)).toEqual(['old-token', 'new-token']);
  });
});
