// Uses the same isolated, network-disabled D1 adapter as RF-02. Only domain storage is stubbed.
import assert from 'node:assert/strict';
import test from 'node:test';
import { localTrashD1 } from './helpers/project-trash-d1.mjs';
import { schemaMigration } from './helpers/schema-migration.mjs';
import { values, insertEvent } from './helpers/project-trash-contract.mjs';
import { artifact, manifest, verify } from './helpers/project-save-operation-fixture.mjs';
import {
  acquireProjectSaveUpload,
  markProjectSavePayloadStored,
  processProjectSaveOperation,
  registerProjectSaveOperation,
} from '../functions/_lib/project-save-operations.js';
import {
  acquirePreviewUpload,
  markPreviewPayloadStored,
  processPreviewOperation,
  registerPreviewOperation,
} from '../functions/_lib/project-preview-operations.js';
import { trashConflict } from '../functions/_lib/project-trash-write-guard.js';

test('RF03A • D1 rejects publish-time races and allows fresh versions', { timeout: 120000 }, async (t) => {
  const { db, setup } = await localTrashD1(t);
  await setup(schemaMigration('0049_project_trash.sql').schema);
  await setup(`INSERT INTO users(id,email,name,role,password_hash) VALUES
 (1,'owner@offline.invalid','Owner','client','unused'),(3,'super@offline.invalid','Supervisor','super_admin','unused');
 INSERT INTO organizations(id,name,slug,dropbox_root_path,storage_status) VALUES (1,'Project guard','guard','/guard','READY');
 INSERT INTO organization_users(organization_id,user_id,access_level) VALUES(1,1,'owner');
 INSERT INTO projects(id,name,slug,organization_id,dropbox_root_path,lifecycle_state,lifecycle_version,active,created_by)
 VALUES(1,'Offline map','guard-map',1,'/guard/map','ACTIVE',1,1,1);
 INSERT INTO user_projects(user_id,project_id,access_level) VALUES(1,1,'owner');`);
  const project = () => db.prepare('SELECT * FROM projects WHERE id=1').first();
  let inject = null;
  const env = {
    PROJECT_DURABLE_SAVE_V1: 'true',
    PROJECT_PREVIEW_OPERATIONS_V1: 'true',
    PROJECT_PREVIEW_PROCESSOR_ENABLED: 'true',
    PROJECT_TRASH_WRITE_GUARD_V1: 'true',
    DB: {
      ...db,
      async batch(statements) {
        if (inject && statements[0].sql.startsWith('UPDATE projects SET')) {
          const version = inject;
          inject = null;
          for (const v of [version, version + 1])
            await db
              .prepare(insertEvent)
              .bind(...values(v, { actor: 3, project: 1 }))
              .run();
        }
        return db.batch(statements);
      },
    },
  };
  const actor = { id: 1 };
  async function save(version, race) {
    const initial = await registerProjectSaveOperation(env, {
      actor,
      project: await project(),
      operationId: 'rf03-d1-save-' + version,
      expectedConfigRevision: 0,
      manifest: manifest(),
      trashVersion: version,
    });
    const upload = await acquireProjectSaveUpload(env, { operation: initial });
    const stored = await markProjectSavePayloadStored(env, { operation: upload, artifact: artifact(upload) });
    if (race) inject = version + 1;
    return processProjectSaveOperation(env, { operation: stored, verifyPayload: verify });
  }
  const original = await project();
  const denied = await save(0, true);
  assert.equal(denied.state, 'CONFLICT');
  assert.equal(denied.error_code, trashConflict);
  assert.equal(denied.receipt_json, null);
  assert.deepEqual(await project(), original);
  assert.equal((await db.prepare('SELECT count(*) AS n FROM project_config_revisions').first()).n, 0);
  const published = await save(2, false);
  assert.equal(published.state, 'PUBLISHED');
  assert.equal((await project()).config_revision, 1);
  async function preview(version, race) {
    const registered = await registerPreviewOperation(env, {
      actor,
      project: await project(),
      manifest: {
        operationId: 'rf03-d1-preview-' + version,
        saveOperationId: published.operation_id,
        organizationId: '1',
        projectId: '1',
        revision: 1,
        configChecksum: published.checksum,
        trashVersion: version,
        editorSessionId: 'rf03-session-01',
        editGeneration: 1,
        rendererVersion: 'maono-png-v2',
        imageChecksum: 'c'.repeat(64),
        sizeBytes: 100,
        captureMethod: 'canvas',
      },
    });
    const op = await acquirePreviewUpload(env, { operation: registered });
    const image = {
      contentVerified: true,
      storageRef: op.storage_ref,
      imageChecksum: op.image_checksum,
      sizeBytes: op.size_bytes,
      storageProvider: 'dropbox',
      storageProviderVersion: 'v1',
    };
    const stored = await markPreviewPayloadStored(env, { operation: op, artifact: image });
    const before = await project();
    if (race) inject = version + 1;
    const result = await processPreviewOperation(env, {
      operation: stored,
      verifyPayload: async () => image,
    });
    if (race) assert.deepEqual(await project(), before);
    return result;
  }
  const stale = await preview(2, true);
  assert.equal(stale.state, 'SUPERSEDED');
  assert.equal(stale.error_code, trashConflict);
  assert.equal(stale.receipt_json, null);
  const current = await preview(4, false);
  assert.equal(current.state, 'READY');
  assert.equal((await project()).preview_artifact_id, current.id);
  assert.equal((await db.prepare('SELECT count(*) AS n FROM project_trash_events').first()).n, 4);
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results, []);
  assert.equal((await db.prepare('PRAGMA quick_check').first()).quick_check, 'ok');
});
