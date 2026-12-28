import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { PocketBaseMCPServer } from '../dist/server.js';

const RUN_LIVE = process.env.POCKETBASE_LIVE_TEST === '1';
const ADMIN_EMAIL = process.env.POCKETBASE_LIVE_ADMIN_EMAIL || 'admin@example.com';
const ADMIN_PASSWORD = process.env.POCKETBASE_LIVE_ADMIN_PASSWORD || 'supersecret123';
const TEST_COLLECTION_PREFIX = 'mcp_live_notes';
const AUTH_COLLECTION_PREFIX = 'mcp_live_users';
const REL_COLLECTION_PREFIX = 'mcp_live_comments';
const RECORD_TITLE = 'live note';
const VERBOSE = process.env.POCKETBASE_LIVE_VERBOSE === '1';

function logStep(message) {
  if (VERBOSE) {
    console.log(`[live] ${message}`);
  }
}

async function getFreePort() {
  const server = createServer();

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;

  await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));

  if (!port) {
    throw new Error('Failed to allocate a free port for PocketBase live test');
  }

  return port;
}

async function waitForHealth(url, processRef, timeoutMs = 30000) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    if (processRef.exitCode !== null) {
      throw new Error(`PocketBase process exited before health check succeeded with code ${processRef.exitCode}`);
    }

    try {
      const response = await fetch(`${url}/api/health`);
      if (response.ok) {
        return;
      }
    } catch {}

    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw new Error(`PocketBase health check timed out for ${url}`);
}

