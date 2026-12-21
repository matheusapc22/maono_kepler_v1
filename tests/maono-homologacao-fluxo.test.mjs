// Exercita o middleware, as rotas de Pages, o esquema real em SQLite na memória
// e o adaptador de persistência. O provedor externo é inteiramente simulado.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { persistenceFixture } from './helpers/project-persistence-fixture.mjs';
import { seedLegacy, parse, manifest, config } from './helpers/durable-project-http.mjs';
import { png } from './helpers/project-preview-fixture.mjs';
import { onRequest as middleware } from '../functions/_middleware.js';
import { onRequest as register } from '../functions/api/projects/[slug]/save-operations/index.js';
import { onRequest as payload } from '../functions/api/projects/[slug]/save-operations/[operationId]/payload.js';
import { onRequest as status } from '../functions/api/projects/[slug]/save-operations/[operationId].js';
import { onRequest as stream } from '../functions/api/projects/[slug]/config-stream.js';
import { onRequest as thumbnail } from '../functions/api/projects/[slug]/thumbnail/index.js';
import { onRequest as previewStatus } from '../functions/api/projects/[slug]/thumbnail/status.js';
import { previewSha256 } from '../functions/_lib/project-preview-png.js';
import { processProjectSaveOperation } from '../functions/_lib/project-save-operations.js';
import { transferLabRevision } from '../functions/_lib/lab-tiles-transfer.js';

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const doc = JSON.parse(read('./fixtures/maps/maono-ibge-52.json'));
const maps = 'https://mapas.hml.example.test';
const geo = 'https://geo.hml.example.test';
const wrong = 'https://outro.hml.example.test';
const id = 'maono-hml-update-0001';
const op = 'maono-hml-preview-0001';
const revision = 'ibge2022-59b893faf81e3951';
const grants = JSON.stringify([1, 2].map(projectId => ({ organizationId: 1, projectId, dataset: 'setores', revision })));
const routes = new Map([
  [register, '/save-operations'], [payload, '/save-operations/' + id + '/payload'],
  [status, '/save-operations/' + id], [stream, '/config-stream'],
  [thumbnail, '/thumbnail'], [previewStatus, '/thumbnail/status'],
]);

async function setup(t) {
  const f = persistenceFixture(t);
  if (!f.db.prepare("SELECT name FROM sqlite_master WHERE name='project_preview_operations'").get())
    f.db.exec(read('../migrations/0040_project_preview_operations.sql'));
  await seedLegacy(f);
  f.db.exec(`
    INSERT INTO projects (id,name,slug,organization_id,dropbox_root_path,lifecycle_state,active)
      VALUES (2,'Destino','destino',1,'/offline/a/destino',NULL,1),
             (3,'Controle','controle',2,'/offline/b/controle',NULL,1);
    INSERT INTO user_projects(user_id,project_id,access_level) VALUES (1,2,'editor'),(2,3,'editor');
    UPDATE users SET role='editor';
    UPDATE user_projects SET access_level='editor';
    UPDATE organization_users SET access_level='editor';
    INSERT INTO user_permissions(user_id,permission,organization_id)
      VALUES (1,'organization.projects.geojson.view',1),(2,'organization.projects.geojson.view',2);
  `);
  for (const path of ['/offline/a/destino','/offline/b/controle'])
    await f.store(path + '/config.kepler.json', new TextEncoder().encode(JSON.stringify(config('antes'))));
  Object.assign(f.env, {
    APP_ENV: 'preview', MAONO_RUNTIME_ENV: 'preview',
    MAONO_PREVIEW_MUTATIONS_ENABLED: 'true', MAONO_PREVIEW_QA_ORG_ID: '1',
    LAB_TILES_MODE: 'homologacao', LAB_TILES_ENABLED: 'true', LAB_TILES_SAVE_ENABLED: 'true',
    LAB_TILES_APP_ORIGIN: maps, LAB_TILES_ORIGIN: geo, LAB_TILES_APPROVED_API_ORIGIN: geo,
    LAB_AUTH_ACTIVE_KID: 'teste', LAB_AUTH_KEYS_JSON: JSON.stringify({ teste: '1'.repeat(64) }),
    LAB_AUTH_AUDIENCE: 'maono-homologacao', LAB_TILES_DATASETS_JSON: grants,
    PROJECT_PREVIEW_OPERATIONS_V1: 'true', PROJECT_PREVIEW_PROCESSOR_ENABLED: 'true',
  });
  const info = await manifest(doc, { kind: 'update', expected: 0, operationId: id });
  f.input = { ...info.input, labTilesVersion: 1 };
  f.bytes = info.bytes;
  return f;
}

