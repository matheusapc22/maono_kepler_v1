import assert from 'node:assert/strict';
import test from 'node:test';
import { schemaMigration } from './helpers/schema-migration.mjs';
import { local } from './helpers/project-trash-write-fixture.mjs';
import { config, largeConfig, register, upload, request } from './helpers/durable-project-http.mjs';
import { onRequest as navigation } from '../functions/api/projects/[slug]/map-navigation.js';
import {
  acquireProjectSaveUpload,
  recoverProjectSaveUpload,
} from '../functions/_lib/project-save-operations.js';
import { failWaitingPreview, recoverPreviewUpload } from '../functions/_lib/project-preview-operations.js';
import { trashConflict } from '../functions/_lib/project-trash-write-guard.js';
import { runProjectSaveRecovery } from '../workers/project-save-operations.js';
import { runProjectPreviewRecovery } from '../workers/project-preview-operations.js';
import { png } from './helpers/project-preview-fixture.mjs';
import { localStorage } from './helpers/project-save-operation-fixture.mjs';
import { previewSha256 } from '../functions/_lib/project-preview-png.js';
import {
  registerPreviewOperation,
  acquirePreviewUpload,
  markPreviewPayloadStored,
} from '../functions/_lib/project-preview-operations.js';
import { uploadPreviewPayload } from '../functions/_lib/project-preview-payload.js';

async function previewData(f) {
  localStorage({ sqlite: f.db, env: f.env });
  f.env.PROJECT_PREVIEW_OPERATIONS_V1 = 'true';
  f.env.PROJECT_PREVIEW_PROCESSOR_ENABLED = 'true';
  const bytes = png();
  const manifest = {
    operationId: 'rf03-preview-0001',
    saveOperationId: f.db
      .prepare(
        "SELECT operation_id FROM project_save_operations WHERE state='PUBLISHED' ORDER BY expected_config_revision DESC",
      )
      .get().operation_id,
    organizationId: '1',
    projectId: '1',
    revision: f.project().config_revision,
    configChecksum: f.project().config_checksum,
    editorSessionId: 'rf03-editor-session-001',
    editGeneration: 1,
    rendererVersion: 'maono-png-v2',
    imageChecksum: await previewSha256(bytes),
    sizeBytes: bytes.length,
    captureMethod: 'canvas',
  };
  return { manifest, bytes };
}
for (const stage of ['new', 'registered', 'restored-between']) {
  test('DENY stale save ' + stage, async (t) => {
    const { f, transition } = await local(t);
    if (stage === 'new') transition(1);
    const map = config('rf03-stale-save');
    const operation = await register(f, map, {
      kind: 'update',
      expected: 1,
      operationId: 'rf03-upload-' + stage + '-0001',
    });
    if (stage === 'new' && operation.status !== 201) {
      assert.equal(operation.status, 409);
      assert.equal(operation.data.error.code, trashConflict);
      assert.equal(f.project().config_revision, 1);
      return;
    }
    if (stage !== 'new') {
      assert.equal(operation.status, 201);
      transition(1);
      if (stage === 'restored-between') transition(2);
    }
    const prior = f.calls.length;
    const result = operation.status === 201 ? await upload(f, operation) : operation;
    t.diagnostic(
      'save ' +
        JSON.stringify({
          stage,
          register: operation.status,
          upload: result.status,
          providerCalls: f.calls.length - prior,
          revision: f.project().config_revision,
          code: result.data.error?.code,
        }),
    );
    assert.equal(f.project().config_revision, 1);
    assert.equal(f.calls.length, prior);
    assert.equal(result.status, 409);
    assert.equal(result.data.error.code, trashConflict);
  });
}

