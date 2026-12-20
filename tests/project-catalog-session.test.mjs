import test from "node:test";
import assert from "node:assert/strict";
import { persistenceFixture } from "./helpers/project-persistence-fixture.mjs";
import { onRequest as all } from "../functions/api/projects/index.js";
import { onRequest as favorites } from "../functions/api/projects/favorites.js";
import { onRequest as recent } from "../functions/api/projects/recent.js";
import { readProjectCatalogRevision } from "../functions/_lib/project-catalog-revision.js";

const NOW = Date.parse("2026-10-12T18:00:00Z");
const DAY = 86400000;
const date = days => new Date(NOW - days * DAY).toISOString();
const tables = `CREATE TABLE IF NOT EXISTS favorite_projects (
  user_id INTEGER, project_id INTEGER, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, project_id))`;

function fixture(t, role = "client") {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const f = persistenceFixture(t);
  const { db, env } = f;
  db.exec(tables);
  db.prepare("UPDATE users SET role = ? WHERE id = 1").run(role);
  function add(id, days = 1, org = 1) {
    db.prepare(`INSERT INTO projects
      (id,name,slug,description,organization_id,dropbox_root_path,created_at,updated_at,created_by)
      VALUES (?,?,?,?,?,?,?,?,1)`).run(id, "P" + id, "p-" + id, "Sample", org, "/offline/p" + id, date(days), date(days));
    db.prepare("INSERT INTO user_projects(user_id,project_id,access_level) VALUES(1,?,'viewer')").run(id);
  }
  const request = (path, user = 1) => new Request("https://offline.invalid/api/" + path, { headers: user ? f.headers(user) : {} });
  async function get(handler = all, status = 200) {
    const path = handler === all ? "projects" : handler === recent ? "projects/recent" : "projects/favorites";
    const result = await handler({ env, request: request(path) });
    assert.equal(result.status, status);
    assert.match(result.headers.get("cache-control"), /no-store/);
    return result.json();
  }
  const verify = (org = 1, user = 1) => readProjectCatalogRevision(env, request("revision", user), org);
  return { ...f, add, get, verify };
}
function matchesCatalog(response, catalog) {
  assert.deepEqual(response, { ok: true, revision: catalog.revision, accessRevision: catalog.accessRevision });
  for (const key of ["revision", "accessRevision"]) assert.match(response[key], /^[a-f0-9]{64}$/);
}

test("catalog preserves order and authorized membership of both legacy endpoints", async t => {
  const f = fixture(t);
  f.add(1, 5); f.add(2, 1); f.add(3, 8); f.add(4, 1, 2); f.add(5); f.add(6);
  f.db.exec(`INSERT INTO favorite_projects(user_id, project_id) VALUES(1,3),(1,2),(1,4),(2,1),(1,5);
    UPDATE projects SET active=0 WHERE id=5;
    DELETE FROM user_projects WHERE project_id=6`);
  const { projects, catalog } = await f.get();
  assert.deepEqual(projects.map(p => p.id), [2, 1, 3]);
  assert.deepEqual(catalog.recentIds, [2, 1]);
  assert.deepEqual(catalog.favoriteIds, [2, 3]);
  assert.deepEqual(catalog.recentIds, (await f.get(recent)).projects.map(p => p.id));
  assert.deepEqual(catalog.favoriteIds, (await f.get(favorites)).projects.map(p => p.id));
  assert.equal(catalog.serverTime, date(0));
  assert.equal(catalog.nextExpiryAt, new Date(NOW + 1).toISOString());
  const before = await f.verify();
  matchesCatalog(before, catalog);
  f.db.exec("UPDATE projects SET name='unrelated' WHERE id IN (4,5,6)");
  assert.deepEqual(await f.verify(), before);
  t.mock.timers.tick(1);
  const after = await f.verify();
  assert.notEqual(after.revision, before.revision);
  assert.equal(after.accessRevision, before.accessRevision);
  const expired = (await f.get()).catalog;
  assert.deepEqual(expired.recentIds, [2]);
  matchesCatalog(after, expired);
});

test("catalog keeps a verified empty list, falls back to creation time and ignores invalid instants", async t => {
  const f = fixture(t);
  const empty = await f.get();
  assert.deepEqual(empty.catalog.favoriteIds, []);
  assert.deepEqual(empty.catalog.recentIds, []);
  assert.equal(empty.catalog.nextExpiryAt, null);
  matchesCatalog(await f.verify(), empty.catalog);
  f.add(1, 1); f.add(2, 2);
  f.db.exec("UPDATE projects SET updated_at='invalid'; UPDATE projects SET created_at='invalid' WHERE id=2");
  assert.deepEqual((await f.get()).catalog.recentIds, [1]);
});

