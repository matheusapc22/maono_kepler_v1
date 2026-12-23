// Synthetic post-0044 compatibility only. The candidates are never part of the historical prestate.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { historicalExecutionSchema, requireEpochSingletons } from './helpers/deletion-historical-execution.mjs';
import { persistenceFixture } from './helpers/project-persistence-fixture.mjs';
import { DELETION_CONFIRMATION, deletionPreview, startDeletion, stepDeletion } from '../functions/_lib/organization-permanent-deletion.js';
import { mutateRoadmapGovernance } from '../functions/_lib/roadmap-governance.js';
import { writeCentralNoticePreference } from '../functions/_lib/central-notice-recipient-preferences.js';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const historical = historicalExecutionSchema();
const schemas = [
  { name: '0044 without 0045/0046', sql: historical },
  { name: '0044 + 0046 without 0045', sql: historical + '\n' + read('migrations/0046_roadmap_governance.sql'), appointment: true },
  { name: 'bootstrap', sql: read('schema.sql'), bootstrap: true }
];
const candidates = ['central_n1_organization_preparation', 'central_n2_notification_epoch', 'central_n2_recipient_preferences']
  .map(name => read('scripts/migrations/candidates/' + name + '.sql'));
const actor = { id: 1, role: 'super_admin' };
const absent = async () => { throw Object.assign(new Error('Offline fixture'), { code: 'DROPBOX_PATH_NOT_FOUND' }); };
const deletionStorage = { metadata: absent, metadataLegacy: absent, metadataId: absent };
const preferences = db => db.prepare('SELECT * FROM central_notice_recipient_preferences ORDER BY membership_id').all();
const epochs = db => [
  db.prepare('SELECT version FROM project_save_authorization_generation').get().version,
  db.prepare('SELECT version FROM ticket_export_generation').get().version,
  db.prepare('SELECT authorization_revision FROM central_notice_settings').get().authorization_revision
];

function fixture(t, schema, enabled) {
  const { db, env: { DB }, calls } = persistenceFixture(t, { schemaSql: schema.sql });
  const env = { DB, ORGANIZATION_PERMANENT_DELETE_V1: 'true' };
  db.exec('PRAGMA foreign_keys=ON');
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  requireEpochSingletons(db);
  const table = name => !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
  assert.equal(table('audit_operation_frames'), Boolean(schema.bootstrap));
  assert.equal(table('roadmap_governance'), Boolean(schema.bootstrap || schema.appointment));
  const guards = () => db.prepare("SELECT name,sql FROM sqlite_schema WHERE type='trigger' AND name GLOB 'org_delete_*' ORDER BY name").all();
  const previous = guards();
  for (const sql of candidates) db.exec(sql);
  assert.deepEqual(guards(), previous);
  assert.equal(db.prepare('SELECT enabled FROM central_notice_settings').get().enabled, 0);
  db.exec(`UPDATE users SET role='super_admin' WHERE id=1;
    INSERT INTO organizations(id,name,slug,dropbox_root_path,active,storage_status,updated_at) VALUES
      (42,'Empty','empty','/projects/empty',0,'DISABLED','2020-01-01 00:00:00'),
      (43,'Linked','linked','/projects/linked',0,'DISABLED','2020-01-01 00:00:00');
    UPDATE organizations SET central_prepared_at='2018-01-01',central_notice_cutoff_at='2018-02-01' WHERE id=42;
    INSERT INTO organization_users(id,organization_id,user_id,access_level) VALUES (31,42,1,'owner');
    INSERT INTO organization_tickets(id,organization_id,subject,description,created_by) VALUES (1,43,'Test','Test',1);
    INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES (1,42,'test');
    INSERT INTO user_permissions(user_id,permission,organization_id) VALUES (1,'target',42),(1,'other',1);
    INSERT INTO central_notice_recipient_preferences(membership_id,enabled) VALUES (31,1),(1,0);`);
  if (enabled) db.exec('UPDATE central_notice_settings SET enabled=1');
  const claim = (id, version) => startDeletion(env, actor, id, crypto.randomUUID(), { version, confirmation: DELETION_CONFIRMATION });
  const finish = async id => {
    db.prepare("UPDATE organization_deletions SET not_before='2020-01-01T00:00:00Z' WHERE id=?").run(id);
    return (await stepDeletion(env, actor, id, { deletionStorage })).deletion.state;
  };
  return { db, env, calls, claim, finish };
}

