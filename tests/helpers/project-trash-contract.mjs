import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { deletionPreview } from '../../functions/_lib/organization-permanent-deletion.js';
import { PROJECT_PUBLICATION_SQL } from '../../functions/_lib/projects.js';

export const seedProjects = `
  UPDATE users SET role='super_admin' WHERE id=1;
  INSERT INTO organization_files(id,organization_id,name,file_name,dropbox_path)
    VALUES(11,1,'Atlas','one.json','/projects/rf-a/one.json');
  INSERT INTO projects(id,organization_id,name,slug,dropbox_root_path,lifecycle_state,active,organization_file_id)
    VALUES(101,1,'Atlas','atlas-a','/projects/rf-a/101',NULL,1,11),
          (202,2,'Atlas','atlas-b','/projects/rf-b/202','ACTIVE',1,NULL),
          (103,1,'Inactive','inactive','/projects/rf-a/103',NULL,0,NULL),
          (104,1,'Preparing','preparing','/projects/rf-a/104','PREPARING_STORAGE',1,NULL),
          (105,NULL,'Orphan','orphan','/projects/rf-a/105',NULL,1,NULL);
  INSERT INTO user_projects(user_id,project_id,access_level) VALUES(1,101,'owner'),(2,202,'owner');
  INSERT INTO user_permissions(user_id,project_id,permission) VALUES(2,101,'projects.edit');
  INSERT INTO project_config_revisions(project_id,revision,status,checksum_algorithm,checksum,storage_provider,
    storage_ref,schema_name,schema_version,size_bytes,content_type)
    VALUES(101,1,'READY','sha256','synthetic','dropbox','synthetic-only','map',1,128,'application/json');
  INSERT INTO project_change_requests(id,organization_id,project_id,requested_by_user_id,base_revision,reason,idempotency_key,submission_hash)
    VALUES('rf02-example',1,101,1,1,'synthetic only','rf02-example-001','example');
  -- Historical optional dependency, absent from the canonical bootstrap.
  CREATE TABLE favorite_projects(user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY(user_id,project_id));
  INSERT INTO favorite_projects(user_id,project_id) VALUES(1,101);
`;

export const eventColumns =
  '(project_id,organization_id_snapshot,version,event_type,actor_id,reason_code,command_key,payload_hash)';
export const insertEvent = 'INSERT INTO project_trash_events ' + eventColumns + ' VALUES(?,?,?,?,?,?,?,?)';
export function values(version, options = {}) {
  const { project = 101, org = 1, actor = 1, key = crypto.randomUUID(), trash = version % 2 === 1 } = options;
  const action = trash ? 'TRASHED' : 'RESTORED',
    reason = trash ? 'USER_REQUEST' : 'USER_RECOVERY';
  const hash = createHash('sha256')
    .update(JSON.stringify([actor, project, org, action, reason, version - 1]))
    .digest('hex');
  return [project, org, version, action, actor, reason, key, hash];
}