for (const context of ['current', 'archived', 'restored']) {
  test((context === 'current' ? 'CTRL' : 'DENY') + ' save recovery ' + context, async (t) => {
    const { f, transition } = await local(t);
    f.env.PROJECT_DURABLE_SAVE_INLINE_ENABLED = 'false';
    f.env.PROJECT_DURABLE_SAVE_WORKER_ENABLED = 'true';
    const pending = await register(f, config('staged'), {
      kind: 'update',
      expected: 1,
      operationId: 'rf03-queued-save-0001',
    });
    assert.equal(pending.status, 201);
    const uploaded = await upload(f, pending);
    assert.equal(uploaded.status, 202);
    assert.equal(f.project().config_revision, 1);
    if (context !== 'current') transition(1);
    if (context === 'restored') transition(2);
    const calls = f.calls.length;
    await runProjectSaveRecovery(f.env);
    const state = f.db
      .prepare('SELECT state FROM project_save_operations WHERE operation_id=?')
      .get(pending.input.operationId).state;
    const revision = f.project().config_revision;
    t.diagnostic(
      'worker-save ' + JSON.stringify({ context, state, revision, providerCalls: f.calls.length - calls }),
    );
    assert.equal(revision, context === 'current' ? 2 : 1);
    if (context !== 'current') {
      assert.equal(state, 'CONFLICT');
      assert.equal(f.calls.length, calls);
      assert.equal(
        f.db.prepare('SELECT count(*) AS n FROM project_config_revisions WHERE revision=2').get().n,
        0,
      );
      assert.equal(
        f.db
          .prepare("SELECT count(*) AS n FROM project_save_outbox WHERE effect='PROCESS' AND state='PENDING'")
          .get().n,
        0,
      );
      assert.equal((await runProjectSaveRecovery(f.env)).inspected, 0);
    }
  });
  test((context === 'current' ? 'CTRL' : 'DENY') + ' preview recovery ' + context, async (t) => {
    const { f, transition } = await local(t);
    const { manifest, bytes } = await previewData(f);
    const op = await registerPreviewOperation(f.env, { actor: f.user, project: f.project(), manifest });
    const claimed = await acquirePreviewUpload(f.env, { operation: op });
    const artifact = await uploadPreviewPayload(f.env, {
      operation: claimed,
      project: f.project(),
      body: bytes,
    });
    const queued = await markPreviewPayloadStored(f.env, { operation: claimed, artifact });
    assert.equal(queued.state, 'PAYLOAD_STORED');
    if (context !== 'current') transition(1);
    if (context === 'restored') transition(2);
    const result = await runProjectPreviewRecovery(f.env);
    const { preview_status, preview_artifact_id } = f.project();
    t.diagnostic(
      'worker-preview ' +
        JSON.stringify({
          context,
          ready: result.ready,
          preview_status,
          newArtifact: preview_artifact_id === op.id,
        }),
    );
    assert.equal(preview_artifact_id === op.id, context === 'current');
    if (context !== 'current') {
      assert.equal(
        f.db.prepare('SELECT state FROM project_preview_operations WHERE id=?').get(op.id).state,
        'SUPERSEDED',
      );
      assert.equal(
        f.db.prepare("SELECT count(*) AS n FROM project_preview_outbox WHERE state='PENDING'").get().n,
        0,
      );
      assert.equal((await runProjectPreviewRecovery(f.env)).inspected, 0);
    }
    assert.equal(result.ready, context === 'current' ? 1 : 0);
  });
}

const attempt = (f, trashVersion, operationId = 'rf03-edit-attempt-0001') =>
  register(f, config('edit'), {
    expected: f.project().config_revision,
    kind: 'update',
    operationId,
    input: { trashVersion },
  });
const existing = (f, id) =>
  f.db.prepare('SELECT * FROM project_save_operations WHERE operation_id=?').get(id);
const startPreview = (f, manifest) =>
  registerPreviewOperation(f.env, { actor: f.user, project: f.project(), manifest });
async function queuePreview(f, trashVersion) {
  const { manifest, bytes } = await previewData(f);
  const op = await startPreview(f, { ...manifest, trashVersion });
  const claimed = await acquirePreviewUpload(f.env, { operation: op });
  const artifact = await uploadPreviewPayload(f.env, {
    operation: claimed,
    project: f.project(),
    body: bytes,
  });
  return markPreviewPayloadStored(f.env, { operation: claimed, artifact });
}

