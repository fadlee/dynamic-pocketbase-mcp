import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { PocketBaseMCPServer } from '../dist/server.js';

function setup(t) {
  const base = mkdtempSync(path.join(tmpdir(), 'pb-files-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const filesDir = path.join(base, 'allowed');
  mkdirSync(filesDir);
  writeFileSync(path.join(filesDir, 'a.txt'), 'allowed');
  writeFileSync(path.join(base, 'secret.txt'), 'secret');
  symlinkSync(path.join(base, 'secret.txt'), path.join(filesDir, 'link.txt'));
  return { base, filesDir };
}

function mockServer(options) {
  const server = new PocketBaseMCPServer('http://localhost:8090', undefined, options);
  const calls = [];
  server.http.request = async (method, endpoint, data) => {
    calls.push({ method, data });
    return {};
  };
  return { server, calls };
}

const create = (server, files) => server.callTool('create_record', { collection: 'posts', data: { n: 1 }, files });

test('sends record data and files as multipart', async (t) => {
  const { filesDir } = setup(t);
  const { server, calls } = mockServer({ filesDir });

  await create(server, [
    { field: 'doc', path: 'a.txt' },
    { field: 'doc', content: 'text', filename: 'b.txt' },
  ]);

  const form = calls[0].data;
  assert.equal(form.get('@jsonPayload'), '{"n":1}');
  assert.deepEqual(
    await Promise.all(form.getAll('doc').map(async (file) => [file.name, await file.text()])),
    [['a.txt', 'allowed'], ['b.txt', 'text']]
  );
});

test('only reads files inside POCKETBASE_FILES_DIR', async (t) => {
  const { base, filesDir } = setup(t);
  const { server, calls } = mockServer({ filesDir });

  for (const filePath of ['../secret.txt', path.join(base, 'secret.txt'), 'link.txt']) {
    await assert.rejects(() => create(server, [{ field: 'doc', path: filePath }]), /outside POCKETBASE_FILES_DIR/);
  }
  await assert.rejects(() => create(server, [{ field: 'doc', path: 'missing' }]), /File not found/);
  await assert.rejects(
    () => create(mockServer().server, [{ field: 'doc', path: 'a.txt' }]),
    /requires the POCKETBASE_FILES_DIR/
  );
  assert.equal(calls.length, 0);
});

test('validates file entries', async () => {
  const { server } = mockServer();

  await assert.rejects(() => create(server, [{ field: 'doc', content: 'x' }]), /files\[0\]\.filename/);
  await assert.rejects(
    () => create(server, [{ field: 'doc', content: 'x', base64: 'eA==', filename: 'a' }]),
    /exactly one of path, content, or base64/
  );
});