export async function runTrashContract(t, db) {
  const sql = (text, ...args) => db.prepare(text).bind(...args);
  const run = (text, ...args) => sql(text, ...args).run();
  const rows = async (text, ...args) => (await sql(text, ...args).all()).results.map((row) => ({ ...row }));
  const add = (version, options) => run(insertEvent, ...values(version, options));
  const journal = 'SELECT * FROM project_trash_events WHERE project_id=101 ORDER BY version';
  const current = () => rows('SELECT project_id,version FROM project_trash WHERE organization_id=1');
  const owner = await rows('SELECT * FROM projects ORDER BY id');
  const accepted = values(1);

  await t.test('LT-02 • legacy, managed, inactive and incomplete projects', async () => {
    assert.deepEqual(await current(), []);
    for (const project of [103, 104]) await assert.rejects(add(1, { project }), /TARGET_INELIGIBLE/);
    await add(1, { org: 2, project: 202 });
    assert.deepEqual(await rows('SELECT project_id FROM project_trash WHERE organization_id=2'), [
      { project_id: 202 },
    ]);
  });
  await t.test('LT-03 • no cross-tenant, missing or null targets', async () => {
    for (const options of [{ org: 2 }, { project: 202 }, { project: 105 }, { project: 999 }, { org: null }])
      await assert.rejects(add(1, options), /TARGET_INELIGIBLE|NOT NULL/);
    assert.deepEqual(await current(), []);
  });
  await t.test('LT-04 • archive, restore, archive, stale version', async () => {
    await run(insertEvent, ...accepted);
    assert.deepEqual(await current(), [{ project_id: 101, version: 1 }]);
    await add(2);
    assert.deepEqual(await current(), []);
    await add(3);
    await assert.rejects(add(1), /VERSION_CONFLICT/);
    assert.deepEqual(await current(), [{ project_id: 101, version: 3 }]);
    assert.deepEqual(
      (await rows(journal)).map((e) => e.version),
      [1, 2, 3],
    );
  });
  await t.test('LT-05 • same expected version, only one winner', async () => {
    await assert.rejects(add(4, { trash: true }), /CHECK/);
    await assert.rejects(add(6), /VERSION_CONFLICT/);
    const writes = await Promise.allSettled([add(4), add(4)]);
    assert.equal(writes.filter((r) => r.status === 'fulfilled').length, 1);
    assert.match(String(writes.find((r) => r.status === 'rejected').reason), /VERSION_CONFLICT/);
    assert.equal((await rows(journal)).length, 4);
  });
  await t.test('LT-06 • retained receipt after restore and conflicting reuse', async () => {
    await assert.rejects(run(insertEvent, ...accepted), /COMMAND_REUSED/);
    await assert.rejects(add(5, { key: accepted[6] }), /COMMAND_REUSED/);
    const receipts = await rows(
      'SELECT version,payload_hash FROM project_trash_events WHERE actor_id=? AND command_key=?',
      1,
      accepted[6],
    );
    assert.deepEqual(receipts, [{ version: 1, payload_hash: accepted[7] }]);
    assert.deepEqual(await current(), []);
  });
  await t.test('LT-07 • failed batch rolls back earlier event, zero rows do not change state', async () => {
    await assert.rejects(
      db.batch([sql(insertEvent, ...values(5)), sql(insertEvent, ...values(5))]),
      /VERSION_CONFLICT/,
    );
    const result = await run('INSERT INTO project_trash_events SELECT * FROM project_trash_events WHERE 0');
    assert.equal(result.meta.changes, 0);
    assert.deepEqual(await current(), []);
    assert.equal((await rows(journal)).length, 4);
  });
  await t.test('LT-08 • immutable events, both unique constraints and conflicting writes', async () => {
    const before = await rows(journal);
    await assert.rejects(run('UPDATE project_trash_events SET version=99 WHERE project_id=101'), /IMMUTABLE/);
    await assert.rejects(run('DELETE FROM project_trash_events WHERE project_id=101'), /IMMUTABLE/);
    await assert.rejects(
      run(insertEvent + ' ON CONFLICT DO UPDATE SET version=7', ...values(1)),
      /VERSION_CONFLICT/,
    );
    const replace = insertEvent.replace('INSERT', 'INSERT OR REPLACE');
    await assert.rejects(run(replace, ...values(1)), /VERSION_CONFLICT/);
    await assert.rejects(run(replace, ...values(5, { key: accepted[6] })), /COMMAND_REUSED/);
    for (const ix of [3, 5, 6, 7]) {
      const invalid = values(5);
      invalid[ix] = '?';
      await assert.rejects(run(insertEvent, ...invalid), /CHECK/);
    }
    assert.deepEqual(await rows(journal), before);
  });
  await t.test('LT-09 • recheck role, active user, paused and reserved organization', async () => {
    await assert.rejects(add(5, { actor: 2 }), /ACTOR_INELIGIBLE/);
    const delayed = sql(insertEvent, ...values(5));
    await run("UPDATE users SET role='admin' WHERE id=1");
    await assert.rejects(delayed.run(), /ACTOR_INELIGIBLE/);
    await run("UPDATE users SET role='super_admin',active=0 WHERE id=1");
    await assert.rejects(add(5), /ACTOR_INELIGIBLE/);
    await run('UPDATE users SET active=1 WHERE id=1');
    await run('UPDATE organizations SET active=0 WHERE id=2');
    await assert.rejects(add(2, { project: 202, org: 2 }), /TARGET_INELIGIBLE/);
    await run('UPDATE organizations SET active=1 WHERE id=2');
    // Synthetic reservation: authority must fail even if active is still 1.
    await run(`INSERT INTO organization_deletions(id,organization_id,actor_id,idempotency_key,requested_version,name,slug,path)
      VALUES('rf-lock',2,1,'rf-02-synthetic-lock',1,'Beta','rf-b','/projects/rf-b')`);
    await assert.rejects(add(2, { project: 202, org: 2 }), /ORGANIZATION_DELETION_LOCKED/);
  });
  await t.test('LT-10 • preserve project state, revisions, relationships, quota and revoked access', async () => {
    const snapshot = () =>
      Promise.all(
        [
          'user_projects',
          'organization_files',
          'project_config_revisions',
          'favorite_projects',
          'project_change_requests',
          'organization_resource_reservations',
        ].map((table) => rows('SELECT * FROM ' + table + ' ORDER BY 1')),
      );
    const before = await snapshot();
    const grant = 'SELECT permission FROM user_permissions WHERE project_id=101 AND user_id=2';
    assert.deepEqual(await rows(grant), [{ permission: 'projects.edit' }]);
    await add(5);
    assert.deepEqual(await rows(grant), [{ permission: 'projects.edit' }]);
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(await rows('SELECT * FROM projects ORDER BY id'), owner);
    await run('DELETE FROM user_permissions WHERE project_id=101 AND user_id=2');
    await add(6);
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(await rows('SELECT * FROM projects ORDER BY id'), owner);
    assert.deepEqual(await rows('SELECT * FROM user_permissions WHERE project_id=101'), []);
  });
  await t.test('LT-11 • project identity, removal and slug replacement blocked', async () => {
    for (const statement of [
      'DELETE FROM projects WHERE id=101',
      'UPDATE projects SET organization_id=2 WHERE id=101',
      'UPDATE projects SET id=301 WHERE id=101',
      "UPDATE OR REPLACE projects SET slug='atlas-a' WHERE id=103",
      "INSERT OR REPLACE INTO projects(id,name,slug,dropbox_root_path) VALUES(101,'different','other','/other')",
      "INSERT OR REPLACE INTO projects(name,slug,dropbox_root_path) VALUES('different','atlas-a','/other')",
    ])
      await assert.rejects(run(statement), /PROJECT_TRASH/);
    assert.deepEqual(await rows('SELECT * FROM projects ORDER BY id'), owner);
    assert.equal((await rows(journal)).length, 6);
  });
  await t.test('LT-12 • live archived project still blocks organization deletion', async () => {
    await add(7);
    await run("UPDATE organizations SET active=0,updated_at='2020-01-01 00:00:00' WHERE id=1");
    const preview = await deletionPreview({ DB: db, ORGANIZATION_PERMANENT_DELETE_V1: 'true' }, 1, { id: 1 });
    assert.equal(preview.eligible, false);
    assert.ok(preview.blockers.some((b) => b.code === 'LINKED_DATA'));
  });
  await t.test('LT-13 • demonstrate old reader risk and prove filtered query on synthetic data', async () => {
    await run('UPDATE organizations SET active=1 WHERE id=1');
    // Once any receipt exists, an old binary cannot be considered safe.
    const canRollBack = async () => !(await rows('SELECT 1 FROM project_trash_events LIMIT 1')).length;
    assert.equal(await canRollBack(), false);
    const old = 'SELECT id FROM projects WHERE id=101 AND ' + PROJECT_PUBLICATION_SQL;
    assert.deepEqual(await rows(old), [{ id: 101 }]);
    const protectedRead = old + ' AND NOT EXISTS (SELECT 1 FROM project_trash t WHERE t.project_id=projects.id)';
    assert.deepEqual(await rows(protectedRead), []);
    await add(8);
    assert.deepEqual(await rows(protectedRead), [{ id: 101 }]);
  });
  await t.test('LT-16 • UTC, UTC override denial and integrity', async () => {
    for (const event of await rows(journal))
      assert.equal(new Date(event.created_at).toISOString(), event.created_at);
    const override = insertEvent.replace('payload_hash)', 'payload_hash,created_at)').replace('?,?)', '?,?,?)');
    await assert.rejects(run(override, ...values(9), '2000-01-01T00:00:00.000Z'), /INVALID_TIME/);
    assert.deepEqual(await rows('PRAGMA foreign_key_check'), []);
    assert.deepEqual(await rows('PRAGMA quick_check'), [{ quick_check: 'ok' }]);
  });
}