function request(f, path, { method = 'GET', userId = 1, host = maps, origin = host,
                             slug = 'map', body, headers = {} } = {}) {
  const h = new Headers(f.headers(userId));
  h.set('X-Maono-Project-Id', String(f.db.prepare('SELECT id FROM projects WHERE slug=?').get(slug).id));
  if (method !== 'GET' && origin) h.set('Origin', origin);
  if (body !== undefined) {
    h.set('Content-Type', method === 'PUT' && path.includes('/thumbnail') ? 'image/png' : 'application/json');
    if (!(body instanceof Uint8Array)) body = JSON.stringify(body);
  }
  for (const [key, value] of Object.entries(headers)) {
    if (value === null) h.delete(key);
    else h.set(key, value);
  }
  return new Request(host + '/api/projects/' + slug + path, { method, headers: h, body });
}

async function call(f, route, options = {}) {
  const pending = [];
  const ctx = {
    env: f.env,
    params: { slug: options.slug ?? 'map', operationId: id },
    request: request(f, routes.get(route) + (options.query ?? ''), options),
    waitUntil: task => pending.push(task),
  };
  const res = await middleware({ ...ctx, next: () => route(ctx) });
  await Promise.all(pending);
  assert.equal(res.headers.get('X-Maono-Runtime-Env'), 'preview');
  if (res.ok) assert.equal(res.headers.get('X-Maono-Preview-Write'),
    ctx.request.method === 'GET' ? 'READ_ONLY_REQUEST' : 'PREVIEW_QA_WRITE_ALLOWED');
  return res;
}

const start = (f, opt) => call(f, register, { method: 'POST', body: f.input, ...opt });
const put = (f, opt) => call(f, payload, { method: 'PUT', body: f.bytes, ...opt });
const picture = (f, opt) => call(f, thumbnail, { method: 'POST', body: f.photo, ...opt });
const send = (f, opt) => call(f, thumbnail, { method: 'PUT', query: '?operationId=' + op, body: f.image, ...opt });
async function saved(f) {
  const admitted = await parse(await start(f));
  assert.equal(admitted.status, 201, JSON.stringify(admitted.data.error));
  const result = await parse(await put(f));
  assert.equal(result.data.operation?.state, 'PUBLISHED', JSON.stringify(result.data.error));
  const receipt = result.data.operation.receipt;
  assert.equal(receipt.checksum, f.input.contentHash);
  assert.equal(receipt.publishedRevision, 1);
  assert.equal(receipt.operationId, id);
  assert.equal(f.project().config_revision, 1);
  assert.equal(f.ledger().status, 'READY');
  f.image = png();
  f.photo = { operationId: op, saveOperationId: id, organizationId: '1', projectId: '1',
    revision: 1, configChecksum: receipt.checksum, editorSessionId: 'editor-session-hml-0001',
    editGeneration: 1, rendererVersion: 'maono-ibge-v1', captureMethod: 'maono-ibge+tiles-v1',
    imageChecksum: await previewSha256(f.image), sizeBytes: f.image.length };
  return receipt;
}

async function opened(f, slug = 'map') {
  const r = await call(f, stream, { slug });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('Cache-Control'), /no-store/);
  assert.deepEqual(JSON.parse(r.headers.get('X-Maono-Lab-Receipt')), {
    version: 1, organizationId: 1, projectId: slug === 'map' ? 1 : 2, revision: 1,
    checksum: f.input.contentHash, sizeBytes: f.bytes.length,
  });
  assert.deepEqual(new Uint8Array(await r.arrayBuffer()), f.bytes);
}

async function ready(f) {
  const query = '?ibge=1&v=1&organizationId=1&projectId=1&checksum=' + f.input.contentHash;
  const proof = await parse(await call(f, previewStatus, { query }));
  assert.equal(proof.status, 200);
  assert.equal(proof.data.ibge, true);
  assert.equal(proof.data.saveOperationId, id);
  const registered = await parse(await picture(f));
  assert.equal(registered.status, 201, JSON.stringify(registered.data.error));
  const published = await parse(await send(f));
  assert.equal(published.data.operation?.state, 'READY', JSON.stringify(published.data.error));
  const receipt = published.data.operation.receipt;
  assert.equal(receipt.imageChecksum, f.photo.imageChecksum);
  assert.equal(receipt.saveOperationId, id);
  assert.equal(receipt.configChecksum, f.input.contentHash);
  const state = await parse(await call(f, previewStatus, { query: '?operationId=' + op }));
  assert.deepEqual(state.data.operation.receipt, receipt);
  f.query = '?v=1&artifactId=' + receipt.artifactId;
}

