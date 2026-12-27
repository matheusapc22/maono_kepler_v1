// D1 local only. The adapter runs real batches and rejects external connections.
import assert from 'node:assert/strict';
import test from 'node:test';
import { localTrashD1 } from './helpers/project-trash-d1.mjs';
import { schemaMigration } from './helpers/schema-migration.mjs';
import { values, insertEvent } from './helpers/project-trash-contract.mjs';
import { listProjectsForUser } from '../functions/_lib/visible-projects.js';
import { visibleProjectSql } from '../functions/_lib/project-trash-visibility.js';
import { visibleDropboxEntries } from '../functions/_lib/project-file-protection.js';
import {
  getAccessibleProjectBySlug,
  markProjectFavorite,
  unmarkProjectFavorite,
} from '../functions/_lib/project-list.js';

test(
  'RF03B • D1 scoped read cost, favorite receipt and storage after repeated restores',
  { timeout: 120000 },
  async (t) => {
    const { db, setup } = await localTrashD1(t);
    await setup(schemaMigration('0049_project_trash.sql').schema);
    await setup(`INSERT INTO users(id,email,name,role,password_hash) VALUES
  (1,'owner@offline.invalid','Owner','client','unused'),(3,'super@offline.invalid','Supervisor','super_admin','unused');
  INSERT INTO organizations(id,name,slug,dropbox_root_path,storage_status) VALUES (1,'Offline','offline','/guard','READY');
  INSERT INTO organization_users(organization_id,user_id,access_level) VALUES(1,1,'owner');
  INSERT INTO projects(id,name,slug,organization_id,dropbox_root_path,lifecycle_state,lifecycle_version,active,created_by)
  VALUES(1,'Offline map','guard-map',1,'/guard/map','ACTIVE',1,1,1),(2,'Control','control',1,'/guard/control','ACTIVE',1,1,1);
  INSERT INTO user_projects(user_id,project_id,access_level) VALUES(1,1,'owner'),(1,2,'viewer');
  CREATE TABLE favorite_projects(user_id INTEGER NOT NULL REFERENCES users(id),project_id INTEGER NOT NULL REFERENCES projects(id),created_at TEXT NOT NULL,PRIMARY KEY(user_id,project_id));`);
    const env = { DB: db, PROJECT_TRASH_WRITE_GUARD_V1: 'true' };
    const user = { id: 1, role: 'client', activeOrganizationId: 1 };
    const paths = [
      { path_display: '/guard/map/config.kepler.json' },
      { path_display: '/guard/control/config.kepler.json' },
    ];
    const read = () => getAccessibleProjectBySlug(env, user, 'guard-map');
    const target = await read();
    await markProjectFavorite(env, user, target);
    const sample = async (enabled) => {
      const filter = enabled ? visibleProjectSql(env) : '';
      const result = await db
        .prepare(`SELECT projects.id FROM projects WHERE organization_id = 1${filter}`)
        .all();
      return { ids: result.results.map((r) => r.id).sort(), read: result.meta.rows_read };
    };
    const baseline = await sample(false);
    const empty = await sample(true);
    for (let v = 1; v <= 20; v++)
      await db
        .prepare(insertEvent)
        .bind(...values(v, { actor: 3, project: 1, org: 1 }))
        .run();
    const restored = await sample(true);
    assert.deepEqual(restored.ids, [1, 2]);
    assert.deepEqual(await visibleDropboxEntries(env, paths), paths);
    await assert.rejects(unmarkProjectFavorite(env, user, target), (e) => e.status === 404);
    assert.equal((await db.prepare('SELECT COUNT(*) n FROM favorite_projects').first()).n, 1);
    const current = await read();
    assert.equal(current.trashVersion, 20);
    await unmarkProjectFavorite(env, user, current);
    assert.equal((await db.prepare('SELECT COUNT(*) n FROM favorite_projects').first()).n, 0);
    await db
      .prepare(insertEvent)
      .bind(...values(21, { actor: 3, project: 1, org: 1 }))
      .run();
    const archived = await sample(true);
    t.diagnostic(JSON.stringify({ baseline, empty, restored, archived }));
    assert.deepEqual(archived.ids, [2]);
    assert.deepEqual(
      (await listProjectsForUser(env, user)).map((r) => r.id),
      [2],
    );
    assert.equal(await read(), null);
    assert.deepEqual(await visibleDropboxEntries(env, paths), paths.slice(1));
    assert.ok(archived.read <= baseline.read + 4);
    assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results, []);
    assert.equal(await db.prepare('PRAGMA quick_check').first('quick_check'), 'ok');
  },
);
