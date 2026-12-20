import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { onRequest } from "../functions/api/organizations/[id]/workspace-revision.js";
import { onRequestGet as organization } from "../functions/api/organizations/[id]/index.js";
import { onRequestGet as users } from "../functions/api/organizations/[id]/users.js";
import { onRequestGet as limits } from "../functions/api/organizations/[id]/limits.js";
import { onRequestGet as governance } from "../functions/api/organizations/[id]/access-governance.js";
import { integratedDb, seedTicket } from "./helpers/ticket-integrated-db.mjs";

const routes = { users, limits, governance, organization };
const sections = ["users", "limits", "organization"];
const schema = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");

async function fixture(t) {
  const f = await integratedDb(t);
  const start = schema.indexOf("CREATE TABLE IF NOT EXISTS organization_limit_requests");
  const end = schema.indexOf("-- Organization management (migration 0042)", start);
  assert(start > 0 && end > start);
  f.sqlite.exec(schema.slice(start, end));
  return f;
}

function get(f, section, { revision = false, user = 1, org = 1, cookie } = {}) {
  const endpoint = revision ? "workspace-revision?section=" + section : section;
  const url = "https://fixture.test/api/organizations/" + org + "/" + endpoint;
  const headers = user ? { cookie: cookie ?? f.sessionCookie(user) } : {};
  const handler = revision ? onRequest : routes[section];
  return handler({ env: f.env, request: new Request(url, { headers }), params: { id: String(org) } });
}

async function read(f, section, revision = true, user = 1) {
  const r = await get(f, section, { revision, user });
  assert.equal(r.status, 200, section + " revision=" + revision);
  assert.equal(r.headers.get("cache-control"), "private, no-store");
  const data = await r.json();
  assert(data.ok);
  if (revision) {
    assert.match(data.revision, /^[a-f0-9]{64}$/);
    assert.match(data.accessRevision, /^[a-f0-9]{64}$/);
    for (const value of Object.values(data.parts)) assert.match(value, /^[a-f0-9]{64}$/);
    assert(!JSON.stringify(data).includes("@cc17.test"));
  }
  return data;
}

test("management views and revisions enforce membership, current context and active organization", async t => {
  const f = await fixture(t);
  const cookie = f.sessionCookie(1);
  for (const revision of [false, true]) {
    for (const section of sections) {
      assert.equal((await get(f, section, { revision, user: null })).status, 401);
      assert.equal((await get(f, section, { revision, org: 2, cookie })).status, 403);
      assert.equal((await get(f, section, { revision, user: 3 })).status, 403);
      assert.equal((await get(f, section, { revision, cookie })).status, 200);
    }
  }
  f.sqlite.exec("DELETE FROM organization_users WHERE user_id=1 AND organization_id=1");
  for (const section of sections) {
    for (const revision of [false, true]) {
      assert.equal((await get(f, section, { revision, cookie })).status, 403);
    }
  }
  assert.equal((await get(f, "governance", { cookie })).status, 403);
  f.sqlite.exec("UPDATE organizations SET active=0 WHERE id=1");
  for (const section of sections) {
    for (const revision of [false, true]) {
      assert([403, 404].includes((await get(f, section, { revision, user: 2 })).status));
    }
  }
});

test("super admin modal reads another active organization without actor membership or delegation schema", async t => {
  const f = await fixture(t);
  const opts = { cookie: f.sessionCookie(7, 1), org: 2 };
  f.sqlite.exec(`INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES(4,2,'ticket.view');
    INSERT INTO user_permissions(user_id,organization_id,permission) VALUES(4,2,'document.manage');
    ALTER TABLE organization_access_delegations RENAME TO unavailable_delegations;`);
  const people = await (await get(f, "users", opts)).json();
  assert.deepEqual(people.users.map(person => person.id).sort(), [1, 4]);
  const target = people.users.find(person => person.id === 4);
  assert.deepEqual(target.deniedPermissions, ["ticket.view"]);
  assert.deepEqual(target.permissions, ["document.manage"]);

  // Projects revisions must still track the actor's grants and expiry.
  const revision = await read(f, "users", true, 7);
  f.sqlite.exec("INSERT INTO user_permissions(user_id,organization_id,permission,expires_at) VALUES(7,1,'document.view','2098-01-01T00:00:00.000Z')");
  const changed = await read(f, "users", true, 7);
  assert.notEqual(changed.accessRevision, revision.accessRevision);
  assert.equal(changed.expiresAt, "2098-01-01T00:00:00.000Z");

  // The actor check needs neither a denial table on legacy snapshots nor
  // plan metrics. Existing denials on the selected team still display above.
  f.sqlite.exec("ALTER TABLE user_permission_denials RENAME TO unavailable_denials");
  const offset = f.statements.length;
  const policy = await get(f, "governance", opts);
  assert.equal(policy.status, 200);
  const { capabilities } = await policy.json();
  assert.equal(capabilities.mode, "super_admin");
  assert.equal(capabilities.organizationId, 2);
  assert.equal(capabilities.canManageAdditionalAccesses, true);
  assert(!f.statements.slice(offset).some(row => /pragma_table_info|organization_users|delegation|user_permission/i.test(row.sql)));
  assert.equal((await get(f, "users", opts)).status, 200);
});