for (const schema of schemas) for (const enabled of [false, true]) {
  test(`Central candidates preserve deletion veto and bounded cleanup on ${schema.name}, notices ${enabled ? 'on' : 'off'}`, async t => {
    const { db, env, calls, claim, finish } = fixture(t, schema, enabled);
    const journal = () => db.prepare('SELECT * FROM roadmap_governance_events WHERE organization_id=42 ORDER BY id').all();
    let events;
    if (schema.appointment) {
      db.exec("UPDATE users SET role='admin' WHERE id=2; INSERT INTO organization_users(organization_id,user_id) VALUES(42,2)");
      await mutateRoadmapGovernance({ ...env, ROADMAP_GOVERNANCE_V1: 'true' }, 42, actor, crypto.randomUUID(),
        { action: 'appoint', userId: 2, version: 0, reason: 'Synthetic G1 appointment' });
      events = journal();
      assert.equal(events.length, 1);
    }

    const linked = await deletionPreview(env, 43, actor);
    assert.ok(linked.blockers.some(b => b.code === 'LINKED_DATA'));
    await assert.rejects(claim(43, linked.version), { code: 'ORGANIZATION_DELETE_BLOCKED' });
    const before = epochs(db);
    const [other, target] = preferences(db);
    assert.equal(other.membership_id, 1);
    assert.equal(target.membership_id, 31);
    const { deletion } = await claim(42, (await deletionPreview(env, 42, actor)).version);
    assert.throws(() => db.exec('UPDATE organizations SET central_prepared_at=CURRENT_TIMESTAMP WHERE id=42'), /ORGANIZATION_DELETION_LOCKED/);
    // The preference belongs to a membership. Only the service enforces the pause on this indirect child.
    assert.equal(await writeCentralNoticePreference(env, 42, 1, false), null);
    assert.deepEqual(preferences(db), [other, target]);
    assert.equal(await finish(deletion.id), 'completed');
    assert.equal(calls.length, 0);
    assert.deepEqual(preferences(db), [other]);
    assert.equal(db.prepare('SELECT id FROM organizations WHERE id=42').get(), undefined);
    assert.ok(db.prepare('SELECT id FROM organization_tickets WHERE organization_id=43').get());
    assert.equal(db.prepare('SELECT COUNT(*) n FROM organization_deleted_management_events WHERE organization_id=42').get().n, 1);
    assert.deepEqual(db.prepare('SELECT permission FROM user_permissions').all().map(row => row.permission), ['other']);
    if (schema.appointment) {
      assert.equal(db.prepare('SELECT * FROM roadmap_governance WHERE organization_id=42').get(), undefined);
      assert.deepEqual(journal(), events);
    }
    // Claim + org deletion + memberships + denial + grant. Exports skip grants.
    // Only deleted memberships, denials and grants increment the Central revision when enabled.
    const members = schema.appointment ? 2 : 1;
    assert.deepEqual(epochs(db).map((v, i) => v - before[i]), [4 + members, 3 + members, enabled ? 2 + members : 0]);
    assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  });
}

test('a failed final deletion rolls back the preference cascade, archive and all three epoch changes', async t => {
  const { db, env, claim, finish } = fixture(t, schemas[0], true);
  const { deletion } = await claim(42, (await deletionPreview(env, 42, actor)).version);
  const before = epochs(db), original = preferences(db);
  db.exec(`CREATE TRIGGER fail_final_delete BEFORE DELETE ON organizations WHEN OLD.id=42
    AND NOT EXISTS(SELECT 1 FROM central_notice_recipient_preferences WHERE membership_id=31)
    AND EXISTS(SELECT 1 FROM organization_deleted_management_events WHERE organization_id=42)
    BEGIN SELECT RAISE(ABORT,'SYNTHETIC_FAILURE'); END;`);
  assert.equal(await finish(deletion.id), 'storage_deleted');
  assert.deepEqual(preferences(db), original);
  assert.deepEqual(epochs(db), before);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM organization_deleted_management_events WHERE organization_id=42').get().n, 0);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});