test('RF03A • an old tab cannot start a new save after a restore. Reopen, edit, retry and publish a fresh preview', async (t) => {
  const { f, slug, transition } = await local(t);
  const open = async () =>
    navigation({
      env: f.env,
      params: { slug },
      request: request(f, '/api/projects/' + slug + '/map-navigation?mode=editor'),
    });
  const old = await (await open()).json();
  assert.equal(old.trashVersion, 0);
  transition(1);
  assert.equal((await open()).status, 404); // RF-03B hides archived maps on ordinary GETs.
  transition(2);
  const before = f.calls.length;
  for (const version of [
    undefined,
    null,
    '2',
    false,
    -2,
    3,
    4,
    2.5,
    Number.MAX_SAFE_INTEGER + 1,
    old.trashVersion,
  ]) {
    const denied = await attempt(f, version);
    assert.equal(denied.status, 409, JSON.stringify(denied.data));
    assert.equal(denied.data.error.code, trashConflict);
  }
  assert.equal(f.calls.length, before);
  assert.equal(existing(f, 'rf03-edit-attempt-0001'), undefined);
  const fresh = await (await open()).json();
  assert.equal(fresh.trashVersion, 2);
  const pending = await attempt(f, fresh.trashVersion);
  assert.equal(pending.status, 201);
  assert.equal(JSON.parse(existing(f, pending.input.operationId).domain_json).trashVersion, 2);
  const result = await upload(f, pending);
  assert.equal(result.status, 200);
  assert.equal((await attemptReplay(f, pending, 2)).data.operation.state, 'PUBLISHED');
  assert.equal(f.project().config_revision, 2);
  assert.equal(
    f.db.prepare('SELECT count(*) AS n FROM project_config_revisions WHERE revision=2').get().n,
    1,
  );
  const queued = await queuePreview(f, 2);
  assert.equal(JSON.parse(queued.manifest_json).trashVersion, 2);
  assert.equal((await runProjectPreviewRecovery(f.env)).ready, 1);
  assert.equal(f.project().preview_artifact_id, queued.id);
  transition(3);
  transition(4);
  assert.equal((await attemptReplay(f, pending, 2)).status, 409);
  assert.equal((await attemptReplay(f, pending, 4)).status, 409);
  assert.equal(existing(f, pending.input.operationId).state, 'PUBLISHED');
});

function attemptReplay(f, pending, trashVersion) {
  return register(f, config('edit'), {
    expected: 1,
    kind: 'update',
    operationId: pending.input.operationId,
    input: { trashVersion },
  });
}

