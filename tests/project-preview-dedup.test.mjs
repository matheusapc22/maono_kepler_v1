import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as dropbox from '../functions/_lib/dropbox.js';
import * as http from '../functions/_lib/http.js';
import * as pngTools from '../functions/_lib/project-preview-png.js';
import * as payload from '../functions/_lib/project-preview-payload.js';
import { visibleProjectSql } from '../functions/_lib/project-trash-visibility.js';
import {
  acquirePreviewUpload, markPreviewPayloadStored, reconcilePreviewOperations
} from '../functions/_lib/project-preview-operations.js';
import { endpoint, fixture, png, request } from './helpers/project-preview-fixture.mjs';
import { storeConfig } from './helpers/project-save-operation-fixture.mjs';
import { processProjectSaveOperation } from '../functions/_lib/project-save-operations.js';

const count = f => f.row("SELECT count(*) AS n FROM local_storage_objects WHERE path LIKE '%.png'").n;
const get = (f, op, overrides) => request(f, 'GET', `?artifactId=${op.id}&v=${op.revision}`, null, overrides);
const put = (f, op, bytes = f.bytes) => request(f, 'PUT', '?operationId=' + op.operation_id, bytes);
async function inventory(f) {
  const source = readFileSync(new URL('../functions/api/admin/project-previews/reconcile.js', import.meta.url), 'utf8');
  const handler = endpoint(source, {
    ...dropbox, ...http, ...payload, ...pngTools, visibleProjectSql,
    requireSession: async () => ({ role: 'super_admin' }), getActiveOrganizationId: () => 1,
  });
  const response = await handler({ env: f.env, request: new Request('https://test.invalid/', { method: 'POST', body: '{}' }) });
  assert.equal(response.status, 200);
  return response.json();
}

test('PNG dedup is opt-in at registration and each operation keeps its original format', async t => {
  const f = await fixture(t);
  const legacy = await f.register();
  assert.equal(legacy.storage_ref, `${legacy.storage_root}/.maono-preview-1-1-${legacy.id}.png`);
  f.env.PROJECT_PREVIEW_DEDUP_V1 = 'true';
  assert.equal((await f.register()).storage_ref, legacy.storage_ref);
  assert.equal((await put(f, legacy)).status, 200);
  const next = await f.register({ operationId: 'dedup-next-operation' });
  const hash = f.manifest.imageChecksum;
  assert.equal(next.storage_ref, `project-preview://organizations/1/projects/1/sha256/${hash}/operations/${next.id}`);
  assert.equal(payload.previewArtifactFileName(next), `.maono-preview-1-1-sha256-${hash}.png`);
  f.env.PROJECT_PREVIEW_DEDUP_V1 = 'false';
  assert.equal((await f.register({ operationId: next.operation_id })).storage_ref, next.storage_ref);
  assert.equal((await put(f, next)).status, 200);
  assert.equal((await get(f, legacy)).status, 200);
  assert.equal((await get(f, next)).status, 200);
  assert.equal(count(f), 2);
  const report = await inventory(f);
  assert.equal(report.dryRun, true);
  assert.equal(report.ready, 1);
  assert.equal(report.records[0].artifactId, next.id);
  const last = await f.register({ operationId: 'new-legacy-operation' });
  assert.equal(last.storage_ref, `${last.storage_root}/.maono-preview-1-1-${last.id}.png`);
});

test('identical PNGs from separate saves share one file and keep both authenticated historical receipts', async t => {
  const f = await fixture(t);
  f.env.PROJECT_PREVIEW_DEDUP_V1 = 'true';
  const first = await f.ready();
  const config = { version: 'v1', config: { visState: { layers: [] } }, datasets: [] };
  const operation = await storeConfig(f, config, 'operation-save-0002');
  const save = await processProjectSaveOperation(f.env, { operation });
  assert.equal(save.state, 'PUBLISHED');
  assert.equal(f.project().preview_artifact_id, first.id);
  const next = await f.register({
    operationId: 'dedup-second-preview', saveOperationId: save.operation_id, revision: 2, configChecksum: save.checksum,
  });
  const second = await f.process(await f.upload(next));
  assert.equal(second.state, 'READY');
  assert.notEqual(first.storage_ref, second.storage_ref);
  assert.equal(payload.previewArtifactFileName(first), payload.previewArtifactFileName(second));
  assert.equal(f.project().preview_artifact_id, second.id);
  delete f.env.PROJECT_PREVIEW_DEDUP_V1;
  for (const op of [first, second]) {
    const image = await get(f, op);
    assert.equal(image.status, 200);
    assert.equal(image.headers.get('X-Maono-Thumbnail-Revision'), String(op.revision));
    assert.equal(image.headers.get('X-Maono-Thumbnail-Artifact'), op.id);
    assert.deepEqual(new Uint8Array(await image.arrayBuffer()), f.bytes);
    const replay = await (await put(f, op)).json();
    assert.deepEqual(replay.operation.receipt, JSON.parse(op.receipt_json));
    assert.doesNotMatch(JSON.stringify(replay), /project-preview:|\.maono-preview-/);
  }
  assert.equal(count(f), 1);
  let checks = 0;
  const revoked = await get(f, first, { requireProjectPermission: async () => {
    if (++checks === 2) throw Object.assign(new Error('revoked'), { status: 403, code: 'FORBIDDEN' });
  } });
  assert.equal(revoked.status, 403);
});

