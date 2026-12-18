import assert from 'node:assert/strict';
import test from 'node:test';
import { persistenceFixture } from './helpers/project-persistence-fixture.mjs';
import { config } from './helpers/durable-project-http.mjs';
import { isProjectInternalFile, visibleDropboxEntry } from '../functions/_lib/project-internal-files.js';
import { onRequest as list } from '../functions/api/dropbox/list.js';
import { onRequest as preview } from '../functions/api/dropbox/preview.js';
import { onRequest as previewFile } from '../functions/api/dropbox/preview-file/[fileName].js';
import { onRequest as validate } from '../functions/api/dropbox/validate.js';
import { onRequest as files } from '../functions/api/admin/organizations/[id]/files.js';
import { onRequest as file } from '../functions/api/admin/organization-files/[id].js';
import { onRequest as importProject } from '../functions/api/admin/organization-files/[id]/project.js';
import { onRequest as sync } from '../functions/api/admin/organizations/sync-dropbox.js';

const root = '/projects/offline-a';
const digest = '0123456789abcdef'.repeat(4);
const reserved = [
  `.maono-preview-1-17-sha256-${digest}.png`,
  `.MAONO-PART-1-17-SHA256-${digest.toUpperCase()}.BIN`,
  'Config.O1.p17.op-2a0d23fd-f045-44f5-aa71-f7281cb93010.U12.parts-V1',
];
const document = 'config.kepler.json';
const entry = name => ({
  '.tag': 'file', name, id: 'id:' + name, size: 10, path_display: root + '/' + name,
  path_lower: root + '/' + name.toLowerCase(),
});

function fixture(t, paged = false, hooks = {}) {
  const f = persistenceFixture(t, { ...hooks, beforeProvider: async ({ op, args }) => {
    if (op === 'list_folder' && args.path === '/projects') {
      return Response.json({ entries: [{ '.tag': 'folder', name: 'offline-a', path_display: root }], has_more: paged, cursor: 'root-next' });
    }
    if (op === 'list_folder' && args.path === root) {
      const entries = reserved.map(entry);
      if (paged) return Response.json({ entries, has_more: true, cursor: 'next' });
      return Response.json({ entries: [...entries, entry(document)], has_more: false });
    }
    if (op === 'list_folder/continue' && args.cursor === 'next') {
      return Response.json({ entries: [entry(document),entry(reserved[0])], has_more: false });
    }
  } });
  f.db.exec(`UPDATE users SET role='super_admin' WHERE id=1;
    UPDATE users SET role='admin' WHERE id=2;
    UPDATE organizations SET dropbox_root_path='/projects/offline-a' WHERE id=1;`);
  return f;
}

function call(f, handler, path, { user = 1, method = 'GET', body, params = { id: '1' } } = {}) {
  const request = new Request('https://local.invalid/api/' + path, { method, headers: f.headers(user), body });
  return handler({ request, env: f.env, params });
}

test('only exact internal basenames are reserved, including case-folded paths from Dropbox', () => {
  for (const name of reserved) {
    assert.ok(isProjectInternalFile(name.toUpperCase()));
    assert.ok(isProjectInternalFile(root + '/' + name.toLowerCase()));
    assert.ok(isProjectInternalFile(root + '/' + name + '/// '));
    assert.equal(visibleDropboxEntry({ ...entry(name), name: 'alias' }), false);
    assert.equal(visibleDropboxEntry({ ...entry(document), path_lower: root + '/' + name.toLowerCase() }), false);
  }
  for (const name of [document, 'map.geojson', 'config.kepler.r1.png', 'report.parts-v1',
    'config.o1.p17.op-q.u1.json', '.maono-part-notes.bin', reserved[1] + '.bak', '123-id-' + reserved[0]]) {
    assert.equal(isProjectInternalFile(name), false);
    assert.ok(visibleDropboxEntry(entry(name)));
  }
});

test('sync never creates document rows or project links for private parts, manifests or PNGs', async t => {
  const f = fixture(t);
  const response = await call(f, sync, 'admin/organizations/sync-dropbox', { method: 'POST' });
  const data = await response.json();
  assert.equal(response.status, 200, JSON.stringify(data));
  assert.equal(data.filesSynced, 1);
  assert.equal(data.projectsLinked, 0);
  assert.deepEqual(f.db.prepare('SELECT file_name FROM organization_files').all().map(row => row.file_name), [document]);
});

test('sync continues through a private file page without expanding the organization selection', async t => {
  const f = fixture(t, true);
  const response = await call(f, sync, 'admin/organizations/sync-dropbox', { method: 'POST' });
  const data = await response.json();
  assert.equal(response.status, 200, JSON.stringify(data));
  assert.equal(data.filesSynced, 1);
  assert.deepEqual(f.calls.filter(c => c.op === 'list_folder/continue').map(c => c.args.cursor), ['next']);
  assert.deepEqual(f.db.prepare('SELECT file_name FROM organization_files').all().map(row => row.file_name), [document]);
});

test('an old JSON alias of a private object cannot be imported or reserve a project', async t => {
  const f = fixture(t);
  const insert = f.db.prepare("INSERT INTO organization_files(id,organization_id,name,file_name,dropbox_path) VALUES(?,1,'Alias','alias.json',?)");
  for (const [index, name] of reserved.entries()) {
    const id = String(index + 1);
    insert.run(id, root + '/' + name);
    const body = JSON.stringify({ operationId: 'alias-import-attempt-' + id, organizationId: 1, name: 'Map' });
    const response = await call(f, importProject, 'admin/organization-files/' + id + '/project', {
      method: 'POST', body, params: { id },
    });
    assert.equal(response.status, 404, await response.text());
  }
  assert.equal(f.calls.length, 0);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM projects').get().n, 0);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM organization_resource_reservations').get().n, 0);
});

