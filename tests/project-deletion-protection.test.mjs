import assert from "node:assert/strict";
import test from "node:test";
import { onRequest as adminProject } from "../functions/api/admin/projects/[id].js";
import { onRequest as adminFile } from "../functions/api/admin/organization-files/[id].js";
import { trashOrganizationFile } from "../functions/_lib/organization-file-trash.js";
import {
  listExpiredOrganizationFilesForPurge,
  purgeOrganizationFile,
} from "../functions/_lib/organization-file-purge.js";
import { persistenceFixture } from "./helpers/project-persistence-fixture.mjs";
import { config, create, assertReopened, request, parse } from "./helpers/durable-project-http.mjs";

function fixture(t, hooks) {
  const f = persistenceFixture(t, hooks);
  f.db.exec(`
    UPDATE users SET role='super_admin' WHERE id=1;
    UPDATE organizations SET dropbox_root_path='/projects/offline-a' WHERE id=1;
    INSERT INTO organization_files(id, organization_id, name, file_name, dropbox_path)
      VALUES (11,1,'Atlas','one.json','/projects/offline-a/one.json'),
             (12,1,'Notes','notes.pdf','/projects/offline-a/documents/notes.pdf');
    INSERT INTO projects(id, organization_id, name, slug, dropbox_root_path, organization_file_id)
      VALUES (1,1,'Atlas','atlas','/projects/offline-a/map',11),
             (2,2,'Atlas','atlas-b','/offline/b',NULL);
    INSERT INTO user_projects(user_id, project_id, access_level) VALUES (1,1,'owner'),(2,2,'owner');
  `);
  return f;
}

async function call(f, handler, id, { method = "DELETE", query = "", payload, ...options } = {}) {
  const resource = handler === adminProject ? "projects" : "organization-files";
  const path = `/api/admin/${resource}/${id}${query}`;
  return parse(await handler({
    env: f.env, params: { id: String(id) },
    request: request(f, path, {
      method, body: JSON.stringify(payload), headers: { "Content-Type": "application/json" }, ...options,
    }),
  }));
}

function snapshot(f) {
  const tables = ["projects", "user_projects", "project_config_revisions", "organization_files",
    "organizations", "project_save_operations", "project_preview_operations", "audit_logs"];
  return tables.map(table => f.db.prepare(`SELECT * FROM ${table} ORDER BY id`).all());
}

async function blocked(f, handler, id, options, code) {
  const before = snapshot(f);
  const calls = f.calls.length;
  const result = await call(f, handler, id, options);
  assert.deepEqual(snapshot(f), before);
  assert.equal(f.calls.length, calls);
  assert.equal(result.status, 409);
  assert.equal(result.data.error.code, code);
}

for (const query of ["", "?deactivate=false", "?deactivate=true", "?deactivate=1", "?dropbox=true"]) {
  test(`legacy project DELETE${query} preserves both organizations and grants`, async t => {
    const f = fixture(t);
    await blocked(f, adminProject, 1, { query, payload: { confirmation: "Atlas" } }, "PROJECT_DELETION_DISABLED");
  });
}

test("published project keeps revision, receipt and readable config after repeated attempts", async t => {
  const f = persistenceFixture(t);
  const map = config("RF-01");
  await create(f, map);
  f.db.exec("UPDATE users SET role='super_admin' WHERE id=1");
  for (let i = 0; i < 2; i++) {
    await blocked(f, adminProject, 1, {}, "PROJECT_DELETION_DISABLED");
    await blocked(f, adminProject, 1, { query: "?deactivate=true" }, "PROJECT_LIFECYCLE_DEACTIVATION_UNSUPPORTED");
  }
  await blocked(f, adminProject, 1, { method: "PATCH", payload: { active: false } }, "PROJECT_ACTIVE_MANAGED_BY_LIFECYCLE");
  await assertReopened(f, map, 1);
});

test("session, permissions, invalid IDs and missing resources keep their original boundaries", async t => {
  const f = fixture(t);
  for (const [handler, id] of [[adminProject, 1], [adminFile, 11]]) {
    assert.equal((await call(f, handler, id, { headers: { Cookie: null } })).status, 401);
    for (const role of ["viewer", "editor", "admin"]) {
      f.db.prepare("UPDATE users SET role=? WHERE id=2").run(role);
      assert.equal((await call(f, handler, id, { userId: 2 })).status, 403);
    }
    assert.equal((await call(f, handler, 0)).status, 400);
    assert.equal((await call(f, handler, 999)).status, 404);
    assert.equal((await call(f, handler, id, { method: "GET" })).status, 200);
  }
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM user_projects").get().n, 2);
});