test("a missing favorite table leaves other views available but never reports false empty favorites", async t => {
  const f = fixture(t);
  f.db.exec("DROP TABLE favorite_projects");
  assert.equal((await f.get()).catalog.favoriteIds, null);
  f.add(1);
  const degraded = await f.get();
  assert.equal(degraded.favoritesUnavailable, true);
  assert.equal(degraded.catalog.favoriteIds, null);
  assert.deepEqual(degraded.catalog.recentIds, [1]);
  assert.equal((await f.get(recent)).favoritesUnavailable, true);
  await f.get(favorites, 503);
  const before = await f.verify();
  matchesCatalog(before, degraded.catalog);
  f.db.exec(tables);
  const after = await f.verify();
  assert.notEqual(before.revision, after.revision);
  assert.equal(before.accessRevision, after.accessRevision);
  assert.deepEqual((await f.get()).catalog.favoriteIds, []);
});

test("ordinary content, stars, edits, author names, save receipts and previews change only the data marker", async t => {
  const f = fixture(t);
  f.add(1,2); f.add(2,1);
  let before = await f.verify();
  for (const edit of [
    "INSERT INTO favorite_projects(user_id,project_id) VALUES (1,1)",
    "DELETE FROM favorite_projects",
    "UPDATE projects SET description='edited',metadata_version=metadata_version+1 WHERE id=1",
    "UPDATE projects SET updated_at='2026-10-12 16:00:00' WHERE id=1",
    "UPDATE projects SET config_revision=2 WHERE id=1",
    "UPDATE projects SET preview_revision=2,preview_status='READY' WHERE id=1",
    "UPDATE users SET name='Updated actor' WHERE id=1",
    "UPDATE organizations SET name='Updated team' WHERE id=1",
  ]) {
    f.db.exec(edit);
    const after = await f.verify();
    assert.notEqual(after.revision, before.revision, edit);
    assert.equal(after.accessRevision, before.accessRevision, edit);
    matchesCatalog(after, (await f.get()).catalog);
    before = after;
  }
});

test("current permission expiry, denial and project visibility invalidate access, even with an old session", async t => {
  const f = fixture(t, "viewer");
  f.add(1); f.add(2);
  f.db.prepare("INSERT INTO user_permissions(user_id,permission,project_id,expires_at) VALUES(1,'project.edit',1,?)")
    .run(new Date(NOW+2000).toISOString());
  let before = await f.verify();
  assert.equal((await f.get()).projects.find(p => p.id === 1).canEditMetadata, true);
  t.mock.timers.tick(2001);
  for (const mutation of [
    "",
    "INSERT INTO user_permissions(user_id,permission,organization_id) VALUES(1,'project.edit',1)",
    "INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES(1,1,'project.edit')",
    "UPDATE user_projects SET access_level='editor' WHERE project_id=2",
    "DELETE FROM user_projects WHERE project_id=2",
  ]) {
    if (mutation) f.db.exec(mutation);
    const next = await f.verify();
    assert.notEqual(next.accessRevision, before.accessRevision, mutation);
    matchesCatalog(next, (await f.get()).catalog);
    before = next;
  }
  await assert.rejects(f.verify(1,0), { status: 401 });
  await assert.rejects(f.verify(2), { status: 403 });
  f.db.exec("DELETE FROM organization_users WHERE user_id=1");
  await assert.rejects(f.verify(), { status: 403 });
  await f.get(all, 403);
});

test("super admin stays within the active live organization, without requiring a personal project grant", async t => {
  const f = fixture(t, "super_admin");
  f.add(1); f.add(2,1,2);
  f.db.exec("DELETE FROM user_projects; DELETE FROM organization_users WHERE user_id=1");
  assert.deepEqual((await f.get()).projects.map(p => p.id), [1]);
  matchesCatalog(await f.verify(), (await f.get()).catalog);
  await assert.rejects(f.verify(2), { status: 403 });
  f.db.exec("UPDATE organizations SET active=0 WHERE id=1");
  await assert.rejects(f.verify(), { status: 403 });
});

test("a revision never reads config contents, descriptions or performs per-card permission queries", async t => {
  const f = fixture(t);
  async function check() {
    f.sqlCalls.length = 0;
    const start = f.db.prepare("SELECT total_changes() n").get().n;
    const data = await f.verify();
    const calls = f.sqlCalls.length;
    const sql = f.sqlCalls.map(item => item.sql).join("\n");
    assert.doesNotMatch(sql, /projects\.(?:description|dropbox_root_path|default_config_file)/);
    assert.equal(f.db.prepare("SELECT total_changes() n").get().n, start);
    assert.ok(JSON.stringify(data).length < 200);
    matchesCatalog(data, (await f.get()).catalog);
    return calls;
  }
  for(let i=1;i<=80;i++) f.add(i);
  const baseline = await check();
  for(let i=81;i<=800;i++) f.add(i);
  assert.equal(await check(), baseline);
});