for (const kind of ['save', 'preview']) {
  test(
    'RF03A • archive and restore at the final ' +
      kind +
      ' transaction rolls back publication and closes the outbox',
    async (t) => {
      const hooks = {};
      const { f, transition } = await local(t, hooks);
      const save = kind === 'save';
      let operation;
      if (save) {
        f.env.PROJECT_DURABLE_SAVE_INLINE_ENABLED = 'false';
        f.env.PROJECT_DURABLE_SAVE_WORKER_ENABLED = 'true';
        const pending = await attempt(f, 0);
        assert.equal((await upload(f, pending)).status, 202);
        operation = existing(f, pending.input.operationId);
      } else operation = await queuePreview(f, 0);
      const snapshot = f.project();
      let injected = 0;
      hooks.beforeBatch = ({ statements }) => {
        if (
          statements[0].sql.includes(
            save ? 'UPDATE projects SET config_revision' : "UPDATE projects SET preview_status='READY'",
          )
        ) {
          transition(1);
          transition(2);
          injected++;
        }
      };
      if (save) await runProjectSaveRecovery(f.env);
      else await runProjectPreviewRecovery(f.env);
      assert.equal(injected, 1);
      assert.deepEqual(f.project(), snapshot);
      const row = f.db
        .prepare('SELECT state,error_code,receipt_json FROM project_' + kind + '_operations WHERE id=?')
        .get(operation.id);
      assert.equal(row.state, save ? 'CONFLICT' : 'SUPERSEDED');
      assert.equal(row.error_code, trashConflict);
      assert.equal(row.receipt_json, null);
      assert.equal(
        f.db
          .prepare(
            'SELECT count(*) AS n FROM project_' + kind + "_outbox WHERE operation_id=? AND state<>'DONE'",
          )
          .get(operation.id).n,
        0,
      );
      assert.equal(
        f.db.prepare('SELECT count(*) AS n FROM project_config_revisions WHERE revision>1').get().n,
        0,
      );
      assert.equal(
        f.db
          .prepare("SELECT count(*) AS n FROM project_save_outbox WHERE operation_id=? AND effect='AUDIT'")
          .get(operation.id).n,
        0,
      );
    },
  );
  test('RF03A • recheck ' + kind + ' admission in the actual write', async (t) => {
    const hooks = {};
    const { f, transition } = await local(t, hooks);
    const snapshot = f.project();
    let hit = false;
    function race() {
      transition(1);
      transition(2);
      hit = true;
    }
    if (kind === 'save') {
      hooks.beforeSql = ({ sql }) => {
        if (sql.startsWith('INSERT INTO project_save_operations')) race();
      };
      const op = await attempt(f, 0);
      assert.equal(op.status, 409);
      assert.equal(op.data.error.code, trashConflict);
      assert.equal(existing(f, op.input.operationId), undefined);
    } else {
      const { manifest } = await previewData(f);
      hooks.beforeBatch = ({ statements }) => {
        if (statements[0].sql.includes('SET preview_operation_id=')) race();
      };
      await assert.rejects(startPreview(f, manifest), { code: trashConflict });
      assert.equal(f.db.prepare('SELECT count(*) AS n FROM project_preview_operations').get().n, 0);
    }
    assert.ok(hit);
    assert.deepEqual(f.project(), snapshot);
  });
  test('RF03A • expired ' + kind + ' upload cannot be recovered from another cycle', async (t) => {
    const { f, transition } = await local(t);
    let op;
    if (kind === 'save') {
      const pending = await attempt(f, 0);
      op = await acquireProjectSaveUpload(f.env, { operation: existing(f, pending.input.operationId) });
    } else {
      const { manifest } = await previewData(f);
      op = await acquirePreviewUpload(f.env, { operation: await startPreview(f, manifest) });
    }
    f.db.prepare('UPDATE project_' + kind + '_operations SET lease_until=0 WHERE id=?').run(op.id);
    transition(1);
    transition(2);
    let storageCalls = 0;
    const touch = async () => {
      storageCalls++;
    };
    const recovered =
      kind === 'save'
        ? await recoverProjectSaveUpload(f.env, { operation: op, recoverPayload: touch })
        : await recoverPreviewUpload(f.env, { operation: op, verifyPayload: touch });
    assert.equal(storageCalls, 0);
    assert.equal(recovered.state, kind === 'save' ? 'CONFLICT' : 'SUPERSEDED');
    assert.equal(recovered.error_code, trashConflict);
  });
}
test('RF03A • stale PNG or failure cannot replace or mark a valid thumbnail as failed', async (t) => {
  const { f, transition } = await local(t);
  const first = await queuePreview(f, 0);
  assert.equal((await runProjectPreviewRecovery(f.env)).ready, 1);
  const { manifest } = await previewData(f);
  const waiting = await startPreview(f, { ...manifest, operationId: 'second-preview-0001' });
  const before = f.project();
  transition(1);
  await assert.rejects(startPreview(f, { ...manifest, operationId: 'third-preview-0001' }), {
    code: trashConflict,
  });
  transition(2);
  await assert.rejects(startPreview(f, { ...manifest, operationId: 'third-preview-0001' }), {
    code: trashConflict,
  });
  await failWaitingPreview(f.env, { operation: waiting });
  assert.deepEqual(f.project(), before);
  assert.equal(f.project().preview_artifact_id, first.id);
});
test('RF03A • M-01 absent and activation off requires no journal. Activation with an unreadable journal never permits upload', async (t) => {
  const hooks = { schemaSql: schemaMigration('0049_project_trash.sql').before };
  const { f } = await local(t, hooks, false);
  assert.equal(
    f.db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name='project_trash_events'").get().n,
    0,
  );
  let reads = 0;
  hooks.beforeSql = ({ sql }) => {
    if (sql.includes('project_trash_events')) reads++;
  };
  const old = await attempt(f, undefined);
  assert.equal(old.status, 201);
  assert.equal(reads, 0);
  f.env.PROJECT_TRASH_WRITE_GUARD_V1 = 'true';
  const before = f.calls.length;
  const res = await upload(f, old);
  assert.equal(res.status, 503);
  assert.equal(res.data.error.code, 'PROJECT_TRASH_CHECK_UNAVAILABLE');
  assert.equal(f.calls.length, before);
  assert.ok(reads > 0);
  assert.equal(f.project().config_revision, 1);
});
test('RF03A • pre-activation operation missing version cannot cross restore. No silent downgrade of new jobs', async (t) => {
  const { f, transition } = await local(t, {}, false);
  const pending = await attempt(f, undefined);
  f.env.PROJECT_TRASH_WRITE_GUARD_V1 = 'true';
  assert.equal((await attempt(f, 0)).status, 201);
  transition(1);
  transition(2);
  assert.equal((await upload(f, pending)).status, 409);
  const fresh = await attempt(f, 2, 'fresh-operation-0001');
  delete f.env.PROJECT_TRASH_WRITE_GUARD_V1;
  assert.equal((await upload(f, fresh)).status, 503);
  assert.equal(f.project().config_revision, 1);
});

