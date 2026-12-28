#!/usr/bin/env node

import { createRequire } from 'node:module';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { serializeError } from './errors.js';
import { PocketBaseMCPServer } from './server.js';
import { getToolDefinitions } from './tool-definitions.js';

const { version } = createRequire(import.meta.url)('../package.json') as { version: string };

const DEFAULT_POCKETBASE_URL = 'http://localhost:8090';
const POCKETBASE_URL = process.env.POCKETBASE_URL || DEFAULT_POCKETBASE_URL;

const { POCKETBASE_TOKEN, POCKETBASE_ADMIN_EMAIL, POCKETBASE_ADMIN_PASSWORD } = process.env;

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
  { readOnly }
);

const mcpServer = new McpServer(
  {
    name: 'dynamic-pocketbase-mcp',
    version,
  },
  {
    capabilities: {
      tools: {},
      resources: {},
    },
  }
);

const server = mcpServer.server;

server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: getToolDefinitions({ readOnly }),
  };
});

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    const result = await pbServer.callTool(name, args || {});
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(result),
        },
      ],
    };
  } catch (error) {
    const serialized = serializeError(error);
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({ error: serialized }),
        },
      ],
      isError: true,
    };
  }
});

server.setRequestHandler(ListResourcesRequestSchema, async () => {
  const resources = await pbServer.listResources();
  return { resources };
});

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  const { uri } = request.params;

  try {
    const content = await pbServer.readResource(uri);
    return {
      contents: [content],
    };
  } catch (error) {
    const serialized = serializeError(error);
    throw new Error(`[${serialized.type}] ${serialized.message}`);
  }
});

async function main() {
  const transport = new StdioServerTransport();
  await mcpServer.connect(transport);
}

main().catch((error) => {
  console.error('Server error:', error);
  process.exit(1);
});
