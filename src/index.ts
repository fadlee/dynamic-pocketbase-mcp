#!/usr/bin/env node

import { createRequire } from 'node:module';
import { Server } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { serializeError } from './errors.js';
import { PocketBaseMCPServer } from './server.js';
import { getToolDefinitions } from './tool-definitions.js';

const { version } = createRequire(import.meta.url)('../package.json') as { version: string };

const DEFAULT_POCKETBASE_URL = 'http://localhost:8090';
const POCKETBASE_URL = process.env.POCKETBASE_URL || DEFAULT_POCKETBASE_URL;

const { POCKETBASE_TOKEN, POCKETBASE_ADMIN_EMAIL, POCKETBASE_ADMIN_PASSWORD, POCKETBASE_FILES_DIR } =
  process.env;

if (Boolean(POCKETBASE_ADMIN_EMAIL) !== Boolean(POCKETBASE_ADMIN_PASSWORD)) {
  console.error('POCKETBASE_ADMIN_EMAIL and POCKETBASE_ADMIN_PASSWORD must be set together');
  process.exit(1);
}

// Fail on unknown values, so that a typo never leaves writes enabled.
const readOnlyValue = (process.env.POCKETBASE_READONLY || 'false').toLowerCase();
if (!['1', 'true', '0', 'false'].includes(readOnlyValue)) {
  console.error('POCKETBASE_READONLY must be 1, true, 0, or false');
  process.exit(1);
}
const readOnly = readOnlyValue === '1' || readOnlyValue === 'true';

const pbServer = new PocketBaseMCPServer(
  POCKETBASE_URL,
  {
    token: POCKETBASE_TOKEN,
    identity: POCKETBASE_ADMIN_EMAIL,
    password: POCKETBASE_ADMIN_PASSWORD,
  },
  { readOnly, filesDir: POCKETBASE_FILES_DIR }
);

// The PocketBase session (URL and token) is shared, so it survives across instances.
function createMcpServer(): Server {
  const server = new Server(
    { name: 'dynamic-pocketbase-mcp', version },
    { capabilities: { tools: {}, resources: {} } }
  );

  server.setRequestHandler('tools/list', async () => ({
    tools: getToolDefinitions({ readOnly }),
  }));

  server.setRequestHandler('tools/call', async (request) => {
    const { name, arguments: args } = request.params;

    try {
      const result = await pbServer.callTool(name, args || {});
      return {
        content: [{ type: 'text', text: JSON.stringify(result) }],
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: JSON.stringify({ error: serializeError(error) }) }],
        isError: true,
      };
    }
  });

  server.setRequestHandler('resources/list', async () => ({
    resources: await pbServer.listResources(),
  }));

  server.setRequestHandler('resources/read', async (request) => {
    try {
      return { contents: [await pbServer.readResource(request.params.uri)] };
    } catch (error) {
      const serialized = serializeError(error);
      throw new Error(`[${serialized.type}] ${serialized.message}`);
    }
  });

  return server;
}

serveStdio(createMcpServer, {
  onerror: (error) => console.error('Server error:', error),
});