test("both modal reads recheck the current actor and reject paused organizations", async t => {
  const f = await fixture(t);
  const opts = { cookie: f.sessionCookie(7), org: 2 };
  const prepare = f.env.DB.prepare.bind(f.env.DB);
  let changeAfterSession;
  f.env.DB.prepare = sql => {
    if (changeAfterSession && f.statements.at(-1)?.sql.includes("FROM sessions")) {
      f.sqlite.exec(changeAfterSession);
      changeAfterSession = null;
    }
    return prepare(sql);
  };
  for (const route of ["users", "governance"]) {
    assert.equal((await get(f, route, { user: null })).status, 401);
    f.sqlite.exec("UPDATE organizations SET active=0 WHERE id=2");
    assert([403, 404].includes((await get(f, route, opts)).status));
    f.sqlite.exec("UPDATE organizations SET active=1 WHERE id=2");
    for (const change of ["role='admin'", "active=0"]) {
      changeAfterSession = `UPDATE users SET ${change} WHERE id=7`;
      const response = await get(f, route, opts);
      assert.equal(changeAfterSession, null);
      assert.equal(response.status, 403);
      assert.equal((await response.json()).code, "FORBIDDEN");
      f.sqlite.exec("UPDATE users SET role='super_admin', active=1 WHERE id=7");
    }
  }
});

test("delegated modal reads retain organization, membership and explicit denial checks", async t => {
  const f = await fixture(t);
  const cookie = f.sessionCookie(1);
  f.sqlite.exec(`INSERT INTO organization_access_delegations(id,organization_id,delegate_user_id,granted_by,updated_by)
    VALUES (1,1,1,7,7);
    INSERT INTO delegation_permissions(delegation_id,permission,can_grant) VALUES(1,'document.view',1);
    INSERT INTO delegation_target_levels(delegation_id,access_level) VALUES(1,'viewer')`);
  const policy = async () => (await (await get(f, "governance", { cookie })).json()).capabilities;
  assert.deepEqual((await policy()).grantPermissions, ["document.view"]);
  for (const route of ["users", "governance"]) {
    assert.equal((await get(f, route, { cookie, org: 2 })).status, 403);
  }
  f.sqlite.exec("INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES(1,1,'document.view'),(1,1,'users.view')");
  assert.equal((await policy()).canManageAdditionalAccesses, false);
  assert.equal((await get(f, "users", { cookie })).status, 403);
  f.sqlite.exec("DELETE FROM organization_users WHERE user_id=1 AND organization_id=1");
  assert.equal((await get(f, "governance", { cookie })).status, 403);
});

