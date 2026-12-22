import assert from "node:assert/strict";
import test from "node:test";
import { createTicketCommandDb } from "./helpers/ticket-command-db.mjs";
import { onRequestGet as users } from "../functions/api/organizations/[id]/users.js";
import { onRequestGet as limits } from "../functions/api/organizations/[id]/limits.js";
import { onRequestGet as organization } from "../functions/api/organizations/[id]/index.js";
import { onRequestGet as revision } from "../functions/api/organizations/[id]/workspace-revision.js";

const routes = { users, limits, organization };
const expires = "2026-12-22T12:01:00.000Z";

async function setup(t) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-22T12:00:00.000Z") });
  const f = await createTicketCommandDb(t, { marker: false });
  f.sqlite.exec(`
    INSERT INTO users(id,email,role,password_hash) VALUES
      (5,'editor@example.test','editor','fixture'),(6,'admin@example.test','admin','fixture'),
      (7,'super@example.test','super_admin','fixture');
    INSERT INTO organization_users(organization_id,user_id,access_level) VALUES
      (1,5,'editor'),(1,6,'viewer'),(2,3,'viewer')`);
  const grant = (user, section, org, expiry = null) => f.sqlite.prepare(
    "INSERT INTO user_permissions(user_id,organization_id,permission,expires_at) VALUES(?,?,?,?)"
  ).run(user, org, section + ".view", expiry);
  async function read(section, token, user = 3) {
    const fn = token ? revision : routes[section];
    const route = token ? "workspace-revision?section=" + section : section;
    const request = new Request("https://fixture.test/api/organizations/1/" + route, {
      headers: { cookie: f.sessionCookie(user) }
    });
    const start = f.statements.length;
    const response = await fn({ env: f.env, params: { id: "1" }, request });
    const calls = f.statements.slice(start);
    assert(calls.every(s => s.args.length < 100));
    return { code: response.status, data: await response.json(), count: calls.length };
  }
  return { f, grant, read };
}

// Change only the synthetic fixture. The route still runs its own SQL and its
// own authorization checks. Exercise expiry even after the SQL clock was read.
function atFinalRead(f, change) {
  const prepare = f.env.DB.prepare.bind(f.env.DB);
  let fired = false;
  f.env.DB.prepare = sql => {
    if (!fired && sql.includes("ou.access_level AS membership")) {
      fired = true;
      change();
    }
    return prepare(sql);
  };
  return () => assert(fired, "missing final management access query");
}

for (const section of Object.keys(routes)) {
  for (const token of [false, true]) {
    const label = section + (token ? " revision" : " GET");
    test(label + " rejects a grant expiring during the read", async t => {
      const { f, grant, read } = await setup(t);
      grant(3, section, 1, expires);
      const verify = atFinalRead(f, () => t.mock.timers.tick(60_000));
      const result = await read(section, token);
      verify();
      assert.equal(result.code, 403);
      assert.equal(result.data[section], undefined);
      assert.equal(result.data.revision, undefined);
    });

    test(label + " rejects a withdrawn grant even if another organization still grants it", async t => {
      const { f, grant, read } = await setup(t);
      grant(5, section, 1);
      grant(5, section, 2);
      const verify = atFinalRead(f, () =>
        f.sqlite.exec("UPDATE user_permissions SET active=0 WHERE user_id=5 AND organization_id=1"));
      const result = await read(section, token, 5);
      verify();
      assert.equal(result.code, 403);
    });

    test(label + " retains active explicit, global and native access", async t => {
      const { grant, read } = await setup(t);
      grant(3, section, 1, expires);
      grant(5, section, null);
      const counts = [];
      for (const id of [3, 5, 1, 6, 7]) {
        const result = await read(section, token, id);
        assert.equal(result.code, 200, label + ", user " + id);
        if (token && id === 3) assert.equal(result.data.expiresAt, expires);
        counts.push(result.count);
      }
      t.diagnostic(label + " queries (viewer/editor/owner/admin/super_admin): " + counts.join("/"));
    });
  }
}

test("team GET keeps a second independent valid grant after one expires", async t => {
  const { f, grant, read } = await setup(t);
  grant(3, "users", 1, expires);
  grant(3, "users", null);
  const verify = atFinalRead(f, () => t.mock.timers.tick(60_000));
  const result = await read("users", false);
  verify();
  assert.equal(result.code, 200);
  assert(result.data.users.length > 0);
});
