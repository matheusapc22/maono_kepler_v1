import test from "node:test";
import assert from "node:assert/strict";
import { local } from "./helpers/project-trash-write-fixture.mjs";
import { request, parse } from "./helpers/durable-project-http.mjs";
import { onRequest as list } from "../functions/api/admin/projects/trash.js";
import { onRequest as trash } from "../functions/api/admin/projects/[id]/trash.js";
import { onRequest as restore } from "../functions/api/admin/projects/[id]/restore.js";
import { onRequest as confirmTrash } from "../functions/api/admin/projects/[id]/trash/confirmation.js";
import { onRequest as confirmRestore } from "../functions/api/admin/projects/[id]/restore/confirmation.js";

test("RF-04/05 • scoped, idempotent transitions preserve quota, revisions, grants and files", async t => {
  let simulate = "";
  const { f, id } = await local(t, {
    afterSql({ sql }) {
      if (simulate === "timeout" && /INSERT INTO project_trash_events/.test(sql)) {
        simulate = "";
        throw new Error("synthetic lost reply");
      }
    },
    beforeProvider({ db }) {
      if (simulate === "missing") return new Response("path/not_found", { status: 409 });
      if (simulate === "revoke") db.exec("UPDATE users SET role='admin' WHERE id=3");
    },
  });
  const tables = ["projects", "project_config_revisions", "user_projects", "favorite_projects",
    "organization_files", "organization_resource_reservations"];
  const snapshot = () => tables.map(name => f.db.prepare("SELECT * FROM " + name).all());
  const before = snapshot();
  const files = structuredClone(f.objects);
  const call = async (handler, { project = id, userId = 3, input, key, origin = "http://offline.invalid" } = {}) =>
    parse(await handler({
      env: f.env, params: { id: String(project) },
      request: request(f, "/api/admin/projects/" + project, {
        userId, method: input ? "POST" : "GET", body: JSON.stringify(input),
        headers: input ? { "Content-Type": "application/json", "X-Maono-Management": "1",
          "Idempotency-Key": key, Origin: origin } : {},
      }),
    }));
  assert.equal((await call(list)).status, 404);
  Object.assign(f.env, { PROJECT_TRASH_MOVE_V1: "true", PROJECT_TRASH_RESTORE_V1: "true" });
  assert.equal((await call(confirmTrash, { userId: 1 })).status, 403);
  assert.equal((await call(confirmTrash, { project: 82 })).status, 404);
  const { data, headers } = await call(confirmTrash);
  assert.equal(headers.get("Cache-Control"), "private, no-store");
  assert.deepEqual(data, { projectId: id, name: f.project().name, organizationId: 1, organizationName: "Offline A",
    metadataVersion: f.project().metadata_version, trashVersion: 0, configRevision: 1 });
  const input = { organizationId: 1, confirmationName: data.name, expectedTrashVersion: 0,
    expectedMetadataVersion: data.metadataVersion, expectedConfigRevision: 1, reasonCode: "USER_REQUEST" };
  const move = { key: crypto.randomUUID(), input };
  assert.equal((await call(trash, { ...move, origin: "https://other.invalid" })).status, 403);
  assert.equal((await call(trash, { ...move, input: { ...input, extra: "x" } })).status, 400);
  assert.equal((await call(trash, { ...move, input: { ...input, confirmationName: data.name + " " } })).status, 409);
  simulate = "timeout";
  const moved = await call(trash, move);
  assert.equal(moved.status, 200);
  assert.equal(moved.data.version, 1);
  assert.equal(moved.data.eventType, "TRASHED");
  assert.equal((await call(confirmRestore)).data.trashVersion, 1);
  assert.deepEqual((await call(list)).data.projects.map(p => p.projectId), [id]);
  assert.equal((await call(trash, { ...move, input: { ...input, expectedMetadataVersion: 9 } })).status, 409);
  const recover = { key: crypto.randomUUID(), input: { ...input, expectedTrashVersion: 1, reasonCode: "USER_RECOVERY" } };
  simulate = "missing";
  assert.equal((await call(restore, recover)).status, 409);
  simulate = "revoke";
  assert.equal((await call(restore, recover)).status, 403);
  assert.equal((await call(trash, move)).status, 403);
  simulate = "";
  f.db.exec("UPDATE users SET role='super_admin' WHERE id=3");
  const restored = await call(restore, recover);
  assert.equal(restored.data.eventType, "RESTORED");
  assert.equal(restored.data.version, 2);
  assert.deepEqual((await call(trash, move)).data, moved.data);
  assert.equal((await call(trash, { ...move, key: crypto.randomUUID() })).status, 409);
  assert.deepEqual((await call(list)).data.projects, []);
  assert.deepEqual(snapshot(), before);
  assert.deepEqual(f.objects, files);
  assert.deepEqual(f.db.prepare("PRAGMA foreign_key_check").all(), []);
});
