import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { roadmapGovernanceFixture } from './helpers/roadmap-governance-fixture.mjs';
import { onRequest as membership } from '../functions/api/admin/users/[id]/organizations/[organizationId].js';
import { runScheduledOrganizationDeletion } from '../workers/organization-deletion.js';

const migration = readFileSync(new URL('../migrations/0046_roadmap_governance.sql', import.meta.url), 'utf8');
const parts = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8').split(migration);
assert.equal(parts.length, 2, 'bootstrap must contain the exact migration 0046 once');
const schemaSql = parts[0];
const path = '/organizations/1/roadmap-governance';

function beforeRollout(t, hooks = {}) {
  const f = roadmapGovernanceFixture(t, { schemaSql, ...hooks });
  delete f.env.ROADMAP_GOVERNANCE_V1;
  f.db.exec("UPDATE organizations SET dropbox_root_path='/projects/offline-a' WHERE id=1");
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name LIKE '%roadmap_governance%'").get().n, 0);
  return f;
}

async function ok(response) {
  const { status, data } = await response;
  assert.equal(status, 200, JSON.stringify(data));
  return data;
}

async function assertUnavailable(f, code = 'ROADMAP_GOVERNANCE_DISABLED') {
  const workspace = await ok(f.call('/organizations'));
  assert.equal(workspace.capabilities.roadmapGovernance, false);
  assert.equal(workspace.capabilities.edits, true);
  const changes = () => f.db.prepare('SELECT total_changes() n').get().n;
  const before = changes();
  for (const result of [await f.call(path), await f.nominate()]) {
    assert.equal(result.status, 503);
    assert.equal(result.data.error.code, code);
  }
  assert.equal(changes(), before);
}

async function pauseAndResume(f) {
  for (const kind of ['pause', 'resume']) {
    const { organization } = await ok(f.call('/organizations/1'));
    const item = { id: 1, version: organization.version, reason: 'Ensaio da transição de governança' };
    const op = await ok(f.call('/operations', { kind, items: [item] }, { 'Idempotency-Key': crypto.randomUUID() }));
    const result = await ok(f.call(`/operations/${op.id}/step`, {}));
    assert.equal(result.items[0].state, 'succeeded', JSON.stringify(result));
    const updated = await ok(f.call('/organizations/1'));
    assert.equal(updated.organization.active, kind === 'resume');
  }
}

for (const audit of ['false', 'true']) {
  test(`Management works with G1 absent across the exact 0046 upgrade (general audit ${audit})`, async t => {
    const f = beforeRollout(t);
    f.env.ADMIN_AUDIT_OPERATIONS_V1 = audit;
    for (const upgrade of [false, true]) {
      if (upgrade) f.db.exec(migration);
      const start = f.sqlCalls.length;
      await assertUnavailable(f);
      await ok(f.call('/organizations/1/people'));
      await ok(f.call('/organizations/1/documents'));
      await ok(f.call('/organizations/1/activity'));
      await pauseAndResume(f);
      assert.equal(f.sqlCalls.slice(start).some(({ sql, args }) =>
        /roadmap_governance/.test(sql) || args.includes('roadmap_governance')), false, 'OFF must not probe the G1 schema');
    }
    assert.equal(f.state().manager_user_id, null);
    assert.deepEqual(f.events().map(event => event.action), ['pause', 'resume']);
  });
}

test('Premature opt-in and incomplete schema disable only G1', async t => {
  const f = beforeRollout(t);
  f.env.ROADMAP_GOVERNANCE_V1 = 'true';
  await assertUnavailable(f, 'ROADMAP_GOVERNANCE_SCHEMA_REQUIRED');
  f.db.exec(migration);
  assert.equal((await ok(f.call('/organizations'))).capabilities.roadmapGovernance, true);
  f.db.exec('DROP TRIGGER roadmap_governance_journal');
  await assertUnavailable(f, 'ROADMAP_GOVERNANCE_SCHEMA_REQUIRED');
  assert.equal(f.state().manager_user_id, null);
});