test('distinct PNGs use distinct files and a rejected payload cannot select an existing file by hash', async t => {
  const f = await fixture(t);
  f.env.PROJECT_PREVIEW_DEDUP_V1 = 'true';
  const first = await f.ready();
  const bytes = png({ shade: 90 });
  const bad = await f.register({ operationId: 'dedup-wrong-content' });
  assert.equal((await put(f, bad, bytes)).status, 422);
  assert.equal(f.project().preview_artifact_id, first.id);
  const next = await f.register({
    operationId: 'dedup-valid-content', imageChecksum: await pngTools.previewSha256(bytes), sizeBytes: bytes.length,
  });
  assert.equal((await put(f, next, bytes)).status, 200);
  assert.equal(count(f), 2);
  assert.deepEqual(new Uint8Array(await (await get(f, first)).arrayBuffer()), f.bytes);
  assert.deepEqual(new Uint8Array(await (await get(f, next)).arrayBuffer()), bytes);
});

test('same-size provider corruption fails closed without overwriting the file or replacing the fallback', async t => {
  const f = await fixture(t);
  const legacy = await f.ready();
  f.env.PROJECT_PREVIEW_DEDUP_V1 = 'true';
  const op = await f.register({ operationId: 'dedup-corrupt-storage' });
  const name = payload.previewArtifactFileName(op), wrong = png({ shade: 90 });
  assert.equal(wrong.length, f.bytes.length);
  await dropbox.uploadDropboxBinaryFile(f.env, op.storage_root, name, wrong, 'image/png', { writeMode: 'create' });
  const response = await put(f, op);
  assert.equal(response.status, 422);
  assert.equal((await response.json()).error.code, 'THUMBNAIL_CHECKSUM_MISMATCH');
  assert.equal((await f.get(op.operation_id)).state, 'FAILED_FINAL');
  assert.equal(f.project().preview_artifact_id, legacy.id);
  assert.equal((await get(f, legacy)).status, 200);
  const file = await dropbox.downloadDropboxBinaryFile(f.env, op.storage_root, name);
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), wrong);
});

test('racing creates verify the winner, retain both journals and fence the superseded writer', async t => {
  const f = await fixture(t);
  f.env.PROJECT_PREVIEW_DEDUP_V1 = 'true';
  const first = await acquirePreviewUpload(f.env, { operation: await f.register() });
  const second = await acquirePreviewUpload(f.env, { operation: await f.register({ operationId: 'dedup-racing-create' }) });
  // Both metadata probes must see a miss before either exclusive INSERT.
  const prepare = f.env.DB.prepare;
  let inserts = 0, conflicts = 0, release;
  const gate = new Promise(resolve => { release = resolve; });
  f.env.DB.prepare = sql => {
    const stmt = prepare(sql);
    if (/INSERT INTO local_storage_objects/.test(sql)) {
      const run = stmt.run;
      stmt.run = async () => {
        if (++inserts === 2) release();
        await gate;
        try { return await run(); }
        catch (error) { conflicts++; throw error; }
      };
    }
    return stmt;
  };
  const [old, current] = await Promise.all([first, second].map(async operation => {
    const artifact = await payload.uploadPreviewPayload(f.env, { operation, project: f.project(), body: f.bytes });
    assert.equal(artifact.storageRef, operation.storage_ref);
    return markPreviewPayloadStored(f.env, { operation, artifact });
  }));
  assert.equal(inserts, 2);
  assert.equal(conflicts, 1);
  assert.equal((await f.process(current)).state, 'READY');
  assert.equal((await f.process(old)).state, 'SUPERSEDED');
  assert.equal(f.project().preview_artifact_id, second.id);
  assert.equal(count(f), 1);
});

test('worker uses the registered path after a lost journal commit even when the switch is off', async t => {
  const f = await fixture(t);
  f.env.PROJECT_PREVIEW_DEDUP_V1 = 'true';
  const operation = await acquirePreviewUpload(f.env, { operation: await f.register() });
  const artifact = await payload.uploadPreviewPayload(f.env, { operation, project: f.project(), body: f.bytes });
  f.failAt(2);
  await assert.rejects(markPreviewPayloadStored(f.env, { operation, artifact }));
  f.env.PROJECT_PREVIEW_DEDUP_V1 = 'false';
  f.sqlite.exec('UPDATE project_preview_operations SET lease_until=0');
  assert.equal((await reconcilePreviewOperations(f.env)).ready, 1);
  assert.equal((await get(f, operation)).status, 200);
  assert.equal(count(f), 1);
});

test('content paths are scoped to the project and organization, even under a shared root', async t => {
  const f = await fixture(t);
  f.env.PROJECT_PREVIEW_DEDUP_V1 = 'true';
  const op = await f.ready();
  for (const scope of [{ project_id: 2 }, { organization_id: 2 }]) {
    const other = { ...op, ...scope };
    assert.throws(() => payload.previewArtifactFileName(other), { code: 'PROJECT_PREVIEW_STORAGE_CONTEXT_CHANGED' });
    other.storage_ref = payload.previewArtifactRef(other);
    assert.notEqual(payload.previewArtifactFileName(other), payload.previewArtifactFileName(op));
    await assert.rejects(payload.verifyStoredPreview(f.env, { operation: other, project: f.project() }),
      { code: 'PROJECT_PREVIEW_STORAGE_CONTEXT_CHANGED' });
    const project = { ...f.project(), id: other.project_id, organization_id: other.organization_id };
    assert.equal(await payload.verifyStoredPreview(f.env, { operation: other, project, missingAllowed: true }), null);
  }
  assert.throws(() => payload.previewArtifactFileName({ ...op, storage_ref: op.storage_ref + '/extra' }));
  assert.throws(() => payload.previewArtifactFileName({ ...op, image_checksum: '../invalid' }));
  assert.throws(() => payload.previewArtifactFileName({ ...op, image_checksum: 'b'.repeat(64) }));
});
