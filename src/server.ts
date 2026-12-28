import { ValidationError } from './errors.js';
import { HttpClient, type AuthOptions } from './http-client.js';
import { PocketBaseApi } from './pocketbase-api.js';
import { createAuthToolHandlers } from './tool-handlers/auth.js';
import { createCollectionToolHandlers } from './tool-handlers/collections.js';
import { createLogToolHandlers } from './tool-handlers/logs.js';
import { createMetaToolHandlers } from './tool-handlers/meta.js';
import { createRecordToolHandlers } from './tool-handlers/records.js';
import type { ToolHandlerMap, ToolHandlers } from './tool-handlers/types.js';
import {
  TOOL_DEFINITIONS,
  findToolDefinition,
  isAllowedInReadOnlyMode,
  parseToolInput,
} from './tool-definitions.js';

export interface ServerOptions {
  readOnly?: boolean;
  filesDir?: string;
}

export class PocketBaseMCPServer {
  private readonly http: HttpClient;
  private readonly api: PocketBaseApi;
  private readonly toolHandlers: ToolHandlers;

  readonly readOnly: boolean;

  constructor(baseUrl: string, auth?: AuthOptions, { readOnly = false, filesDir }: ServerOptions = {}) {
    this.readOnly = readOnly;
    this.http = new HttpClient(baseUrl, auth);
    this.api = new PocketBaseApi(this.http, filesDir);
    this.toolHandlers = this.createToolHandlers();
  }

  private createToolHandlers(): ToolHandlers {
    const handlers: ToolHandlerMap = {
      ...createMetaToolHandlers({ api: this.api }),
      ...createAuthToolHandlers({ api: this.api }),
      ...createCollectionToolHandlers({ api: this.api }),
      ...createRecordToolHandlers({ api: this.api }),
      ...createLogToolHandlers({ api: this.api }),
    };

    const missing = TOOL_DEFINITIONS.map((tool) => tool.name).filter((name) => !handlers[name]);
    if (missing.length > 0) {
      throw new Error(`Missing tool handlers: ${missing.join(', ')}`);
    }

    return handlers as ToolHandlers;
  }

  async callTool(toolName: string, args: Record<string, unknown>): Promise<unknown> {
    const definition = findToolDefinition(toolName);
    if (!definition) {
      throw new ValidationError(`Unknown tool: ${toolName}`);
    }

    if (this.readOnly && !isAllowedInReadOnlyMode(definition.name)) {
      throw new ValidationError(`Tool ${toolName} is disabled because the server is in read-only mode`);
    }

    const handler = this.toolHandlers[definition.name] as (args: unknown) => Promise<unknown>;
    return handler(parseToolInput(definition.input, args));
  }

  async listResources(): Promise<
    Array<{ uri: string; name: string; description: string; mimeType: string }>
  > {
    return this.api.listResources();
  }

  async readResource(uri: string): Promise<{ uri: string; mimeType: string; text: string }> {
    return this.api.readResource(uri);
  }
}