for (const phase of ['start', 'finish']) {
  test(
    'RF03A • archive during simulated provider ' + phase + ' never changes the published file',
    async (t) => {
      const hooks = {};
      const { f, transition } = await local(t, hooks);
      const pending = await attempt(f, 0);
      const prior = f.project();
      const objects = f.objects.size;
      let hit = 0;
      hooks.afterProvider = ({ op }) => {
        if (op === 'upload_session/' + phase) {
          transition(1);
          transition(2);
          hit++;
        }
      };
      const result = await upload(f, pending);
      assert.equal(hit, 1);
      assert.equal(result.status, 409);
      assert.equal(result.data.error.code, trashConflict);
      const operation = existing(f, pending.input.operationId);
      assert.equal(operation.state, 'CONFLICT');
      assert.equal(operation.receipt_json, null);
      assert.deepEqual(f.project(), prior);
      assert.equal(f.calls.filter((c) => c.op === 'delete_v2').length, 0);
      assert.equal(f.objects.size, objects + (phase === 'finish' ? 1 : 0));
      if (phase === 'finish') assert.ok(operation.storage_ref);
    },
  );
}
test('RF03A • stale preview claim fails before new storage access after restore', async (t) => {
  const { f, transition } = await local(t);
  const { manifest } = await previewData(f);
  const op = await startPreview(f, manifest);
  transition(1);
  transition(2);
  await assert.rejects(acquirePreviewUpload(f.env, { operation: op }), { code: trashConflict });
  assert.equal(
    f.db.prepare('SELECT state FROM project_preview_operations WHERE id=?').get(op.id).state,
    'SUPERSEDED',
  );
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM local_storage_objects').get().n, 0);
});
test('RF03A • guards are scoped to one project, current permissions still required on restore', async (t) => {
  const { f, transition } = await local(t);
  const { insertEvent, values } = await import('./helpers/project-trash-contract.mjs');
  f.db.prepare(insertEvent).run(...values(1, { project: 81, org: 1, actor: 3 }));
  const current = await attempt(f, 0);
  assert.equal((await upload(f, current)).status, 200);
  transition(1);
  transition(2);
  f.db.exec('DELETE FROM user_projects WHERE project_id=1 AND user_id=1');
  const blocked = await attempt(f, 2, 'revoked-editor-0001');
  assert.ok([403, 404].includes(blocked.status));
  assert.equal(f.project().config_revision, 2);
});

test('RF03A • a read error with M-01 active blocks the old receipt and a new write', async (t) => {
  const hooks = {};
  const { f } = await local(t, hooks);
  const old = await attempt(f, 0);
  assert.equal((await upload(f, old)).status, 200);
  hooks.beforeSql = ({ sql }) => {
    if (sql.includes('project_trash_events')) throw new Error('injected journal failure');
  };
  assert.equal((await upload(f, old)).status, 503);
  const fresh = await attempt(f, 0, 'attempt-on-error');
  assert.equal(fresh.status, 503);
  assert.equal(fresh.data.error.code, 'PROJECT_TRASH_CHECK_UNAVAILABLE');
  assert.equal(f.project().config_revision, 2);
});

test('RF03A • an 8 MiB transfer stops at the next block after an archive/restore', async (t) => {
  const hooks = {};
  const { f, transition } = await local(t, hooks);
  const pending = await register(f, largeConfig('multiple-blocks'), {
    expected: 1,
    kind: 'update',
    operationId: 'rf03-long-0001',
    input: { trashVersion: 0 },
  });
  const prior = f.project();
  const before = f.calls.length;
  hooks.afterProvider = ({ op }) => {
    if (op === 'upload_session/append_v2') {
      transition(1);
      transition(2);
    }
  };
  const result = await upload(f, pending);
  assert.equal(result.status, 409);
  assert.equal(result.data.error.code, trashConflict);
  const calls = f.calls.slice(before);
  assert.equal(calls.filter((c) => c.op === 'upload_session/append_v2').length, 1);
  assert.equal(calls.filter((c) => c.op === 'upload_session/finish').length, 0);
  assert.deepEqual(f.project(), prior);
});
