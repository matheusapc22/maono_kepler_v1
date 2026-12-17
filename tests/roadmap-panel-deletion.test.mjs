import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { roadmapGovernanceFixture } from './helpers/roadmap-governance-fixture.mjs';
import { runScheduledOrganizationDeletion } from '../workers/organization-deletion.js';
import { handlers } from './helpers/roadmap-panel-fixture.mjs';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const schemaSql = [
  'tests/fixtures/deletion-historical-safety/schema.sql',
  'scripts/migrations/candidates/0044_organization_permanent_deletion_historical.sql',
  'migrations/0045_operation_audit_frames.sql',
  'migrations/0046_roadmap_governance.sql',
  'migrations/0047_roadmap_strategy.sql',
]
  .map(read)
  .join('\n');
const panel = read('migrations/0048_roadmap_panel.sql');
async function scenario(t, worker, phase, enabled) {
  let exists = true;
  const folder = { '.tag': 'folder', id: 'id:qa-offline-a', path_lower: '/projects/offline-a' };
  const f = roadmapGovernanceFixture(t, {
    schemaSql,
    beforeProvider({ op, args }) {
      if (op === 'get_metadata')
        return exists && !args.path.startsWith('/organizations/')
          ? Response.json(folder)
          : Response.json({ error_summary: 'path/not_found/...' }, { status: 409 });
      if (op === 'list_folder') return Response.json({ entries: [], has_more: false });
      assert.equal(op, 'delete_v2');
      assert.equal(args.path, folder.id);
      exists = false;
      return Response.json({ metadata: folder });
    },
  });
  const { env, db } = f;
  env.ORGANIZATION_DELETE_AUTOMATIC_ENABLED = String(worker);
  env.ROADMAP_STRATEGY_V1 = 'true';
  db.exec(
    "UPDATE organizations SET dropbox_root_path='/projects/offline-a',active=0,storage_status='DISABLED',updated_at='2020-01-01 00:00:00' WHERE id=1",
  );
  const get = (sql) => db.prepare(sql).get();
  async function call(user, body) {
    const route = body ? '/api/admin/roadmap-panel-access' : '/api/roadmap-panel';
    const request = new Request('https://local.invalid' + route, {
      method: body ? 'POST' : 'GET',
      headers: {
        ...f.headers(user),
        Origin: 'https://local.invalid',
        'Content-Type': 'application/json',
        'X-Maono-Strategy': '1',
      },
      body: JSON.stringify(body),
    });
    return handlers[route]({ request, env });
  }
  const grant = async (org, userId) => {
    const { membership } = get(
      'SELECT id AS membership FROM organization_users WHERE organization_id=' +
        org +
        ' AND user_id=' +
        userId,
    );
    const res = await call(1, { org, userId, membership, version: 0, action: 'grant' });
    assert.equal(res.status, 200, await res.text());
  };
  const hasPanel = !['before', 'drain'].includes(phase);
  const granted = ['grant', 'rollback', 'drift'].includes(phase);
  if (hasPanel) {
    db.exec(panel);
    if (granted) {
      await grant(2, 7);
      await grant(1, 6);
      assert.equal((await call(6)).status, 200);
    }
  }
  if (!enabled) {
    delete env.ROADMAP_STRATEGY_V1;
    delete env.ROADMAP_GOVERNANCE_V1;
  }
  if (hasPanel && !enabled) assert.equal((await call(6)).status, 503);
  const events = () => db.prepare('SELECT * FROM roadmap_panel_events ORDER BY id').all();
  const original = hasPanel ? events() : [];
  if (phase === 'unknown') db.exec('CREATE TABLE unknown_dependency(organization_id INTEGER)');
  const preview = await f.call('/organizations/1/deletion-preview');
  assert.equal(preview.status, 200, JSON.stringify(preview.data));
  const claim = () =>
    f.call(
      '/organizations/1/permanent-delete',
      { version: preview.data.version, confirmation: 'EXCLUIR PERMANENTEMENTE' },
      { 'Idempotency-Key': crypto.randomUUID() },
    );
  if (phase === 'unknown') {
    assert.deepEqual(
      preview.data.blockers.map((b) => b.code),
      ['UNGUARDED_DEPENDENCY'],
    );
    assert.equal((await claim()).status, 409);
    assert.equal(f.calls.length, 0);
    return;
  }
  assert.equal(preview.data.eligible, true, JSON.stringify(preview.data.blockers));
  if (phase === 'drift') {
    db.exec('DROP TRIGGER roadmap_panel_deletion_claim');
    assert.equal((await call(6)).status, 503);
    return;
  }
  if (phase === 'rollback') {
    db.exec(
      "CREATE TRIGGER synthetic_failure BEFORE INSERT ON organization_deletion_audit BEGIN SELECT RAISE(ABORT,'synthetic'); END",
    );
    const failed = await claim();
    assert.ok(failed.status >= 400);
    assert.equal(get('SELECT id FROM organization_deletions'), undefined);
    assert.deepEqual(events(), original);
    assert.equal((await call(6)).status, 200);
    db.exec('DROP TRIGGER synthetic_failure');
  }
  const result = await claim();
  assert.equal(result.status, 200, JSON.stringify(result.data));
  const { deletion } = result.data;
  assert.equal(deletion.automatic, worker);
  if (phase === 'drain') db.exec(panel);
  if (phase === 'lateUnknown') db.exec('CREATE TABLE unknown_dependency(organization_id INTEGER)');
  if (granted) {
    const last = events().at(-1);
    assert.equal(last.action, 'invalidate');
    assert.equal(last.organization_id_snapshot, 1);
    assert.equal(last.membership_id, original[1].membership_id);
    assert.equal(last.actor_id, null);
    assert.equal(
      get('SELECT granted FROM roadmap_panel_members WHERE organization_id=1 AND user_id=6').granted,
      0,
    );
    assert.throws(
      () =>
        db.exec('INSERT OR REPLACE INTO roadmap_panel_events SELECT * FROM roadmap_panel_events WHERE id=1'),
      /IMMUTABLE/,
    );
    assert.throws(
      () =>
        db.exec(
          "INSERT INTO roadmap_panel_events(organization_id_snapshot,user_id,membership_id,action,actor_id) SELECT 1,6,id,'grant',1 FROM organization_users WHERE organization_id=1 AND user_id=6",
        ),
      /IMMUTABLE/,
    );
  }
  if (granted && enabled) assert.equal((await call(6)).status, 403);
  db.prepare("UPDATE organization_deletions SET not_before='2020-01-01T00:00:00Z' WHERE id=?").run(
    deletion.id,
  );
  const end = worker
    ? (await runScheduledOrganizationDeletion(env)).results[0]
    : (await f.call('/deletions/' + deletion.id + '/step', {})).data.deletion;
  if (phase === 'lateUnknown') {
    assert.equal(end.errorCode, 'ORGANIZATION_DELETE_BLOCKED');
    assert.equal(f.calls.length, 0);
    assert.ok(get('SELECT id FROM organizations WHERE id=1'));
    return;
  }
  assert.equal(end.state, 'completed', JSON.stringify(end));
  if (worker) assert.equal((await runScheduledOrganizationDeletion(env)).checked, 0);
  assert.equal(f.calls.filter((c) => c.op === 'delete_v2').length, 1);
  assert.equal(get('SELECT id FROM organizations WHERE id=1'), undefined);
  assert.ok(get('SELECT id FROM organizations WHERE id=2'));
  if (phase !== 'before') {
    assert.equal(get('SELECT * FROM roadmap_panel_members WHERE organization_id=1'), undefined);
    assert.deepEqual(events().slice(0, original.length), original);
    assert.deepEqual(
      events().map((e) => e.action),
      granted ? ['grant', 'grant', 'invalidate'] : [],
    );
    if (granted) {
      assert.equal(
        get('SELECT granted FROM roadmap_panel_members WHERE organization_id=2 AND user_id=7').granted,
        1,
      );
      assert.throws(() => db.exec('DELETE FROM roadmap_panel_events'), /IMMUTABLE/);
      assert.throws(() => db.exec('UPDATE roadmap_panel_events SET user_id=1'), /IMMUTABLE/);
    }
  }
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(get('PRAGMA quick_check').quick_check, 'ok');
}
for (const worker of [false, true])
  for (const phase of ['before', 'drain', 'empty', 'grant', 'unknown', 'lateUnknown'])
    for (const enabled of ['empty', 'grant'].includes(phase) ? [false, true] : [false])
      test([worker ? 'Worker' : 'manual', phase, enabled ? 'on' : 'off'].join(' '), (t) =>
        scenario(t, worker, phase, enabled),
      );

test('Failed claim restores the grant and journal before a successful retry', (t) =>
  scenario(t, false, 'rollback', true));
test('Missing journal claim trigger closes P1', (t) => scenario(t, false, 'drift', true));