test("shared limits revision changes only on authorized plan usage or pending requests", async t => {
  const f = await fixture(t);
  const team = await read(f, "users");
  const first = await read(f, "limits");
  assert.deepEqual(Object.keys(team.parts).sort(), ["governance", "limits", "people"]);
  assert.equal(team.parts.limits, first.parts.limits);
  f.sqlite.exec(`INSERT INTO organization_limit_requests(organization_id,request_type,requested_plan,status,reason)
    VALUES (1,'plan_upgrade','pro','denied','Concluído'), (2,'plan_upgrade','pro','pending','Outro')`);
  assert.deepEqual(await read(f, "limits"), first);
  f.sqlite.exec("INSERT INTO organization_limit_requests(organization_id,request_type,requested_plan,reason) VALUES(1,'plan_upgrade','pro','Restrito')");
  const pending = await read(f, "limits");
  assert.notEqual(pending.parts.limits, first.parts.limits);
  assert.equal(pending.accessRevision, first.accessRevision);
  const second = await read(f, "users");
  assert.equal(second.parts.limits, pending.parts.limits);
  assert.equal(second.parts.people, team.parts.people);
  assert(!JSON.stringify(second).includes("Restrito"));
  const full = await read(f, "limits", false);
  assert.deepEqual(full.pendingRequests.map(row => row.reason), ["Restrito"]);
  f.sqlite.exec("UPDATE organization_limit_requests SET reason='Outro motivo' WHERE id=3");
  assert.notEqual((await read(f, "limits")).parts.limits, pending.parts.limits);
  f.sqlite.exec("UPDATE organization_limit_requests SET status='approved' WHERE id=3");
  assert.equal((await read(f, "limits")).parts.limits, first.parts.limits);
});

test("an auxiliary denial removes only the denied region, including its revision", async t => {
  const f = await fixture(t);
  const before = await read(f, "users");
  f.sqlite.exec("INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES(1,1,'limits.view')");
  const after = await read(f, "users");
  assert.notEqual(after.accessRevision, before.accessRevision);
  assert.equal(after.parts.limits, undefined);
  assert((await read(f, "users", false)).users.length > 0);
  for (const revision of [true,false]) assert.equal((await get(f, "limits", { revision })).status, 403);
  f.sqlite.exec("INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES(1,1,'users.view')");
  for (const revision of [true,false]) assert.equal((await get(f, "users", { revision })).status, 403);
});

test("metrics are separately authorized, hidden ticket changes cannot affect the summary revision", async t => {
  const f = await fixture(t);
  const before = await read(f, "organization");
  assert.equal((await read(f, "organization", false)).organization.metrics.tickets, 0);
  f.sqlite.exec("INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES(1,1,'organization.metrics.view')");
  const restricted = await read(f, "organization");
  assert.notEqual(before.accessRevision, restricted.accessRevision);
  assert.equal((await read(f, "organization", false)).organization.metrics, undefined);
  seedTicket(f);
  assert.deepEqual(await read(f, "organization"), restricted);
  assert.equal((await read(f, "organization", false, 7)).organization.metrics.tickets, 1);
  f.sqlite.exec("UPDATE organizations SET name='Nome atualizado' WHERE id=1");
  assert.notEqual((await read(f, "organization")).revision, restricted.revision);
});

test("aggregate metrics preserve the separate team, quota, archive and storage criteria", async t => {
  const f = await fixture(t);
  f.sqlite.exec(`ALTER TABLE organization_users ADD COLUMN active INTEGER;
    UPDATE users SET active=0 WHERE id=3;
    UPDATE organization_users SET active=0 WHERE organization_id=1 AND user_id=2;
    INSERT INTO organization_files(organization_id,name,file_name,dropbox_path,size_bytes,active,deleted_at)
    VALUES (1,'a','a','a',1048576,1,NULL),(1,'b','b','b',2097152,0,NULL),
    (1,'c','c','c',4194304,1,'2026-01-01'),(2,'d','d','d',8388608,1,NULL);`);
  const people = (await read(f, "users", false)).users;
  const org = (await read(f, "organization", false)).organization;
  assert(people.some(p => p.id === 3 && !p.active));
  assert(!people.some(p => p.id === 2));
  assert.equal(org.metrics.users, people.length);
  assert.equal(org.metrics.files, 1);
  const full = (await read(f, "limits", false)).limits;
  assert.equal(full.storageMb.used, 3);
  const storage = await read(f, "limits");
  f.sqlite.exec("UPDATE organization_files SET size_bytes=2097152 WHERE name='a'");
  assert.notEqual((await read(f, "limits")).revision, storage.revision);
  for (const revision of [true,false]) assert.equal((await get(f, "users", { revision, user: 2 })).status, 403);
});

