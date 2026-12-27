import test from 'node:test';
import { persistenceFixture } from './helpers/project-persistence-fixture.mjs';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schemaMigration } from './helpers/schema-migration.mjs';
import {
  seedProjects,
  runTrashContract,
  insertEvent,
  values,
  measureTrashQueries,
} from './helpers/project-trash-contract.mjs';
import { deletionPreview } from '../functions/_lib/organization-permanent-deletion.js';

test('RF-02 SQLite • transition contract', async (t) => {
  const { db, env } = persistenceFixture(t);
  db.exec(seedProjects);
  await runTrashContract(t, env.DB);
});

const { before: schema } = schemaMigration('0053_project_permanent_deletion.sql');
const { before, migration } = schemaMigration('0049_project_trash.sql');
const catalog = (db) =>
  db
    .prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type,name")
    .all();
const canonical = (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(schema);
  return db;
};
test('LT-01 • upgrade matches bootstrap; no backfill, implicit changes or second installation', (t) => {
  const { db } = persistenceFixture(t, { schemaSql: before });
  db.exec(seedProjects);
  const state = () =>
    [
      'projects',
      'user_projects',
      'user_permissions',
      'project_config_revisions',
      'organization_files',
      'project_change_requests',
    ].map((table) => db.prepare('SELECT * FROM ' + table + ' ORDER BY 1').all());
  const prior = state(),
    changes = db.prepare('SELECT total_changes() AS n').get().n;
  db.exec(migration);
  assert.equal(db.prepare('SELECT total_changes() AS n').get().n, changes);
  assert.deepEqual(state(), prior);
  const getNew = (d) => catalog(d).filter((r) => r.name.includes('project_trash'));
  assert.deepEqual(getNew(db), getNew(canonical(t)));
  assert.equal(db.prepare('SELECT count(*) AS n FROM project_trash_events').get().n, 0);
  assert.throws(() => db.exec(migration), /already exists/);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});
for (const mode of ['ON', 'OFF'])
  test('LT-08 • REPLACE cannot overwrite a receipt or project with recursive triggers ' + mode, (t) => {
    const { db } = persistenceFixture(t);
    db.exec(seedProjects + 'PRAGMA recursive_triggers=' + mode);
    const original = values(1),
      other = values(2, { key: original[6] });
    db.prepare(insertEvent).run(...original);
    const replace = db.prepare(insertEvent.replace('INSERT', 'INSERT OR REPLACE'));
    assert.throws(() => replace.run(...values(1)), /VERSION_CONFLICT/);
    assert.throws(() => replace.run(...other), /COMMAND_REUSED/);
    assert.throws(
      () =>
        db.exec("INSERT OR REPLACE INTO projects(id,name,slug,dropbox_root_path) VALUES (101,'X','z','/other')"),
      /IDENTITY_LOCKED/,
    );
    assert.equal(db.prepare('SELECT command_key FROM project_trash_events').get().command_key, original[6]);
    assert.equal(db.prepare('SELECT count(*) AS n FROM project_trash').get().n, 1);
  });
test('LT-14 • indexed project reads and stable tenant pagination', async (t) => {
  const { db, env } = persistenceFixture(t);
  db.exec("UPDATE users SET role='super_admin' WHERE id=1");
  await measureTrashQueries(t, env.DB);
});
test('LT-15 • reject partial or divergent schemas and unguarded live dependencies', async (t) => {
  const reference = catalog(canonical(t));
  const { db, env } = persistenceFixture(t, { schemaSql: before });
  env.ORGANIZATION_PERMANENT_DELETE_V1 = 'true';
  const check = () =>
    assert.deepEqual(
      catalog(db).filter((r) => r.name.includes('project_trash')),
      reference.filter((r) => r.name.includes('project_trash')),
    );
  assert.throws(check, assert.AssertionError);
  db.exec(migration);
  check();
  db.exec('DROP TRIGGER project_trash_events_no_delete');
  assert.throws(check, assert.AssertionError);
  db.exec(
    'CREATE TRIGGER project_trash_events_no_delete BEFORE DELETE ON project_trash_events BEGIN SELECT 1; END;',
  );
  assert.throws(check, assert.AssertionError);
  db.exec('CREATE TABLE unknown_rf02(organization_id INTEGER)');
  const preview = await deletionPreview(env, 1, { id: 1 });
  assert.equal(preview.eligible, false);
  assert.ok(preview.blockers.some((b) => b.code === 'UNGUARDED_DEPENDENCY'));
});