function rotate(f) {
  const token = 'synthetic-new-session';
  f.db.prepare('UPDATE sessions SET token_hash=? WHERE user_id=1')
    .run(createHash('sha256').update(token).digest('hex'));
  f.headers = () => ({ Cookie: 'maono_session=' + token, 'X-Maono-Client-Contract': '2' });
}

async function denied(callPromise, label) {
  const res = await callPromise;
  assert.ok([401, 403, 404, 409].includes(res.status), label + ' HTTP ' + res.status);
  assert.equal(res.headers.has('X-Maono-Lab-Receipt'), false);
  assert.doesNotMatch(await res.text(), /"receipt"|"labTiles"|"artifactId"|X-Maono-Grant/);
}

test('7.2 | Gravação em Preview, recibo, repetição, miniatura e reabertura em outra sessão', async t => {
  const f = await setup(t);
  const receipt = await saved(f);
  const replay = await parse(await put(f));
  assert.deepEqual(replay.data.operation.receipt, receipt);
  const before = f.ledger();
  await ready(f);
  rotate(f);
  await opened(f);
  const check = await parse(await call(f, status));
  assert.deepEqual(check.data.operation.receipt, receipt);
  const image = await call(f, thumbnail, { query: f.query });
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(image.headers.get('Content-Type'), 'image/png');
  assert.deepEqual(new Uint8Array(await image.arrayBuffer()), f.image);
  assert.equal(f.project().config_revision, 1);
  assert.deepEqual(f.ledger(), before);
});

for (const [name, options] of [
  ['domínio diferente do cadastrado', { host: wrong }],
  ['origem ausente', { origin: null }],
  ['origem de outro domínio', { origin: wrong }],
  ['sessão de outra organização', { userId: 2 }],
  ['organização de controle fora do QA', { userId: 2, slug: 'controle' }],
  ['sessão ausente', { headers: { Cookie: null } }],
]) test('7.2 | Nenhuma escrita ou operação no provedor com ' + name, async t => {
  const f = await setup(t);
  const before = f.calls.length;
  await denied(start(f, options), name);
  assert.equal(f.calls.length, before);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM project_save_operations').get().n, 0);
  assert.equal(f.project(1).config_revision, 0);
  assert.equal(f.project(3).config_revision, 0);
});

test('7.2 | Desativar a escrita no Preview prevalece sobre o modo da biblioteca', async t => {
  const f = await setup(t);
  f.env.MAONO_PREVIEW_MUTATIONS_ENABLED = 'false';
  const r = await parse(await start(f));
  assert.equal(r.status, 403);
  assert.equal(r.data.error.code, 'PREVIEW_MUTATIONS_DISABLED');
  assert.equal(f.project().config_revision, 0);
});

test('7.2 | Envio de bytes revalida o domínio, a sessão e a organização antes de gravar', async t => {
  const f = await setup(t);
  assert.equal((await start(f)).status, 201);
  const n = f.calls.length;
  for (const opt of [{ host: wrong }, { userId: 2 }, { origin: wrong }, { origin: null }])
    await denied(put(f, opt), 'envio');
  assert.equal(f.calls.length, n);
  assert.equal(f.project().config_revision, 0);
  assert.equal((await parse(await put(f))).data.operation.state, 'PUBLISHED');
});

test('7.2 | Domínio não aprovado não entrega recibos, documento ou imagem nem grava a miniatura', async t => {
  const f = await setup(t);
  await saved(f);
  const options = { host: wrong };
  const before = f.calls.length;
  await denied(call(f, status, options), 'status da revisão');
  await denied(call(f, stream, options), 'reabertura');
  await denied(picture(f, options), 'registro da imagem');
  assert.equal(f.calls.length, before);
  assert.equal(f.project().preview_operation_id, null);
  assert.equal((await picture(f)).status, 201);
  await denied(send(f, options), 'envio de imagem');
  assert.equal(f.project().preview_artifact_id, null);
  assert.equal(f.calls.length, before);
  assert.equal((await parse(await send(f))).data.operation.state, 'READY');
  const after = f.calls.length;
  for (const route of [previewStatus, thumbnail]) {
    await denied(call(f, route, options), 'imagem privada');
    await denied(call(f, route, { userId: 2 }), 'outra organização');
  }
  assert.equal(f.calls.length, after);
  await opened(f);
});

test('7.2 | Outra organização não recebe status ou arquivo do projeto', async t => {
  const f = await setup(t);
  await saved(f);
  const n = f.calls.length;
  for (const route of [status, stream]) await denied(call(f, route, { userId: 2 }), 'outro usuário');
  assert.equal(f.calls.length, n);
});