test('live PocketBase flow exercises real server', { skip: !RUN_LIVE, timeout: 120000 }, async () => {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const dataDir = mkdtempSync(path.join(tmpdir(), 'pb-live-'));
  const migrationsDir = path.join(dataDir, 'pb_migrations');
  mkdirSync(migrationsDir, { recursive: true });

  const suffix = Date.now().toString(36);
  const testCollection = `${TEST_COLLECTION_PREFIX}_${suffix}`;
  const authCollection = `${AUTH_COLLECTION_PREFIX}_${suffix}`;
  const relationCollection = `${REL_COLLECTION_PREFIX}_${suffix}`;
  const wrapperArgs = ['-y', '@fadlee/pocketbase-bin@1.1.0'];

  logStep(`temp dir: ${dataDir}`);
  logStep(`collections: ${testCollection}, ${relationCollection}, ${authCollection}`);

  execFileSync('npx', [...wrapperArgs, '--help'], {
    cwd: dataDir,
    stdio: 'ignore',
  });

  const binaryPath = existsSync(path.join(dataDir, 'pocketbase'))
    ? path.join(dataDir, 'pocketbase')
    : path.join(dataDir, 'pocketbase.exe');

  if (!existsSync(binaryPath)) {
    throw new Error('PocketBase binary was not provisioned in the live test directory');
  }

  const version = execFileSync(binaryPath, ['--version'], { encoding: 'utf8' }).trim();
  logStep(version);
  if (process.env.POCKETBASE_VERSION) {
    assert.equal(version, `pocketbase version ${process.env.POCKETBASE_VERSION}`);
  }

  execFileSync(
    binaryPath,
    ['superuser', 'create', ADMIN_EMAIL, ADMIN_PASSWORD, '--dir', dataDir, '--migrationsDir', migrationsDir],
    {
      cwd: dataDir,
      stdio: 'ignore',
    }
  );

  const pocketbaseProcess = spawn(
    binaryPath,
    ['serve', `--http=127.0.0.1:${port}`, '--dir', dataDir, '--migrationsDir', migrationsDir],
    {
      cwd: dataDir,
      stdio: 'ignore',
    }
  );

  try {
    await waitForHealth(baseUrl, pocketbaseProcess);
    logStep(`PocketBase ready at ${baseUrl}`);

    const server = new PocketBaseMCPServer(baseUrl);

    const health = await server.callTool('health', {});
    assert.equal(health.code, 200);

    const envServer = new PocketBaseMCPServer(baseUrl, { identity: ADMIN_EMAIL, password: ADMIN_PASSWORD });
    const envCollections = await envServer.callTool('list_collections', {});
    assert.equal(Array.isArray(envCollections.items), true);
    const envStatus = await envServer.callTool('get_auth_status', {});
    assert.equal(envStatus.authenticated, true);
    assert.equal(envStatus.autoAuth, true);
    logStep('authenticated automatically with environment-style superuser credentials');

    const auth = await server.callTool('auth_admin', {
      identity: ADMIN_EMAIL,
      password: ADMIN_PASSWORD,
    });
    assert.equal(auth.authenticated, true);
    logStep('authenticated as superuser');

    await server.callTool('create_collection', {
      name: testCollection,
      fields: [{ name: 'title', type: 'text', required: true }],
      listRule: null,
    });
    logStep('created base collection');

    const viewedCollection = await server.callTool('view_collection', { collection: testCollection });
    assert.equal(viewedCollection.name, testCollection);

    const updatedCollection = await server.callTool('update_collection', {
      collection: testCollection,
      fieldUpdates: [
        { name: 'title', max: 200 },
        { name: 'status', type: 'select', values: ['draft', 'published'], maxSelect: 1 },
      ],
    });
    assert.equal(updatedCollection.name, testCollection);
    assert.equal(updatedCollection.fields.some((field) => field.name === 'status'), true);
    logStep('patched base collection schema');

    const createdRecord = await server.callTool('create_record', {
      collection: testCollection,
      data: { title: RECORD_TITLE, status: 'draft' },
    });
    assert.equal(createdRecord.title, RECORD_TITLE);
    logStep(`created base record ${createdRecord.id}`);

    const viewedRecord = await server.callTool('view_record', {
      collection: testCollection,
      id: createdRecord.id,
    });
    assert.equal(viewedRecord.id, createdRecord.id);

    const updatedRecord = await server.callTool('update_record', {
      collection: testCollection,
      id: createdRecord.id,
      data: { status: 'published' },
    });
    assert.equal(updatedRecord.status, 'published');

    const records = await server.callTool('list_records', {
      collection: testCollection,
      filter: 'status = "published"',
    });
    assert.equal(records.items.length, 1);
    assert.equal(records.items[0].status, 'published');
    logStep('verified record update and filtered list');

    await server.callTool('update_collection', {
      collection: testCollection,
      fieldUpdates: [{ name: 'title', newName: 'heading' }],
    });
    const renamedRecord = await server.callTool('view_record', { collection: testCollection, id: createdRecord.id });
    assert.equal(renamedRecord.heading, RECORD_TITLE);
    await server.callTool('update_collection', {
      collection: testCollection,
      fieldUpdates: [{ name: 'heading', newName: 'title' }],
    });
    logStep('renamed a field with newName and kept its data');

    const timestampsChanged = await server.callTool('update_collection', {
      collection: testCollection,
      fieldUpdates: [{ name: 'created', newName: 'createdAt' }],
      removeFields: ['updated'],
    });
    const fieldNames = timestampsChanged.fields.map((field) => field.name);
    assert.equal(fieldNames.includes('createdAt'), true);
    assert.equal(fieldNames.includes('updated'), false);
    logStep('renamed and removed the auto-added timestamp fields');

    const viewCollection = `${testCollection}_view`;
    const view = await server.callTool('create_collection', {
      name: viewCollection,
      type: 'view',
      viewQuery: `SELECT id, title FROM ${testCollection}`,
    });
    assert.deepEqual(view.fields.map((field) => field.name), ['id', 'title']);
    const viewRecords = await server.callTool('list_records', { collection: viewCollection });
    assert.equal(viewRecords.items[0].title, RECORD_TITLE);
    await server.callTool('delete_collection', { collection: viewCollection });
    logStep('created and queried a view collection');

    const { field_types: fieldTypes } = await server.callTool('get_field_schema_reference', {});
    const typesCollection = `${testCollection}_types`;
    await server.callTool('create_collection', {
      name: typesCollection,
      fields: Object.entries(fieldTypes).map(([type, { example }]) => ({
        ...example,
        name: `f_${type}`,
        ...(type === 'relation' ? { collectionId: viewedCollection.id } : {}),
      })),
    });
    await server.callTool('delete_collection', { collection: typesCollection });
    logStep('created every field type from the field schema reference');

    const revokedToken = [
      { alg: 'HS256', typ: 'JWT' },
      { exp: Math.floor(Date.now() / 1000) + 86400, type: 'auth', collectionId: 'pbc_3142635823', id: 'x' },
    ]
      .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
      .concat('signature')
      .join('.');
    assert.equal((await new PocketBaseMCPServer(baseUrl, { token: revokedToken }).callTool('health', {})).code, 200);
    const recovered = new PocketBaseMCPServer(baseUrl, {
      token: revokedToken,
      identity: ADMIN_EMAIL,
      password: ADMIN_PASSWORD,
    });
    assert.equal(Array.isArray((await recovered.callTool('list_collections', {})).items), true);
    logStep('logged in again after the server rejected an unexpired token');

    const filesCollection = `${testCollection}_files`;
    await server.callTool('create_collection', {
      name: filesCollection,
      fields: [
        { name: 'title', type: 'text' },
        { name: 'docs', type: 'file', maxSelect: 5 },
      ],
    });
    writeFileSync(path.join(dataDir, 'local.txt'), 'from disk');
    const uploader = new PocketBaseMCPServer(
      baseUrl,
      { identity: ADMIN_EMAIL, password: ADMIN_PASSWORD },
      { filesDir: dataDir }
    );
    const uploaded = await uploader.callTool('create_record', {
      collection: filesCollection,
      data: { title: 'with files' },
      files: [
        { field: 'docs', content: 'hello', filename: 'inline.txt' },
        { field: 'docs', path: 'local.txt' },
      ],
    });
    assert.equal(uploaded.title, 'with files');
    assert.equal(uploaded.docs.length, 2);
    const appended = await uploader.callTool('update_record', {
      collection: filesCollection,
      id: uploaded.id,
      data: {},
      files: [{ field: 'docs+', base64: Buffer.from('binary').toString('base64'), filename: 'third.bin' }],
    });
    assert.equal(appended.docs.length, 3);
    const { token } = await server.http.request('POST', '/api/files/token');
    const stored = appended.docs.find((name) => name.startsWith('local_'));
    const download = await fetch(`${baseUrl}/api/files/${filesCollection}/${uploaded.id}/${stored}?token=${token}`);
    assert.equal(await download.text(), 'from disk');
    await server.callTool('delete_collection', { collection: filesCollection });
    logStep('uploaded files inline and from disk, and appended one');

    await server.http.request('PATCH', '/api/settings', { batch: { enabled: true, maxRequests: 50 } });
    const batchCreate = await server.callTool('batch_records', {
      requests: [
        { action: 'create', collection: testCollection, data: { title: 'batch 1', status: 'draft' } },
        { action: 'create', collection: testCollection, data: { title: 'batch 2', status: 'draft' } },
      ],
    });
    assert.deepEqual(batchCreate.results.map((result) => result.status), [200, 200]);

    const draftList = await server.callTool('list_records', {
      collection: testCollection,
      filter: 'status = "draft"',
      skipTotal: true,
    });
    assert.equal(draftList.items.length, 2);
    assert.equal(draftList.totalItems, -1);

    const batchDelete = await server.callTool('batch_records', {
      requests: batchCreate.results.map((result) => ({
        action: 'delete',
        collection: testCollection,
        id: result.body.id,
      })),
    });
    assert.deepEqual(batchDelete.results.map((result) => result.status), [204, 204]);
    logStep('created and deleted records with batch_records; verified skipTotal');

    await assert.rejects(() => server.callTool('list_records', { collection: testCollection, filter: 'bad~~' }));
    // PocketBase writes logs in batches every few seconds.
    let logs;
    for (let attempt = 0; attempt < 40; attempt++) {
      logs = await server.callTool('list_logs', {
        filter: `data.status = 400 && data.url ~ "${testCollection}/records"`,
      });
      if (logs.items.length > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.equal(logs.items.length, 1);
    assert.match(logs.items[0].data.details, /invalid sign operator/);
    assert.equal((await server.callTool('view_log', { id: logs.items[0].id })).id, logs.items[0].id);
    const downloadLogs = await server.callTool('list_logs', { filter: 'data.url ~ "?token="' });
    assert.equal(downloadLogs.items.length > 0, true);
    assert.equal(JSON.stringify(downloadLogs).includes(token), false);
    logStep('found a failed request in the server logs, with file tokens redacted');

    const resource = await server.readResource(`pocketbase://collection/${testCollection}`);
    assert.match(resource.text, new RegExp(testCollection));
    logStep('validated collection resource read');

    const rules = await server.callTool('update_collection_rules', {
      collection: testCollection,
      listRule: '@request.auth.id != ""',
      viewRule: '@request.auth.id != ""',
      createRule: '@request.auth.id != ""',
      updateRule: '@request.auth.id != ""',
      deleteRule: '@request.auth.id != ""',
    });
    assert.equal(rules.collection, testCollection);
    assert.equal(rules.currentRules.listRule, '@request.auth.id != ""');
    assert.equal(rules.currentRules.viewRule, '@request.auth.id != ""');
    assert.deepEqual(rules.updatedRules, ['listRule', 'viewRule', 'createRule', 'updateRule', 'deleteRule']);

    const protectedList = await server.callTool('list_records', {
      collection: testCollection,
      filter: 'status = "published"',
    });
    assert.equal(protectedList.items.length, 1);
    assert.equal(protectedList.items[0].status, 'published');
    logStep('updated collection rules and verified protected access while authenticated');

    await server.callTool('create_collection', {
      name: relationCollection,
      fields: [
        { name: 'message', type: 'text', required: true },
        { name: 'post', type: 'relation', collectionId: viewedCollection.id, maxSelect: 1, required: true },
      ],
      listRule: '',
      viewRule: '',
      createRule: '',
      updateRule: '',
      deleteRule: '',
    });

    const relationRecord = await server.callTool('create_record', {
      collection: relationCollection,
      data: {
        message: 'first comment',
        post: createdRecord.id,
      },
    });
    assert.equal(relationRecord.post, createdRecord.id);
    logStep(`created relation record ${relationRecord.id}`);

    const expandedRecord = await server.callTool('view_record', {
      collection: relationCollection,
      id: relationRecord.id,
      expand: 'post',
    });
    assert.equal(expandedRecord.post, createdRecord.id);
    assert.equal(expandedRecord.expand.post.id, createdRecord.id);

    const expandedList = await server.callTool('list_records', {
      collection: relationCollection,
      filter: `post = "${createdRecord.id}"`,
      expand: 'post',
    });
    assert.equal(expandedList.items.length, 1);
    assert.equal(expandedList.items[0].expand.post.id, createdRecord.id);
    logStep('verified relation expand on view and list');

    const createdAuth = await server.callTool('create_collection', {
      name: authCollection,
      type: 'auth',
      fields: [{ name: 'nickname', type: 'text' }],
      listRule: null,
      authRule: 'verified = true',
      manageRule: '@request.auth.id = id',
      otp: { enabled: true },
    });
    assert.equal(createdAuth.authRule, 'verified = true');
    assert.equal(createdAuth.manageRule, '@request.auth.id = id');
    assert.equal(createdAuth.otp.enabled, true);

    const authRules = await server.callTool('update_collection_rules', {
      collection: authCollection,
      authRule: '',
      manageRule: null,
    });
    assert.equal(authRules.currentRules.authRule, '');
    assert.equal(authRules.currentRules.manageRule, null);
    logStep('created an auth collection with auth options and updated its auth rules');

    const authRecord = await server.callTool('create_record', {
      collection: authCollection,
      data: {
        email: `user_${Date.now().toString(36)}@example.com`,
        password: 'userpassword123',
        passwordConfirm: 'userpassword123',
        nickname: 'live-user',
      },
    });
    assert.equal(authRecord.email.includes('@example.com'), true);
    logStep(`created auth record ${authRecord.id}`);

    const userAuth = await server.callTool('auth_user', {
      collection: authCollection,
      identity: authRecord.email,
      password: 'userpassword123',
    });
    assert.equal(userAuth.authenticated, true);
    assert.equal(userAuth.collection, authCollection);
    logStep('authenticated as auth collection user');

    const authStatus = await server.callTool('get_auth_status', {});
    assert.equal(authStatus.authenticated, true);

    const logout = await server.callTool('logout', {});
    assert.equal(logout.authenticated, false);
    logStep('verified auth status and logout');

    const blockedList = await server.callTool('list_records', { collection: testCollection });
    assert.equal(blockedList.items.length, 0);

    await assert.rejects(
      () => server.callTool('view_record', { collection: testCollection, id: createdRecord.id }),
      (error) => typeof error?.statusCode === 'number' && error.statusCode >= 400
    );
    await assert.rejects(
      () => server.callTool('create_record', { collection: testCollection, data: { title: 'blocked', status: 'draft' } }),
      (error) => typeof error?.statusCode === 'number' && error.statusCode >= 400
    );
    await assert.rejects(
      () => server.callTool('update_record', { collection: testCollection, id: createdRecord.id, data: { status: 'draft' } }),
      (error) => typeof error?.statusCode === 'number' && error.statusCode >= 400
    );
    await assert.rejects(
      () => server.callTool('delete_record', { collection: testCollection, id: createdRecord.id }),
      (error) => typeof error?.statusCode === 'number' && error.statusCode >= 400
    );
    logStep('verified collection rules restrict list visibility and block unauthenticated view/create/update/delete');

    const adminAuthAgain = await server.callTool('auth_admin', {
      identity: ADMIN_EMAIL,
      password: ADMIN_PASSWORD,
    });
    assert.equal(adminAuthAgain.authenticated, true);

    const deletedRelationRecord = await server.callTool('delete_record', {
      collection: relationCollection,
      id: relationRecord.id,
    });
    assert.equal(deletedRelationRecord.message, 'Record deleted successfully');
    logStep('deleted relation record');

    const deletedRecord = await server.callTool('delete_record', {
      collection: testCollection,
      id: createdRecord.id,
    });
    assert.equal(deletedRecord.message, 'Record deleted successfully');
    logStep('deleted base record');

    const deletedRelationCollection = await server.callTool('delete_collection', { collection: relationCollection });
    assert.equal(deletedRelationCollection.message, 'Collection deleted successfully');

    const deletedCollection = await server.callTool('delete_collection', { collection: testCollection });
    assert.equal(deletedCollection.message, 'Collection deleted successfully');

    const deletedAuthCollection = await server.callTool('delete_collection', { collection: authCollection });
    assert.equal(deletedAuthCollection.message, 'Collection deleted successfully');
    logStep('cleaned up all live collections');
  } finally {
    if (pocketbaseProcess.exitCode === null) {
      pocketbaseProcess.kill('SIGTERM');

      const exited = once(pocketbaseProcess, 'exit');
      const forceKill = setTimeout(() => pocketbaseProcess.kill('SIGKILL'), 5000);
      await exited;
      clearTimeout(forceKill);
    }

    rmSync(dataDir, { recursive: true, force: true });
  }
});