for (const method of ["PUT", "PATCH"]) {
  test(`${method} cannot deactivate a legacy project or withdraw a protected file`, async t => {
    const f = fixture(t);
    await blocked(f, adminProject, 1, { method, payload: { active: false } }, "PROJECT_DELETION_DISABLED");
    await blocked(f, adminFile, 11, { method, payload: { active: false } }, "ORGANIZATION_FILE_PROJECT_PROTECTED");
    f.db.exec("UPDATE organization_files SET is_project=1 WHERE id=11");
    await blocked(f, adminFile, 11, { method, payload: { isProject: false } }, "ORGANIZATION_FILE_PROJECT_PROTECTED");
    for (const [handler, id] of [[adminProject, 1], [adminFile, 11]]) {
      const renamed = await call(f, handler, id, { method, payload: { name: "Atlas II" } });
      assert.equal(renamed.status, 200, JSON.stringify(renamed.data));
      assert.equal((renamed.data.project || renamed.data.file).name, "Atlas II");
    }
  });
}

for (const [label, sql] of [
  ["forward link", ""],
  ["inactive project", "UPDATE projects SET active=0 WHERE id=1"],
  ["reverse link", "UPDATE organization_files SET project_id=1 WHERE id=11"],
  ["marker only", "UPDATE organization_files SET is_project=1 WHERE id=11"],
  ["configuration path", "UPDATE organization_files SET dropbox_path='/PROJECTS/offline-a/map/Config.kepler.json' WHERE id=11"],
  ["parent folder", "UPDATE organization_files SET dropbox_path='/projects/offline-a' WHERE id=11"],
  ["durable config", "UPDATE organization_files SET dropbox_path='/projects/offline-a/map/config.o1.p1.op-offline-save-001.u1.json' WHERE id=11"],
  ["durable preview", "UPDATE organization_files SET dropbox_path='/projects/offline-a/map/.maono-preview-1-1-00000000-0000-0000-0000-000000000000.png' WHERE id=11"],
  ["revision path", "UPDATE organization_files SET dropbox_path='/projects/offline-a/map/config.kepler.r000001.json' WHERE id=11"],
]) {
  test(`protect ${label} in Admin and Documents before any provider calls`, async t => {
    const f = fixture(t);
    if (sql.startsWith("UPDATE organization_files")) f.db.exec("UPDATE projects SET organization_file_id=NULL");
    if (sql) f.db.exec(sql);
    for (const query of ["", "?dropbox=true"]) {
      await blocked(f, adminFile, 11, { query }, "ORGANIZATION_FILE_PROJECT_PROTECTED");
    }
    const before = snapshot(f);
    await assert.rejects(trashOrganizationFile(f.env, { organizationId: 1, fileId: 11, userId: 1 }), { status: 409 });
    assert.deepEqual(snapshot(f), before);
  });
}

test("a link introduced after file lookup wins over a concurrent removal", async t => {
  let linked = false;
  const f = fixture(t, { beforeSql({ sql, db }) {
    if (!linked && /UPDATE organization_files/i.test(sql)) {
      db.exec("UPDATE projects SET organization_file_id=12 WHERE id=1");
      linked = true;
    }
  } });
  const result = await call(f, adminFile, 12, { query: "?dropbox=true" });
  assert.ok(linked);
  assert.equal(result.status, 409);
  assert.equal(f.db.prepare("SELECT active FROM organization_files WHERE id=12").get().active, 1);
  assert.equal(f.calls.length, 0);
});

test("purge skips linked files without starving the first eligible document", async t => {
  const f = fixture(t);
  f.db.exec(`UPDATE organization_files SET status='TRASHED', active=0,
    deleted_at='2026-01-01', purge_after='2026-01-11'`);
  const now = new Date("2026-12-14T00:00:00Z");
  const list = await listExpiredOrganizationFilesForPurge(f.env, { limit: 1, now });
  assert.deepEqual(list.rows.map(file => file.id), [12]);
  let calls = 0;
  for (const requireExpired of [true, false]) {
    await assert.rejects(purgeOrganizationFile(f.env, {
      organizationId: 1, fileId: 11, now, requireExpired, deleteBinary: async () => { calls++; },
    }), { status: 409, code: "ORGANIZATION_FILE_PROJECT_PROTECTED" });
  }
  assert.equal(calls, 0);
  assert.equal(f.db.prepare("SELECT status FROM organization_files WHERE id=11").get().status, "TRASHED");
});

