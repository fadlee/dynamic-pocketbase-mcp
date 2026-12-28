import type {
  AuthAdminArgs,
  AuthUserArgs,
  BatchRecordOperation,
  Collection,
  CollectionField,
  CreateCollectionArgs,
  CreateRecordArgs,
  HealthResponse,
  ListCollectionsArgs,
  ListLogsArgs,
  ListRecordsArgs,
  ListResult,
  LogEntry,
  PBRecord,
  UpdateRecordArgs,
  UpdateRulesArgs,
  ViewRecordArgs,
} from './types.js';
import { ValidationError } from './errors.js';
import { buildRecordForm } from './files.js';
import { HttpClient } from './http-client.js';

interface PocketBaseAuthResponse {
  token?: string;
  record?: Record<string, unknown>;
  [key: string]: unknown;
}

const DEFAULT_COLLECTION_SYSTEM_FIELDS: ReadonlyArray<CollectionField> = [
  { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
  { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
];

const RECORD_RULES = ['listRule', 'viewRule', 'createRule', 'updateRule', 'deleteRule'] as const;
const AUTH_RULES = ['authRule', 'manageRule'] as const;

// Logged URLs keep their query string, which can hold file tokens.
function redactTokens<T>(value: T): T {
  return JSON.parse(JSON.stringify(value), (_key, item) =>
    typeof item === 'string' ? item.replace(/([?&]token=)[^&#\s]+/gi, '$1[redacted]') : item
  );
}

export class PocketBaseApi {
  constructor(
    private readonly http: HttpClient,
    private readonly filesDir?: string
  ) {}

  private getTokenPreview(token: string | null): string | null {
    if (!token) {
      return null;
    }

    if (token.length <= 12) {
      return `${token.slice(0, 4)}...`;
    }

    return `${token.slice(0, 8)}...${token.slice(-4)}`;
  }

  async authAdmin(args: AuthAdminArgs) {
    const result = await this.http.request<PocketBaseAuthResponse>(
      'POST',
      '/api/collections/_superusers/auth-with-password',
      {
        identity: args.identity,
        password: args.password,
      },
      undefined,
      false
    );

    this.http.setToken(result.token || null);

    return {
      authenticated: Boolean(result.token),
      mode: 'admin',
      tokenPreview: this.getTokenPreview(this.http.getToken()),
      record: result.record ?? null,
    };
  }

  async authUser(args: AuthUserArgs) {
    const result = await this.http.request<PocketBaseAuthResponse>(
      'POST',
      `/api/collections/${encodeURIComponent(args.collection)}/auth-with-password`,
      {
        identity: args.identity,
        password: args.password,
      },
      undefined,
      false
    );

    this.http.setToken(result.token || null);

    return {
      authenticated: Boolean(result.token),
      mode: 'user',
      collection: args.collection,
      tokenPreview: this.getTokenPreview(this.http.getToken()),
      record: result.record ?? null,
    };
  }

  getAuthStatus() {
    const token = this.http.getToken();
    return {
      authenticated: Boolean(token),
      autoAuth: this.http.hasAutoAuth(),
      tokenPreview: this.getTokenPreview(token),
      baseUrl: this.http.getBaseUrl(),
    };
  }

  logout() {
    this.http.clearToken();
    return {
      message: 'Authentication session cleared',
      authenticated: false,
    };
  }

  setBaseUrl(url: string) {
    this.http.setBaseUrl(url);
    return {
      message: 'PocketBase URL updated. Re-authenticate if needed.',
      baseUrl: this.http.getBaseUrl(),
      authenticated: false,
    };
  }

  async health(): Promise<HealthResponse> {
    // Without the token, because PocketBase v0.42+ rejects every request that has an invalid one.
    return this.http.request<HealthResponse>('GET', '/api/health', undefined, undefined, false);
  }

  async listCollections(args?: ListCollectionsArgs) {
    const query: Record<string, number> = {};

    if (args?.page !== undefined && args.page !== null) {
      query.page = args.page;
    }
    if (args?.perPage !== undefined && args.perPage !== null) {
      query.perPage = args.perPage;
    }

    const result = await this.http.request<ListResult<Collection>>(
      'GET',
      '/api/collections',
      null,
      query
    );

    return {
      page: result.page,
      perPage: result.perPage,
      totalItems: result.totalItems,
      totalPages: result.totalPages,
      items: result.items.map((col) => ({
        id: col.id,
        name: col.name,
        type: col.type,
        fields: col.fields?.length || 0,
        system: col.system || false,
      })),
    };
  }

  async viewCollection(collection: string): Promise<Collection> {
    return this.http.request<Collection>('GET', `/api/collections/${encodeURIComponent(collection)}`);
  }

  private getCreateCollectionFields(data: CreateCollectionArgs): CollectionField[] | undefined {
    if (data.type === 'view') {
      return data.fields;
    }

    const fields = [...(data.fields || [])];
    const existingFieldNames = new Set(fields.map((field) => field.name));

    for (const field of DEFAULT_COLLECTION_SYSTEM_FIELDS) {
      if (!existingFieldNames.has(field.name)) {
        fields.push({ ...field });
      }
    }

    return fields;
  }

  async createCollection(data: CreateCollectionArgs): Promise<Collection> {
    const fields = this.getCreateCollectionFields(data);
    const payload = { ...data, type: data.type || 'base', ...(fields ? { fields } : {}) };

    return this.http.request<Collection>('POST', '/api/collections', payload);
  }

  async updateCollection(collection: string, data: Record<string, unknown>): Promise<Collection> {
    return this.http.request<Collection>(
      'PATCH',
      `/api/collections/${encodeURIComponent(collection)}`,
      data
    );
  }

  async deleteCollection(collection: string): Promise<{ message: string }> {
    await this.http.request('DELETE', `/api/collections/${encodeURIComponent(collection)}`);
    return { message: 'Collection deleted successfully' };
  }

  async updateCollectionRules(args: UpdateRulesArgs): Promise<{
    message: string;
    collection: string;
    updatedRules: string[];
    currentRules: Record<string, string | null>;
  }> {
    const { collection, ...rules } = args;
    const payload: Record<string, unknown> = {};

    for (const rule of [...RECORD_RULES, ...AUTH_RULES]) {
      if (rule in rules) {
        payload[rule] = rules[rule];
      }
    }

    if (Object.keys(payload).length === 0) {
      return {
        message: 'No rules specified to update',
        collection,
        updatedRules: [],
        currentRules: {},
      };
    }

    // PocketBase silently ignores auth rules on other collection types.
    if (AUTH_RULES.some((rule) => rule in payload) && (await this.viewCollection(collection)).type !== 'auth') {
      throw new ValidationError('authRule and manageRule only apply to auth collections');
    }

    const result = await this.updateCollection(collection, payload);
    const reportedRules = result.type === 'auth' ? [...RECORD_RULES, ...AUTH_RULES] : RECORD_RULES;

    return {
      message: 'Collection rules updated successfully',
      collection,
      updatedRules: Object.keys(payload),
      currentRules: Object.fromEntries(reportedRules.map((rule) => [rule, result[rule] ?? null])),
    };
  }

  async listRecords(args: ListRecordsArgs): Promise<ListResult<PBRecord>> {
    const { collection, ...options } = args;
    const query: Record<string, string | number> = {};

    for (const key of ['page', 'perPage', 'sort', 'filter', 'expand', 'fields'] as const) {
      if (options[key] !== undefined && options[key] !== null && options[key] !== '') {
        query[key] = options[key]!;
      }
    }

    if (options.skipTotal) {
      query.skipTotal = 1;
    }

    return this.http.request<ListResult<PBRecord>>(
      'GET',
      `/api/collections/${encodeURIComponent(collection)}/records`,
      null,
      query
    );
  }

  async viewRecord(args: ViewRecordArgs): Promise<PBRecord> {
    const { collection, id, ...options } = args;
    const query: Record<string, string | number> = {};

    for (const key of ['expand', 'fields'] as const) {
      if (options[key] !== undefined && options[key] !== null && options[key] !== '') {
        query[key] = options[key]!;
      }
    }

    return this.http.request<PBRecord>(
      'GET',
      `/api/collections/${encodeURIComponent(collection)}/records/${encodeURIComponent(id)}`,
      null,
      query
    );
  }

  async createRecord(args: CreateRecordArgs): Promise<PBRecord> {
    const { collection, data, files, expand } = args;
    const query: Record<string, string | number> = {};

    if (expand) {
      query.expand = expand;
    }

    return this.http.request<PBRecord>(
      'POST',
      `/api/collections/${encodeURIComponent(collection)}/records`,
      files?.length ? await buildRecordForm(data, files, this.filesDir) : data,
      query
    );
  }

  async updateRecord(args: UpdateRecordArgs): Promise<PBRecord> {
    const { collection, id, data, files, expand } = args;
    const query: Record<string, string | number> = {};

    if (expand) {
      query.expand = expand;
    }

    return this.http.request<PBRecord>(
      'PATCH',
      `/api/collections/${encodeURIComponent(collection)}/records/${encodeURIComponent(id)}`,
      files?.length ? await buildRecordForm(data, files, this.filesDir) : data,
      query
    );
  }

  async deleteRecord(collection: string, id: string): Promise<{ message: string }> {
    await this.http.request(
      'DELETE',
      `/api/collections/${encodeURIComponent(collection)}/records/${encodeURIComponent(id)}`
    );
    return { message: 'Record deleted successfully' };
  }

  async batchRecords(operations: BatchRecordOperation[]) {
    const methods = { create: 'POST', update: 'PATCH', upsert: 'PUT', delete: 'DELETE' } as const;

    const requests = operations.map(({ action, collection, id, data }) => {
      const recordsPath = `/api/collections/${encodeURIComponent(collection)}/records`;
      return {
        method: methods[action],
        url: id !== undefined ? `${recordsPath}/${encodeURIComponent(id)}` : recordsPath,
        ...(data !== undefined ? { body: data } : {}),
      };
    });

    const responses = await this.http.request<Array<{ status: number; body: unknown }>>(
      'POST',
      '/api/batch',
      { requests }
    );

    return {
      results: responses.map((response, index) => ({
        action: operations[index].action,
        collection: operations[index].collection,
        status: response.status,
        body: response.body ?? null,
      })),
    };
  }

  async listLogs(args: ListLogsArgs): Promise<ListResult<LogEntry>> {
    const query: Record<string, string | number> = { sort: '-created' };

    for (const key of ['page', 'perPage', 'sort', 'filter', 'fields'] as const) {
      if (args[key] !== undefined && args[key] !== '') {
        query[key] = args[key];
      }
    }

    if (args.skipTotal) {
      query.skipTotal = 1;
    }

    return redactTokens(await this.http.request<ListResult<LogEntry>>('GET', '/api/logs', null, query));
  }

  async viewLog(id: string): Promise<LogEntry> {
    return redactTokens(await this.http.request<LogEntry>('GET', `/api/logs/${encodeURIComponent(id)}`));
  }

  async listResources(): Promise<
    Array<{ uri: string; name: string; description: string; mimeType: string }>
  > {
    const items: Array<{ name: string; type: string }> = [];
    for (let page = 1; ; page++) {
      const result = await this.listCollections({ page, perPage: 500 });
      items.push(...result.items);
      if (page >= result.totalPages) {
        break;
      }
    }

    return items.map((col) => ({
      uri: `pocketbase://collection/${encodeURIComponent(col.name)}`,
      name: col.name,
      description: `Collection: ${col.name} (type: ${col.type})`,
      mimeType: 'application/json',
    }));
  }

  async readResource(uri: string): Promise<{ uri: string; mimeType: string; text: string }> {
    const match = uri.match(/^pocketbase:\/\/collection\/(.+)$/);
    if (!match) {
      throw new ValidationError('Invalid resource URI');
    }

    let collection: string;
    try {
      collection = decodeURIComponent(match[1]);
    } catch {
      throw new ValidationError('Invalid resource URI');
    }

    const data = await this.viewCollection(collection);

    return {
      uri,
      mimeType: 'application/json',
      text: JSON.stringify(data),
    };
  }
}
