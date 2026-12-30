import { APP_VERSION } from '@ade/contracts';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { LoopbackMcp, type LoopbackSpec } from './loopback-mcp.ts';

/**
 * HI-08: what drives the preview window. Main implements it (see main/index.ts); tests use a fake. Every call names
 * the session: a session drives only the preview it opened itself, never another session's.
 */
export interface PreviewDriver {
  open(sessionId: string, url: string): Promise<void>;
  screenshot(sessionId: string): Promise<Buffer>;
  click(sessionId: string, selector: string): Promise<void>;
  type(sessionId: string, selector: string, text: string): Promise<void>;
  text(sessionId: string): Promise<string>;
}

const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d+)?(\/|$)/;

/**
 * HI-08: an MCP server (streamable HTTP, loopback only) that lets a session's agent drive the preview window:
 * open a local URL, click, type, read the text and take screenshots, which appear in the session's timeline.
 * Each session gets its own bearer token, so a request always belongs to one session (see `LoopbackMcp`).
 */
export class PreviewMcp {
  private readonly http = new LoopbackMcp('ade-preview', (sessionId) => this.build(sessionId));
  /** The URL each session last opened, for its screenshots. */
  private readonly current = new Map<string, string>();

  constructor(
    private readonly driver: () => PreviewDriver | null,
    private readonly screenshotsDir: string,
    private readonly onScreenshot: (sessionId: string, url: string, file: string) => void,
  ) {
    mkdirSync(screenshotsDir, { recursive: true });
  }

  /** The MCP server spec for a session (started on first use). */
  specFor(sessionId: string): Promise<LoopbackSpec> {
    return this.http.specFor(sessionId);
  }

  private build(sessionId: string): McpServer {
    const server = new McpServer({ name: 'ade-preview', version: APP_VERSION });
    const drive = () => {
      const d = this.driver();
      if (!d) throw new Error('The preview is not available.');
      return d;
    };
    const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });
    server.registerTool(
      'preview_open',
      { description: 'Open a local web app (http://localhost:<port>/...) in ADE\'s preview window.', inputSchema: { url: z.string().describe('A localhost URL') } },
      async ({ url }) => {
        if (!LOCAL.test(url)) return { isError: true, ...text('Only local addresses (localhost) can be opened in the preview.') };
        await drive().open(sessionId, url);
        this.current.set(sessionId, url);
        return text(`Opened ${url}.`);
      },
    );
    server.registerTool('preview_screenshot', { description: 'Take a screenshot of the preview window. It is also shown to the user in the session.' }, async () => {
      const png = await drive().screenshot(sessionId);
      const file = `${randomUUID()}.png`;
      writeFileSync(join(this.screenshotsDir, file), png);
      this.onScreenshot(sessionId, this.current.get(sessionId) ?? '', file);
      return { content: [{ type: 'image' as const, data: png.toString('base64'), mimeType: 'image/png' }] };
    });
    server.registerTool('preview_click', { description: 'Click the first element matching a CSS selector in the preview.', inputSchema: { selector: z.string() } }, async ({ selector }) => {
      await drive().click(sessionId, selector);
      return text(`Clicked ${selector}.`);
    });
    server.registerTool('preview_type', { description: 'Type text into the first element matching a CSS selector in the preview.', inputSchema: { selector: z.string(), text: z.string() } }, async ({ selector, text: value }) => {
      await drive().type(sessionId, selector, value);
      return text(`Typed into ${selector}.`);
    });
    server.registerTool('preview_text', { description: 'Read the visible text of the page in the preview.' }, async () => text((await drive().text(sessionId)).slice(0, 50_000)));
    return server;
  }

  dispose(): Promise<void> {
    return this.http.dispose();
  }
}
