import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

/** The MCP server spec a session receives for one of ADE's own HTTP servers. */
export interface LoopbackSpec {
  name: string;
  url: string;
  headers: Record<string, string>;
}

/** The loopback address ADE's own servers listen on; never a wildcard address. */
export const LOOPBACK_HOST = '127.0.0.1';

/**
 * HI-08, CO-16: one of ADE's own MCP servers, served over streamable HTTP on 127.0.0.1 only. Each session gets its
 * own bearer token (24 random bytes, in memory only, never logged or stored), so every request belongs to exactly
 * one session: the tools are built for the session the token names, and nothing in a request can name another. A
 * request without a known token is refused with 401. Stateless: a fresh server and transport per request
 * (SDK 1.32 streamable HTTP).
 */
export class LoopbackMcp {
  private server: Server | null = null;
  private starting: Promise<void> | null = null;
  private port = 0;
  private readonly tokens = new Map<string, string>();

  constructor(
    private readonly name: string,
    /** Builds the tools for one session. */
    private readonly build: (sessionId: string) => McpServer,
    /** Whether a session may still use its token; false answers 403 (an ended session, for example). */
    private readonly allowed: (sessionId: string) => boolean = () => true,
  ) {}

  /** The spec for a session (the server starts on first use). The same token is returned until it is revoked. */
  async specFor(sessionId: string): Promise<LoopbackSpec> {
    await this.start();
    let token = [...this.tokens].find(([, s]) => s === sessionId)?.[0];
    if (!token) {
      token = randomBytes(24).toString('hex');
      this.tokens.set(token, sessionId);
    }
    return { name: this.name, url: `http://${LOOPBACK_HOST}:${this.port}/mcp`, headers: { Authorization: `Bearer ${token}` } };
  }

  /** Forgets a session's token, so it is refused from now on. */
  revoke(sessionId: string): void {
    for (const [token, s] of this.tokens) if (s === sessionId) this.tokens.delete(token);
  }

  /** The address the server listens on, once started (tests). */
  address(): AddressInfo | null {
    return this.server ? (this.server.address() as AddressInfo) : null;
  }

  private start(): Promise<void> {
    if (this.server) return Promise.resolve();
    if (this.starting) return this.starting;
    const server = createServer((req, res) => {
      const token = /^Bearer (\w+)$/.exec(req.headers.authorization ?? '')?.[1];
      const sessionId = token ? this.tokens.get(token) : undefined;
      if (!sessionId || !req.url?.startsWith('/mcp')) {
        res.writeHead(401).end();
        return;
      }
      if (!this.allowed(sessionId)) {
        res.writeHead(403).end();
        return;
      }
      const mcp = this.build(sessionId);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on('close', () => {
        void transport.close();
        void mcp.close();
      });
      void mcp.connect(transport).then(() => transport.handleRequest(req, res));
    });
    this.starting = new Promise((resolve) => {
      server.listen(0, LOOPBACK_HOST, () => {
        this.port = (server.address() as AddressInfo).port;
        this.server = server;
        this.starting = null;
        resolve();
      });
    });
    return this.starting;
  }

  async dispose(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.tokens.clear();
    server?.closeAllConnections();
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  }
}