test("team token covers changes to older profiles, grants and denials in this organization only", async t => {
  const f = await fixture(t);
  let previous = await read(f, "users");
  f.sqlite.exec("UPDATE users SET name='Outro' WHERE id=4");
  assert.deepEqual(await read(f, "users"), previous);
  for (const sql of [
    "UPDATE users SET name='Outro' WHERE id=2",
    "UPDATE organization_users SET access_level='editor' WHERE user_id=2 AND organization_id=1",
    "INSERT INTO user_permissions(user_id,organization_id,permission) VALUES (3,1,'users.view')",
    "INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES(3,1,'users.view')",
  ]) {
    f.sqlite.exec(sql);
    const after = await read(f, "users");
    assert.notEqual(after.parts.people, previous.parts.people);
    assert.equal(after.parts.governance, previous.parts.governance);
    assert.equal(after.accessRevision, previous.accessRevision);
    previous = after;
  }
});

test("governance levels and expiry change access without any profile edit", async t => {
  const f = await fixture(t);
  t.mock.timers.enable({ apis:["Date"], now: Date.parse("2026-12-01T00:00:00Z") });
  f.sqlite.exec(`INSERT INTO organization_access_delegations(id,organization_id,delegate_user_id,expires_at,granted_by,updated_by)
    VALUES (1,1,1,'2026-12-02T00:00:00.000Z',7,7);
    INSERT INTO delegation_permissions(delegation_id,permission,can_grant) VALUES(1,'document.view',1);
    INSERT INTO delegation_target_levels(delegation_id,access_level) VALUES(1,'viewer')`);
  const first = await read(f, "users");
  assert.equal(first.expiresAt, "2026-12-02T00:00:00.000Z");
  f.sqlite.exec("INSERT INTO delegation_target_levels(delegation_id,access_level) VALUES(1,'editor')");
  const second = await read(f, "users");
  assert.notEqual(first.accessRevision, second.accessRevision);
  assert.notEqual(first.parts.governance, second.parts.governance);
  t.mock.timers.tick(86400000);
  const expired = await read(f, "users");
  assert.notEqual(expired.accessRevision, second.accessRevision);
  assert.notEqual(expired.parts.governance, second.parts.governance);
  assert.equal((await read(f, "governance", false)).capabilities.canManageAdditionalAccesses, false);
});

test("a temporary viewer grant exposes the deadline and the next check denies access after expiry", async t => {
  const f = await fixture(t);
  t.mock.timers.enable({ apis:["Date"], now: Date.parse("2026-12-01T00:00:00Z") });
  f.sqlite.exec("INSERT INTO user_permissions(user_id,organization_id,permission,expires_at) VALUES(3,1,'users.view','2026-12-01T00:00:01.000Z')");
  assert.equal((await read(f, "users", true, 3)).expiresAt, "2026-12-01T00:00:01.000Z");
  t.mock.timers.tick(1001);
  for (const revision of [true,false]) assert.equal((await get(f, "users", { revision, user: 3 })).status, 403);
});

test("large organizations use bounded bind counts without materializing rows to count metrics", async t => {
  const f = await fixture(t);
  f.sqlite.exec(`WITH RECURSIVE numbers(i) AS (SELECT 101 UNION ALL SELECT i+1 FROM numbers WHERE i<900)
    INSERT INTO users(id,name,email,password_hash,role)
    SELECT i,'Fixture','invite'||i||'@example.test','fixture','viewer' FROM numbers;
    INSERT INTO organization_users(organization_id,user_id) SELECT 1,id FROM users WHERE id>=101;`);
  const cookie = f.sessionCookie(7);
  const before = f.sqlite.prepare("SELECT total_changes() AS n").get().n;
  const offset = f.statements.length;
  for (const section of sections) {
    for (const revision of [false, true]) {
      const response = await get(f, section, { cookie, revision });
      assert.equal(response.status, 200);
      const body = await response.json();
      if (section === "users" && !revision) assert.equal(body.users.length, 806);
      if (section === "organization" && !revision) assert.equal(body.organization.metrics.users, 806);
    }
  }
  const statements = f.statements.slice(offset);
  assert(statements.every(row => row.args.length < 100));
  assert(!statements.some(row => /SELECT\s+\*\s+FROM\s+"?(organization_tickets|organization_files|projects|organization_exports|organization_limit_requests)\b/i.test(row.sql)));
  assert.equal(f.sqlite.prepare("SELECT total_changes() AS n").get().n, before);
});