test("unlinked administrative file keeps the deactivation contract without touching projects", async t => {
  const f = fixture(t);
  const result = await call(f, adminFile, 12);
  assert.equal(result.status, 200);
  assert.equal(result.data.deactivatedProjects, 0);
  assert.equal(f.db.prepare("SELECT active FROM organization_files WHERE id=12").get().active, 0);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM user_projects").get().n, 2);
});

test("a new project link after purge claim releases it without deleting the object", async t => {
  let claimed = false;
  const f = fixture(t, { afterSql({ sql, db }) {
    if (!claimed && /SET status = 'PURGE_PENDING'/.test(sql)) {
      db.exec("UPDATE projects SET organization_file_id=12 WHERE id=1");
      claimed = true;
    }
  } });
  await trashOrganizationFile(f.env, { organizationId: 1, fileId: 12, userId: 1 });
  await assert.rejects(
    purgeOrganizationFile(f.env, { organizationId: 1, fileId: 12 }),
    { status: 409, code: "ORGANIZATION_FILE_PROJECT_PROTECTED" },
  );
  assert.ok(claimed);
  assert.equal(f.calls.length, 0);
  assert.equal(f.db.prepare("SELECT status FROM organization_files WHERE id=12").get().status, "TRASHED");
});

test("late project activation is not overwritten by a stale metadata edit", async t => {
  let changed = false;
  const f = fixture(t, { beforeSql({ sql, db }) {
    if (!changed && /UPDATE projects/i.test(sql)) {
      db.exec("UPDATE projects SET active=1 WHERE id=1");
      changed = true;
    }
  } });
  f.db.exec("UPDATE projects SET active=0 WHERE id=1");
  const result = await call(f, adminProject, 1, { method: "PATCH", payload: { name: "old tab" } });
  assert.ok(changed);
  assert.equal(result.status, 409);
  assert.equal(result.data.error.code, "PROJECT_STATE_CHANGED");
  assert.equal(f.project().active, 1);
  assert.equal(f.project().name, "Atlas");
});

test("unlinked admin deletion removes only the requested binary in simulated storage", async t => {
  const f = fixture(t);
  const path = "/projects/offline-a/documents/notes.pdf";
  const linked = "/projects/offline-a/one.json";
  for (const key of [path, linked]) await f.store(key, new TextEncoder().encode("RF-01"));
  const result = await call(f, adminFile, 12, { query: "?dropbox=true" });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(f.objects.has(path), false);
  assert.equal(f.objects.has(linked), true);
  assert.equal(f.calls.filter(c => c.op === "delete_v2").length, 1);
});

test("a document tagged by project remains trashable and purgeable without touching the map", async t => {
  const f = fixture(t);
  f.db.exec("UPDATE organization_files SET project_id=1 WHERE id=12");
  const path = "/projects/offline-a/documents/notes.pdf";
  await f.store(path, new TextEncoder().encode("notes"));
  const mapBefore = f.project();
  await trashOrganizationFile(f.env, { organizationId: 1, fileId: 12, userId: 1 });
  const result = await purgeOrganizationFile(f.env, { organizationId: 1, fileId: 12 });
  assert.equal(result.remoteDeleteConfirmed, true);
  assert.equal(f.objects.has(path), false);
  assert.deepEqual(f.project(), mapBefore);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM user_projects").get().n, 2);
});

test("case-only alias of a linked path cannot be deleted as an ordinary file", async t => {
  const f = fixture(t);
  f.db.exec("UPDATE organization_files SET dropbox_path='/PROJECTS/OFFLINE-A/ONE.JSON' WHERE id=12");
  await blocked(f, adminFile, 12, { query: "?dropbox=true" }, "ORGANIZATION_FILE_PROJECT_PROTECTED");
});

test("an explicit project link in documents overrides the classification exception", async t => {
  const f = fixture(t);
  f.db.exec(`UPDATE organization_files SET project_id=1 WHERE id=12;
    UPDATE projects SET organization_file_id=12 WHERE id=1`);
  await blocked(f, adminFile, 12, {}, "ORGANIZATION_FILE_PROJECT_PROTECTED");
  await assert.rejects(trashOrganizationFile(f.env, { organizationId: 1, fileId: 12, userId: 1 }), { status: 409 });
});
