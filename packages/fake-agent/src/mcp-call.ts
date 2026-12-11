import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

/** An HTTP MCP server as ACP's `session/new` passes it (`McpServerHttp`). */
export interface HttpMcpServer {
  name: string;
  url: string;
  headers: Record<string, string>;
}

/** What a tool call answered: its text blocks joined, and whether the server marked it as an error. */
export interface ToolAnswer {
  text: string;
  isError: boolean;
}

/**
 * CO-16: calls one tool on an HTTP MCP server the client passed, the way a real agent does (official MCP TypeScript
 * SDK client over streamable HTTP, with the headers it was given), then disconnects.
 */
export async function callHttpTool(server: HttpMcpServer, tool: string, args: Record<string, unknown>): Promise<ToolAnswer> {
  const client = new Client({ name: 'ade-fake-agent', version: '0.1.0' });
  const transport = new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: server.headers } });
  try {
    await client.connect(transport);
    const result = await client.callTool({ name: tool, arguments: args });
    const blocks = Array.isArray(result.content) ? (result.content as { type: string; text?: string }[]) : [];
    return { text: blocks.flatMap((b) => (b.type === 'text' && typeof b.text === 'string' ? [b.text] : [])).join('\n'), isError: result.isError === true };
  } finally {
    await client.close().catch(() => undefined);
  }
}
