import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { persistenceFixture } from './project-persistence-fixture.mjs';
import { config, create, request } from './durable-project-http.mjs';
import { values, insertEvent } from './project-trash-contract.mjs';

export async function local(t, hooks = {}, enabled = true) {
  const f = persistenceFixture(t, hooks);
  if (enabled) f.env.PROJECT_TRASH_WRITE_GUARD_V1 = 'true';
  const result = await create(f, config('rf03-control'));
  assert.equal(result.status, 200);
  const { id, slug, config_revision } = f.project();
  assert.equal(config_revision, 1);
  f.db
    .exec(`INSERT INTO users(id,email,name,role,password_hash) VALUES(3,'rf03@offline.invalid','Synthetic supervisor','super_admin','not-a-login');
 CREATE TABLE favorite_projects(user_id INTEGER NOT NULL REFERENCES users(id),project_id INTEGER NOT NULL REFERENCES projects(id),created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(user_id,project_id));
 INSERT INTO projects(id,organization_id,name,slug,dropbox_root_path,active) VALUES(81,1,'Control','other-map','/offline/a/other',1),(82,2,'Offline map','beta-map','/offline/b/test',1);
 INSERT INTO user_projects(user_id,project_id,access_level) VALUES(1,81,'owner'),(2,82,'owner');`);
  f.db
    .prepare(
      "INSERT INTO sessions(token_hash,user_id,active_organization_id,expires_at) VALUES(?,3,1,'2099-01-01 00:00:00')",
    )
    .run(createHash('sha256').update('offline-session-3').digest('hex'));
  f.db.prepare('INSERT INTO favorite_projects(user_id,project_id) VALUES(1,?)').run(id);
  const transition = (version) => {
    f.db.prepare(insertEvent).run(...values(version, { actor: 3, project: id, org: 1 }));
    assert.equal(
      f.db.prepare('SELECT count(*) n FROM project_trash WHERE project_id=?').get(id).n,
      version % 2,
    );
  };
  async function call(handler, path, userId = 1, method = 'GET') {
    const res = await handler({
      env: f.env,
      params: { slug, id: String(id) },
      request: request(f, path, { method, userId }),
    });
    const txt = await res.text();
    let data;
    try {
      data = JSON.parse(txt);
    } catch {
      data = {};
    }
    return {
      status: res.status,
      ok: res.ok,
      ids: data.projects?.map((p) => Number(p.id)),
      containsMap: txt.includes('rf03-control'),
      code: data?.error?.code,
    };
  }
  return { f, id, slug, transition, call };
}