// Separate tenants, many equal timestamps, most events belong to tenant 301.
// Pagination is keyset-based and uses the timestamp plus the unique project ID.
export async function measureTrashQueries(t, db) {
  const run = (sql, ...args) =>
    db
      .prepare(sql)
      .bind(...args)
      .run();
  await run(`INSERT INTO organizations(id,name,slug,dropbox_root_path) VALUES
    (301,'Load A','load-a','/projects/load-a'),(302,'Load B','load-b','/projects/load-b')`);
  const lookup = 'SELECT version FROM project_trash WHERE project_id=? AND organization_id=?';
  const page = 'SELECT project_id,trashed_at FROM project_trash WHERE organization_id=?';
  const order = ' ORDER BY trashed_at DESC,project_id LIMIT 32';
  const plan = async (sql, ...args) =>
    (
      await db
        .prepare('EXPLAIN QUERY PLAN ' + sql)
        .bind(...args)
        .all()
    ).results.map((r) => r.detail);
  for (const size of [1000, 10000]) {
    const previous = size === 1000 ? 0 : 1000;
    const start = 10000 + previous + 1,
      end = 10000 + size;
    await run(
      `WITH RECURSIVE seq(i) AS (SELECT ? UNION ALL SELECT i+1 FROM seq WHERE i<?)
      INSERT INTO projects(id,name,slug,organization_id,dropbox_root_path)
      SELECT i,'Load','map-'||i,CASE WHEN i%10=0 THEN 302 ELSE 301 END,'/load/'||i FROM seq`,
      start,
      end,
    );
    await run(
      'INSERT INTO project_trash_events ' +
        eventColumns +
        `
      SELECT id,organization_id,1,'TRASHED',1,'USER_REQUEST','synthetic-test-'||id,?
      FROM projects WHERE id BETWEEN ? AND ?`,
      'a'.repeat(64),
      start,
      end,
    );
    const paths = await plan(lookup, 10001, 301);
    const pages = await plan(page + order, 302);
    assert.ok(
      paths.some((line) => line.includes('SEARCH e USING PRIMARY KEY (project_id=? AND version=?)')),
      paths.join('; '),
    );
    assert.ok(!paths.some((line) => /SCAN (e|latest)\b/.test(line)));
    assert.ok(
      pages.some((line) => line.includes('idx_project_trash_org_history')),
      pages.join('; '),
    );
    assert.ok(!pages.some((line) => line.includes('TEMP B-TREE')), pages.join('; '));
    const started = performance.now();
    const point = await db.prepare(lookup).bind(10001, 301).all();
    assert.equal(point.results[0].version, 1);
    if (point.meta) assert.ok(point.meta.rows_read <= 6, 'point lookup must not read all projects in the tenant');
    const first = await db
      .prepare(page + order)
      .bind(302)
      .all();
    const elapsed = performance.now() - started;
    let cursor = first.results,
      seen = new Set(),
      last = null;
    while (cursor.length) {
      for (const item of cursor) {
        assert.equal(item.project_id % 10, 0);
        assert.equal(seen.has(item.project_id), false);
        if (last)
          assert.ok(
            item.trashed_at < last.trashed_at ||
              (item.trashed_at === last.trashed_at && item.project_id > last.project_id),
          );
        seen.add(item.project_id);
        last = item;
      }
      cursor = (
        await db
          .prepare(page + ' AND (trashed_at<? OR (trashed_at=? AND project_id>?))' + order)
          .bind(302, last.trashed_at, last.trashed_at, last.project_id)
          .all()
      ).results;
    }
    assert.equal(seen.size, size / 10);
    t.diagnostic(
      JSON.stringify({
        size,
        seen: seen.size,
        paths,
        pages,
        elapsedMs: +elapsed.toFixed(2),
        lookupReads: point.meta?.rows_read,
        firstPageReads: first.meta?.rows_read,
      }),
    );
  }
}
