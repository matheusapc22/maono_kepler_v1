import assert from 'node:assert/strict';
import test from 'node:test';
import { onRequest as download } from '../functions/api/organizations/[id]/files/[fileId]/download.js';
import { onRequest as importMap } from '../functions/api/admin/organization-files/[id]/project.js';
import { persistenceFixture } from './helpers/project-persistence-fixture.mjs';
import { config, create, request, seedLegacy, update } from './helpers/durable-project-http.mjs';

const encode = doc => new TextEncoder().encode(JSON.stringify(doc));
const fullMap = () => {
  const doc = config('Área 1');
  const table = doc.datasets[0].data;
  table.allData = Array.from({ length: 512 }, () => table.allData[0]);
  return doc;
};
function fixture(t, hooks = {}) {
  const f = persistenceFixture(t, hooks);
  f.db.exec("UPDATE organizations SET dropbox_root_path='/projects/offline-a' WHERE id=1");
  f.env.PROJECT_CONFIG_PARTS_V1 = 'true';
  return f;
}
async function published(t, doc = fullMap(), hooks) {
  const f = fixture(t, hooks);
  assert.equal((await create(f, doc)).data.operation.state, 'PUBLISHED');
  f.db.exec(`UPDATE users SET role='admin' WHERE id=1;
    INSERT INTO user_permissions(user_id,organization_id,permission) VALUES(1,1,'organization.projects.geojson.view')`);
  f.id = f.project().organization_file_id;
  f.virtual = f.db.prepare('SELECT dropbox_path FROM organization_files WHERE id=?').get(f.id).dropbox_path;
  return f;
}
function read(f, fileId = f.id, userId = 1, org = 1) {
  return download({ env: f.env, params: { id: String(org), fileId: String(fileId) },
    request: request(f, `/api/organizations/${org}/files/${fileId}/download`, { userId }) });
}
async function exact(response, doc) {
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Content-Disposition'), /^attachment/);
  assert.match(response.headers.get('Cache-Control'), /no-store/);
  assert.doesNotMatch(JSON.stringify([...response.headers]), /Dropbox-API-Result|parts-v1|project-config:|\.maono-part-/i);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), encode(doc));
}