test('7.2 | Revogar a base preserva os pontos do projeto e bloqueia a imagem privada', async t => {
  const f = await setup(t);
  await saved(f);
  await ready(f);
  f.db.exec("UPDATE user_permissions SET active=0 WHERE user_id=1 AND permission='organization.projects.geojson.view'");
  await opened(f);
  const n = f.calls.length;
  await denied(call(f, thumbnail, { query: f.query }), 'miniatura revogada');
  await denied(call(f, previewStatus), 'estado da imagem revogada');
  assert.equal(f.calls.length, n);
  assert.equal(f.project().config_revision, 1);
});

test('7.2 | Cópia interna exige domínio, organização QA e os dois projetos registrados', async t => {
  const f = await setup(t);
  await saved(f);
  const source = { organizationId: 1, projectId: 1, slug: 'map', revision: 1 };
  const target = { organizationId: 1, projectId: 2, slug: 'destino', revision: 0 };
  const other = { organizationId: 2, projectId: 3, slug: 'controle', revision: 0 };
  const transfer = (dest, opts) => transferLabRevision(
    f.env, request(f, '/transfer', { method: 'POST', ...opts }),
    { source, target: dest, operationId: 'maono-hml-copy-0001' });
  const before = f.calls.length;
  await assert.rejects(transfer(target, { host: wrong }), { status: 403 });
  await assert.rejects(transfer(other), { status: 403 });
  for (const entry of JSON.parse(grants)) {
    f.env.LAB_TILES_DATASETS_JSON = JSON.stringify([entry]);
    await assert.rejects(transfer(target), { status: 403 });
  }
  assert.equal(f.calls.length, before);
  assert.equal(f.project(2).config_revision, 0);
  assert.equal(f.project(3).config_revision, 0);
  const original = f.ledger();
  f.env.LAB_TILES_DATASETS_JSON = grants;
  const copied = await transfer(target);
  assert.equal(copied.state, 'PUBLISHED');
  await opened(f, 'destino');
  assert.deepEqual(f.ledger(), original);
  assert.notEqual(f.project(1).config_storage_ref, f.project(2).config_storage_ref);
});

for (const [name, revoke] of [
  ['mudança da organização QA', f => { f.env.MAONO_PREVIEW_QA_ORG_ID = '2'; }],
  ['fim da autorização de escrita', f => { f.env.MAONO_PREVIEW_MUTATIONS_ENABLED = 'false'; }],
  ['perda da permissão da base', f => {
    f.db.exec("UPDATE user_permissions SET active=0 WHERE user_id=1 AND permission='organization.projects.geojson.view'");
  }],
]) test('7.2 | A fila revalida a permissão antes de publicar após ' + name, async t => {
  const f = await setup(t);
  f.env.PROJECT_DURABLE_SAVE_INLINE_ENABLED = 'false';
  assert.equal((await start(f)).status, 201);
  const held = await parse(await put(f));
  assert.equal(held.status, 202);
  assert.equal(held.data.operation.state, 'PAYLOAD_STORED');
  const operation = f.db.prepare('SELECT * FROM project_save_operations WHERE operation_id=?').get(id);
  revoke(f);
  const failed = await processProjectSaveOperation(f.env, { operation });
  assert.equal(failed.state, 'FAILED_FINAL');
  assert.equal(failed.receipt_json, null);
  assert.equal(f.project().config_revision, 0);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM project_config_revisions WHERE published_at IS NOT NULL").get().n, 0);
});

test('7.2 | Uma edição apenas dos pontos não pode apagar a referência salva', async t => {
  const f = await setup(t);
  await saved(f);
  const before = f.ledger();
  const edit = await manifest(config('pontos'), { kind: 'update', expected: 1, operationId: 'maono-hml-somente-pontos' });
  const result = await parse(await start(f, { body: edit.input }));
  assert.equal(result.status, 409);
  assert.equal(result.data.error.code, 'LAB_PROJECT_REMOVAL_REQUIRED');
  assert.deepEqual(f.ledger(), before);
  await opened(f);
});

test('7.2 | Projeto sem IBGE continua gravável no Preview mesmo sem habilitar a integração', async t => {
  const f = await setup(t);
  f.env.LAB_TILES_ENABLED = 'false';
  f.env.LAB_TILES_SAVE_ENABLED = 'false';
  const local = config('sem-base-geografica');
  const edit = await manifest(local, { kind: 'update', operationId: id });
  assert.equal((await start(f, { body: edit.input })).status, 201);
  const result = await parse(await put(f, { body: edit.bytes }));
  assert.equal(result.data.operation.state, 'PUBLISHED');
  const file = await call(f, stream);
  assert.equal(file.status, 200);
  assert.equal(file.headers.has('X-Maono-Lab-Receipt'), false);
  assert.deepEqual(await file.json(), local);
});
