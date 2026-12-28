#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { ndJsonStream } from '@agentclientprotocol/sdk';
import { serveStdio } from './agent.ts';

// stdout carries the protocol; anything diagnostic goes to stderr.
const stream = ndJsonStream(
  Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
  Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
);

const connection = serveStdio(stream, {
  ...(process.env.ADE_FAKE_STATE_DIR ? { stateDir: process.env.ADE_FAKE_STATE_DIR } : {}),
  ...(process.env.ADE_FAKE_CLAUDE_CONFIG_DIR ? { claudeConfigDir: process.env.ADE_FAKE_CLAUDE_CONFIG_DIR } : {}),
  chunkDelayMs: Number(process.env.ADE_FAKE_CHUNK_DELAY_MS ?? 1),
  fork: process.env.ADE_FAKE_FORK === '1',
  ...(process.env.ADE_FAKE_MODEL ? { model: process.env.ADE_FAKE_MODEL } : {}),
  modesAsOption: process.env.ADE_FAKE_MODES_AS_OPTION === '1',
  mcpHttp: process.env.ADE_FAKE_MCP_HTTP === '1',
  additionalDirectories: process.env.ADE_FAKE_ADDITIONAL_DIRS === '1',
  exit: (code) => process.exit(code),
  writeRaw: (line) => process.stdout.write(line),
  initDelayMs: Number(process.env.ADE_FAKE_INIT_DELAY_MS ?? 0),
  resume: process.env.ADE_FAKE_RESUME === '1',
  hangInitialize: process.env.ADE_FAKE_HANG_INIT === '1',
});

// A hanging start says where it is, so tests can check that the client ended the process.
if (process.env.ADE_FAKE_HANG_INIT === '1' && process.env.ADE_FAKE_STATE_DIR) {
  mkdirSync(process.env.ADE_FAKE_STATE_DIR, { recursive: true });
  writeFileSync(join(process.env.ADE_FAKE_STATE_DIR, 'hang-init.pid'), String(process.pid));
}

void connection.closed.then(() => process.exit(0));
process.stdin.on('end', () => process.exit(0));