test('the admin delete guard normalizes trailing slashes like the storage adapter', async t => {
  const f = fixture(t);
  f.db.prepare("INSERT INTO organization_files(id,organization_id,name,file_name,dropbox_path) VALUES(1,1,'Alias','alias.png',?)")
    .run(root + '/' + reserved[0] + '/');
  const response = await call(f, file, 'admin/organization-files/1?dropbox=true', { method: 'DELETE' });
  assert.equal(response.status, 404);
  assert.equal(f.calls.length, 0);
  assert.equal(f.db.prepare('SELECT active FROM organization_files WHERE id=1').get().active, 1);
});

test('a source switched to a private path just before import publication cannot issue a receipt', async t => {
  let changed = false;
  const f = fixture(t, false, { beforeBatch({ db, statements }) {
    if (changed || !statements.some(s => s.sql.includes('UPDATE projects SET config_revision'))) return;
    changed = true;
    db.prepare('UPDATE organization_files SET dropbox_path=? WHERE id=1').run(root + '/' + reserved[2]);
  } });
  const path = root + '/' + document;
  f.db.prepare("INSERT INTO organization_files(id,organization_id,name,file_name,dropbox_path) VALUES(1,1,'Map',?,?)")
    .run(document, path);
  await f.store(path, new TextEncoder().encode(JSON.stringify(config('import'))));
  const body = JSON.stringify({ operationId: 'import-race-test', organizationId: 1, name: 'Map' });
  const response = await call(f, importProject, 'admin/organization-files/1/project', { method: 'POST', body });
  const result = await response.json();
  assert.ok(changed, JSON.stringify(result));
  assert.equal(result.operation.state, 'FAILED_FINAL');
  assert.equal(result.operation.errorCode, 'PROJECT_CREATION_IMPORT_SOURCE_UNAVAILABLE');
  assert.equal(result.operation.receipt, null);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM project_config_revisions').get().n, 0);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM projects WHERE active=1').get().n, 0);
});

test('Dropbox and admin lists reach ordinary files after a page of private objects and suppress prior internal rows', async t => {
  const f = fixture(t, true);
  const insert = f.db.prepare('INSERT INTO organization_files(id,organization_id,name,file_name,dropbox_path) VALUES(?,1,?,?,?)');
  insert.run(1, 'Alias', 'alias.png', root + '/' + reserved[0]);
  insert.run(2, 'Alias', reserved[1], root + '/alias.bin');
  insert.run(3, reserved[0], document, root + '/' + document);
  const browser = await call(f, list, 'dropbox/list?path=' + root, { user: 2 });
  assert.equal(browser.status, 200);
  assert.deepEqual((await browser.json()).entries.map(row => row.name), [document]);
  const response = await call(f, files, 'admin/organizations/1/files');
  const data = await response.json();
  assert.equal(response.status, 200, JSON.stringify(data));
  assert.deepEqual(data.files.map(row => row.fileName), [document]);
  assert.deepEqual(data.dropboxEntries.map(row => row.name), [document]);
  assert.equal((await call(f, file, 'admin/organization-files/1')).status, 404);
  assert.equal((await call(f, file, 'admin/organization-files/3', { params: { id: '3' } })).status, 200);
});

test('raw reads and validation stop before contacting Dropbox, preserving user checks and regular JSON', async t => {
  const f = fixture(t);
  for (const name of reserved) {
    const query = '?' + new URLSearchParams({ rootPath: root, fileName: name.toUpperCase() });
    const params = { fileName: '/' + name };
    assert.equal((await call(f, preview, 'dropbox/preview' + query, { user: 2 })).status, 404);
    assert.equal((await call(f, previewFile, 'dropbox/preview-file/' + name + query, { user: 2, params })).status, 404);
    const body = JSON.stringify({ dropboxRootPath: root, defaultConfigFile: name });
    assert.equal((await call(f, validate, 'dropbox/validate', { user: 2, method: 'POST', body })).status, 404);
  }
  const query = '?' + new URLSearchParams({ rootPath: root, fileName: document });
  assert.equal((await call(f, preview, 'dropbox/preview' + query)).status, 403);
  assert.equal(f.calls.length, 0);
  await f.store(root + '/' + document, new TextEncoder().encode('{"ok":true}'));
  const response = await call(f, preview, 'dropbox/preview' + query, { user: 2 });
  assert.deepEqual(await response.json(), { ok: true });
});

test('admin uploads cannot overwrite reserved keys, normal uploads remain available', async t => {
  const f = fixture(t);
  const upload = name => {
    const body = new FormData();
    body.set('file', new Blob(['fixture']), name);
    return call(f, files, 'admin/organizations/1/files', { method: 'POST', body });
  };
  for (const name of reserved) {
    const response = await upload(name.toUpperCase());
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error.code, 'PROJECT_STORAGE_NAME_RESERVED');
  }
  assert.equal(f.calls.length, 0);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM organization_files').get().n, 0);
  const created = await upload('report.png');
  assert.equal(created.status, 201, await created.text());
  assert.ok(f.objects.has(root + '/report.png'));
});