test('the same Documents entry follows segmented, small, then full-size unsegmented saves', async t => {
  const large = fullMap(), small = config('small');
  const f = await published(t, large);
  assert.match(f.project().config_storage_ref, /\/parts-v1\//);
  await f.store(f.virtual, encode(config('stale legacy copy')));
  await exact(await read(f), large);
  assert.equal((await update(f, small)).data.operation.state, 'PUBLISHED');
  assert.doesNotMatch(f.project().config_storage_ref, /\/parts-v1\//);
  await exact(await read(f), small);
  f.env.PROJECT_CONFIG_PARTS_V1 = 'false';
  assert.equal((await update(f, large, { operationId: 'upload-after-rollback' })).data.operation.state, 'PUBLISHED');
  assert.doesNotMatch(f.project().config_storage_ref, /\/parts-v1\//);
  await exact(await read(f), large);
  assert.ok(!f.calls.some(c => c.op === 'download' && c.args.path === f.virtual));
});

for (const doc of [config('small'), fullMap()]) {
  test('document, GeoJSON, project and organization checks precede storage for ' + doc.offlineSequence, async t => {
    const f = await published(t, doc);
    const initial = f.calls.length;
    assert.equal((await read(f, f.id, 2, 2)).status, 404);
    assert.equal((await read(f, f.id, 2, 1)).status, 403);
    for (const [permission, status] of [
      ['document.download', 403], ['organization.projects.geojson.view', 404], ['project.view', 404],
    ]) {
      f.db.prepare('INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES(1,1,?)').run(permission);
      assert.equal((await read(f)).status, status, permission);
      f.db.prepare('DELETE FROM user_permission_denials WHERE user_id=1 AND permission=?').run(permission);
    }
    f.db.prepare('UPDATE organization_files SET dropbox_path=? WHERE id=?').run('/projects/other/alias.json', f.id);
    assert.equal((await read(f)).status, 404);
    f.db.prepare('UPDATE organization_files SET dropbox_path=? WHERE id=?').run(f.virtual, f.id);
    f.db.exec('UPDATE projects SET config_revision=config_revision+1 WHERE id=1');
    assert.equal((await read(f)).status, 409);
    assert.equal(f.calls.length, initial);
  });
}

test('independent documents and an imported JSON retain their original bytes after a new map is saved', async t => {
  const f = fixture(t);
  f.db.exec(`UPDATE users SET role='super_admin' WHERE id=1;
    INSERT INTO organization_files(id,organization_id,name,file_name,dropbox_path,file_type)
      VALUES(11,1,'Source','source.json','/projects/offline-a/source.json','json'),
            (12,1,'Report','report.txt','/projects/offline-a/report.txt','other')`);
  const source = fullMap();
  await f.store('/projects/offline-a/source.json', encode(source));
  await f.store('/projects/offline-a/report.txt', new TextEncoder().encode('original'));
  const imported = await importMap({ env: f.env, params: { id: '11' },
    request: request(f, '/api/admin/organization-files/11/project', {
      method: 'POST', body: JSON.stringify({ operationId: 'linked-file-import', organizationId: 1, name: 'Map' }),
    }) });
  assert.equal(imported.status, 201);
  const changed = config('changed');
  assert.equal((await update(f, changed)).data.operation.state, 'PUBLISHED');
  await exact(await read(f, 11), source);
  await exact(await read(f, f.project().organization_file_id), changed);
  assert.equal(await (await read(f, 12)).text(), 'original');
});

test('a legacy project without a durable receipt still reads the canonical physical file', async t => {
  const f = fixture(t);
  const doc = config('legacy');
  await seedLegacy(f, doc);
  f.db.exec(`UPDATE users SET role='super_admin' WHERE id=1;
    INSERT INTO organization_files(id,organization_id,project_id,is_project,name,file_name,dropbox_path,file_type)
      VALUES(1,1,1,1,'Legacy','config.kepler.json','/offline/a/map/config.kepler.json','json');
    UPDATE projects SET organization_file_id=1 WHERE id=1`);
  await exact(await read(f, 1), doc);
});

test('a missing manifest never discloses private storage details or falls back to a stale physical file', async t => {
  const f = await published(t);
  await f.store(f.virtual, encode(config('stale')));
  f.objects.delete([...f.objects.keys()].find(path => path.endsWith('.parts-v1')));
  const response = await read(f);
  assert.equal(response.status, 404);
  assert.doesNotMatch(await response.text(), /\/projects\/|parts-v1|storage_ref|\.maono-/);
});

test('plain immutable downloads check provider metadata, then bytes independently of metadata', async t => {
  const f = await published(t, config('small'));
  const object = [...f.objects.values()].find(item => item.metadata.name.endsWith('.json'));
  const hash = object.metadata.content_hash;
  object.metadata.content_hash = 'a'.repeat(64);
  assert.equal((await read(f)).status, 409);
  object.metadata.content_hash = hash;
  object.bytes[0] ^= 1;
  const corrupt = await read(f);
  await assert.rejects(corrupt.arrayBuffer(), { code: 'MAP_CONFIG_STORAGE_INTEGRITY_MISMATCH' });
});

test('large unsegmented downloads apply backpressure and do not read the whole object before the first block', async t => {
  let stream = false, delivered = 0;
  const f = fixture(t, { beforeProvider({ op, args, objects }) {
    if (!stream || op !== 'download') return;
    const { bytes, metadata } = objects.get(args.path);
    return new Response(new ReadableStream({
      pull(controller) {
        if (delivered === bytes.length) return controller.close();
        const chunk = bytes.subarray(delivered, delivered + 64 * 1024);
        delivered += chunk.length;
        controller.enqueue(chunk);
      },
    }, { highWaterMark: 0 }), { headers: { 'Dropbox-API-Result': JSON.stringify(metadata) } });
  } });
  f.env.PROJECT_CONFIG_PARTS_V1 = 'false';
  const doc = { ...config('large'), note: 'X'.repeat(5 * 1024 * 1024) };
  assert.equal((await create(f, doc)).data.operation.state, 'PUBLISHED');
  f.db.exec("UPDATE users SET role='super_admin' WHERE id=1");
  stream = true;
  const response = await read(f, f.project().organization_file_id);
  assert.equal(response.status, 200);
  assert.equal(delivered, 0);
  const reader = response.body.getReader();
  assert.equal((await reader.read()).value.length, 4 * 1024 * 1024);
  assert.equal(delivered, 4 * 1024 * 1024);
  assert.ok((await reader.read()).value.length > 0);
  assert.ok((await reader.read()).done);
  assert.equal(delivered, encode(doc).length);
});
