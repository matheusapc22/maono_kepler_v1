// Install: npm install --prefix .tmp/rf02-d1 --no-audit --no-fund --package-lock=false --save-exact wrangler@4.140.0
// Run: node --test tests/project-trash-workerd.contract.mjs
import { seedProjects, runTrashContract, measureTrashQueries } from './helpers/project-trash-contract.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { localTrashD1 } from './helpers/project-trash-d1.mjs';
import { schemaMigration } from './helpers/schema-migration.mjs';

test('RF-02 local D1 • M-01 upgrade and guarded journal', { timeout: 120000 }, async (t) => {
  const { db, setup } = await localTrashD1(t);
  const { before, migration } = schemaMigration('0049_project_trash.sql');
  await setup(before);
  await setup(`INSERT INTO users(id,email,name,role,password_hash) VALUES
    (1,'owner@offline.invalid','Owner','client','unused'),(2,'other@offline.invalid','Other','client','unused');
    INSERT INTO organizations(id,name,slug,dropbox_root_path,storage_status) VALUES
    (1,'Alfa','rf-a','/projects/rf-a','READY'),(2,'Beta','rf-b','/projects/rf-b','READY');`);
  await setup(seedProjects);
  const snapshot = async (db) =>
    (
      await db
        .prepare(
          `SELECT type,name,sql FROM sqlite_schema
    WHERE name LIKE '%project_trash%' ORDER BY type,name`,
        )
        .all()
    ).results;
  const projects = async () => (await db.prepare('SELECT * FROM projects ORDER BY id').all()).results;
  const beforeRows = await projects();
  await setup(migration);
  await t.test('LT-01 / LT-15 • clean bootstrap equals upgrade, partial catalog detected', async (sub) => {
    const clean = await localTrashD1(sub);
    await clean.setup(schemaMigration('0053_project_permanent_deletion.sql').before);
    const upgraded = await snapshot(db);
    assert.ok(upgraded.some((row) => row.type === 'view' && row.name === 'project_trash'));
    assert.deepEqual(await snapshot(clean.db), upgraded);
    assert.deepEqual(await projects(), beforeRows);
    assert.equal(await db.prepare('SELECT count(*) AS n FROM project_trash_events').first('n'), 0);
    await clean.db.prepare('DROP VIEW project_trash').run();
    assert.notDeepEqual(await snapshot(clean.db), upgraded);
    await assert.rejects(clean.db.prepare('SELECT * FROM project_trash').all(), /no such table/);
  });
  assert.equal(await db.prepare('SELECT count(*) AS n FROM project_trash').first('n'), 0);
  await runTrashContract(t, db);
  await t.test('LT-14 • indexed lookup and stable tenant pagination', (sub) => measureTrashQueries(sub, db));
});