test('Switching G1 off preserves the appointment, audit and automatic invalidation', async t => {
  const f = beforeRollout(t);
  f.db.exec(migration);
  f.env.ROADMAP_GOVERNANCE_V1 = 'true';
  await ok(f.nominate());
  const initial = f.events();
  f.env.ROADMAP_GOVERNANCE_V1 = 'false';
  await assertUnavailable(f);
  await pauseAndResume(f);
  assert.equal(f.state().manager_user_id, 5);
  assert.equal(f.state().operational_epoch, 2);
  for (const method of ['DELETE', 'PUT']) {
    const request = new Request('https://local.invalid/api/admin/users/5/organizations/1', {
      method, headers: { ...f.headers(), 'Content-Type': 'application/json' },
      body: method === 'PUT' ? JSON.stringify({ accessLevel: 'viewer' }) : undefined,
    });
    const response = await membership({ env: f.env, request, params: { id: '5', organizationId: '1' } });
    assert.equal(response.status, 200, await response.text());
  }
  assert.equal(f.state().manager_user_id, null);
  assert.deepEqual(f.events().slice(0, 1), initial);
  assert.deepEqual(f.events().map(event => event.action), ['appoint', 'pause', 'resume', 'invalidate']);
  f.env.ROADMAP_GOVERNANCE_V1 = 'true';
  const after = await ok(f.call(path));
  assert.equal(after.governance.manager, null);
  assert.equal(after.history.length, 4);
});

for (const phase of ['before 0046', '0046 during drain', 'after G1 rollback']) {
  test(`Scheduled deletion completes once with G1 off: ${phase}`, async t => {
    // Only provider HTTP is simulated. Enrollment, lease, authorization and D1 finalization use the product code.
    let exists = true;
    const folder = { '.tag': 'folder', id: 'id:qa-offline-a', path_lower: '/projects/offline-a' };
    const f = beforeRollout(t, { beforeProvider({ op, args }) {
      if (op === 'get_metadata') return exists && !args.path.startsWith('/organizations/')
        ? Response.json(folder) : Response.json({ error_summary: 'path/not_found/...' }, { status: 409 });
      if (op === 'list_folder') return Response.json({ entries: [], has_more: false });
      assert.equal(op, 'delete_v2');
      assert.equal(args.path, folder.id);
      exists = false;
      return Response.json({ metadata: folder });
    } });
    f.env.ORGANIZATION_DELETE_AUTOMATIC_ENABLED = 'true';
    f.db.exec("UPDATE organizations SET active=0, storage_status='DISABLED', updated_at='2020-01-01 00:00:00' WHERE id=1");
    if (phase === 'after G1 rollback') {
      f.db.exec(migration);
      f.env.ROADMAP_GOVERNANCE_V1 = 'true';
      await ok(f.nominate());
      f.env.ROADMAP_GOVERNANCE_V1 = 'false';
    }
    const preview = await ok(f.call('/organizations/1/deletion-preview'));
    assert.equal(preview.eligible, true, JSON.stringify(preview.blockers));
    const { deletion } = await ok(f.call('/organizations/1/permanent-delete', {
      version: preview.version, confirmation: 'EXCLUIR PERMANENTEMENTE',
    }, { 'Idempotency-Key': crypto.randomUUID() }));
    assert.equal(deletion.automatic, true);
    if (phase === '0046 during drain') {
      f.db.exec(migration);
      assert.equal(f.state(), undefined, '0046 must not seed a claimed organization');
    }
    const journal = phase === 'before 0046' ? null : f.events();
    if (phase === 'after G1 rollback') assert.deepEqual(journal.map(event => event.action), ['appoint']);
    assert.equal((await runScheduledOrganizationDeletion(f.env)).checked, 0, 'respect the initial drain');
    assert.equal(f.calls.length, 0);
    f.db.prepare("UPDATE organization_deletions SET not_before='2020-01-01T00:00:00Z' WHERE id=?").run(deletion.id);
    const run = await runScheduledOrganizationDeletion(f.env);
    assert.deepEqual(run.results, [{ id: deletion.id, state: 'completed', errorCode: null }]);
    assert.equal((await runScheduledOrganizationDeletion(f.env)).checked, 0);
    assert.equal(f.calls.filter(call => call.op === 'delete_v2').length, 1);
    if (journal) {
      assert.equal(f.state(), undefined);
      assert.deepEqual(f.events(), journal);
      assert.equal(f.state(2).organization_id, 2);
    }
    assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(f.db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
  });
}
