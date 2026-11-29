import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { hashPassword } from "../../functions/_lib/auth.js";
import { createTicketCommandDb } from "./ticket-command-db.mjs";
import { providerHarness } from "./ticket-upload-provider.mjs";
import { onRequest as login } from "../../functions/api/auth/login.js";
import { onRequest as logout } from "../../functions/api/auth/logout.js";
import { onRequest as selectOrg } from "../../functions/api/session/active-organization.js";

// Keep stored bytes per path and real upload cursors independent across the two organizations.
function memoryDropbox() {
  const sessions = new Map();
  const objects = new Map();
  let reads = 0;
  let commits = 0;
  async function fetch(url, init = {}) {
    const { origin, pathname } = new URL(url);
    assert.ok(["https://api.dropboxapi.com", "https://content.dropboxapi.com"].includes(origin));
    const arg = JSON.parse(new Headers(init.headers).get("Dropbox-API-Arg") || "{}");
    if (pathname === "/oauth2/token" || pathname === "/2/files/create_folder_v2") {
      return providerHarness().fetch(url, init);
    }
    if (pathname === "/2/files/upload_session/start") {
      const id = randomUUID();
      const provider = providerHarness();
      provider.session.id = id;
      sessions.set(id, provider);
      return provider.fetch(url, init);
    }
    if (pathname === "/2/files/upload_session/append_v2" || pathname === "/2/files/upload_session/finish") {
      const provider = sessions.get(arg.cursor.session_id);
      assert.ok(provider, "session must have been started");
      const response = await provider.fetch(url, init);
      if (arg.commit && response.ok) {
        const path = arg.commit.path;
        assert.ok(!objects.has(path), "a second Dropbox commit at the same path is a duplicate");
        objects.set(path, { bytes: Buffer.concat(provider.session.bytes), metadata: provider.session.committed });
        commits++;
      }
      return response;
    }
    const path = arg.path ?? JSON.parse(init.body || "{}").path;
    const object = objects.get(path);
    if (pathname === "/2/files/get_metadata" || pathname === "/2/files/delete_v2" || pathname === "/2/files/download") {
      if (!object) return Response.json({ error_summary: "path/not_found/.." }, { status: 409 });
      if (pathname.endsWith("/download")) {
        reads++;
        return new Response(object.bytes, { headers: { "content-type": "application/octet-stream" } });
      }
      if (pathname.endsWith("/delete_v2")) {
        objects.delete(path);
        return Response.json({ metadata: object.metadata });
      }
      return Response.json(object.metadata);
    }
    throw new Error("Unexpected Dropbox operation " + pathname);
  }
  return { fetch, objects, get reads() { return reads; }, get commits() { return commits; } };
}

export async function isolatedFixture(t) {
  const db = await createTicketCommandDb(t);
  for (const name of ["0027_ticket_selective_access", "0028_ticket_conversations", "0029_ticket_attachment_upload_sessions"]) {
    db.sqlite.exec(readFileSync(new URL("../../migrations/" + name + ".sql", import.meta.url), "utf8"));
  }
  db.sqlite.exec(`
    INSERT INTO organizations (id,name,slug,dropbox_root_path,storage_status)
      VALUES (9,'Maono Preview QA','maono-preview-qa','/projects/maono-preview-qa','READY');
    INSERT INTO organization_users (organization_id,user_id,access_level) VALUES (9,1,'owner'),(9,3,'viewer');
    UPDATE organizations SET storage_status='READY' WHERE id=2;
    UPDATE users SET role='super_admin' WHERE id=1;
    INSERT OR IGNORE INTO role_permissions(role,permission,scope_type,active) VALUES
      ('viewer','ticket.create','organization',1),('viewer','ticket.view','organization',1),('viewer','ticket.comment','organization',1);
  `);
  await db.ready(9);
  Object.assign(db.env, {
    MAONO_TICKET_SELECTIVE_ACCESS_ENABLED: "true", MAONO_TICKET_CONVERSATIONS_ENABLED: "true",
    MAONO_TICKET_RESUMABLE_UPLOADS_ENABLED: "true", MAONO_TICKET_COLLABORATION_ORGANIZATION_IDS: "9",
    DROPBOX_APP_KEY: "fixture", DROPBOX_APP_SECRET: "fixture", DROPBOX_REFRESH_TOKEN: "fixture",
  });
  const store = memoryDropbox();
  t.mock.method(globalThis, "fetch", store.fetch);
  const password = randomUUID();
  db.sqlite.prepare("UPDATE users SET password_hash=? WHERE id IN (1,3,4)").run(await hashPassword(password));
  async function signIn(email, org) {
    const res = await call(login, "POST", {}, {}, { json: { email, password } });
    const session = await json(res, 200);
    assert.equal(session.authenticated, true);
    const cookie = res.headers.get("set-cookie").split(";")[0];
    const actor = { cookie, org };
    await json(await call(selectOrg, "PUT", actor, {}, { json: { organizationId: org } }), 200);
    return actor;
  }
  function call(handler, method, actor, params, { json: body, bytes, headers = {} } = {}) {
    const requestHeaders = new Headers(headers);
    if (actor.cookie) requestHeaders.set("Cookie", actor.cookie);
    if (body !== undefined) requestHeaders.set("Content-Type", "application/json");
    if (bytes) requestHeaders.set("Content-Type", "application/octet-stream");
    const request = new Request("https://a04.invalid/", {
      method, headers: requestHeaders, body: bytes ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
    return handler({ request, params: { id: String(actor.org), ...params }, env: db.env });
  }
  async function signOut(actor) {
    assert.equal((await json(await call(logout, "POST", actor, {}), 200)).authenticated, false);
  }
  return { db, store, call, signIn, signOut };
}

export async function json(response, status) {
  const result = await response.json();
  assert.equal(response.status, status, JSON.stringify(result));
  return result;
}
