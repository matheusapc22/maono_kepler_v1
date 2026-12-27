import test from "node:test";
import assert from "node:assert/strict";
import { insertEvent, values } from "./helpers/project-trash-contract.mjs";
import { local } from "./helpers/project-trash-write-fixture.mjs";
import { request, parse } from "./helpers/durable-project-http.mjs";
import { onRequest as preview } from "../functions/api/admin/projects/[id]/permanent-deletion/preview.js";
import { onRequest as start } from "../functions/api/admin/projects/[id]/permanent-deletion.js";
import { onRequest as resume } from "../functions/api/admin/projects/[id]/permanent-deletion/resume.js";
import { onRequest as status } from "../functions/api/admin/projects/[id]/permanent-deletion/status.js";

test("RF-12 • authorized deletion reconciles a lost provider receipt without repeating the write", async t => {
  let writes = 0, loseReceipt = true;
  const { f, id, transition } = await local(t, {
    beforeProvider({ op, args, objects }) {
      const entries = [...objects.values()].map(({ metadata }) => ({ ...metadata, has_explicit_shared_members: false }));
      if (op === "list_folder") return Response.json({ entries, has_more: false, cursor: "last" });
      const file = entries.find(row => row.id === args.path || row.path_lower === args.path);
      if (op === "get_metadata" && file) return Response.json(file);
      if (op === "delete_v2") {
        assert.equal(args.path, file.id);
        assert.equal(args.parent_rev, file.rev);
        writes++;
        objects.delete(file.path_display);
        return Response.json({ metadata: file });
      }
    },
    beforeSql({ sql, args }) {
      if (loseReceipt && sql.includes("UPDATE project_deletion_items") && args[0] === "REMOVED") {
        loseReceipt = false;
        throw new Error("synthetic interruption");
      }
    },
  });
  const call = (handler, input, key = crypto.randomUUID(), userId = 3) =>
    handler({ env: f.env, params: { id: String(id) },
      request: request(f, "/api/admin/projects/" + id + "/permanent-deletion", {
        userId, method: input ? "POST" : "GET", body: JSON.stringify(input),
        headers: input ? { "Content-Type": "application/json", "X-Maono-Management": "1",
          "Idempotency-Key": key, Origin: "http://offline.invalid" } : {},
      }) }).then(parse);
  assert.equal((await call(preview)).status, 404);
  f.env.PROJECT_DELETION_PREVIEW_V1 = "true";
  assert.equal((await call(preview)).status, 409);
  transition(1);
  assert.equal((await call(preview, undefined, undefined, 1)).status, 403);
  // A known shared document must survive even when stored alongside the map.
  const root = f.project().dropbox_root_path;
  const sharedPath = root + "/shared.json";
  f.objects.set(sharedPath, { metadata: { ".tag": "file", id: "id:shared", rev: "rev-shared",
    size: 12, path_display: sharedPath, path_lower: sharedPath.toLowerCase() } });
  f.db.prepare(`INSERT INTO organization_files(organization_id,name,file_name,dropbox_path,dropbox_file_id)
    VALUES(1,'Document','shared.json',?,'id:shared')`).run(sharedPath);
  f.db.prepare(insertEvent).run(...values(1, { actor: 3, project: 81, org: 1 }));
  f.db.prepare(`INSERT INTO project_change_requests
    (id,organization_id,project_id,requested_by_user_id,base_revision,reason,idempotency_key,submission_hash)
    VALUES('rf12-example',1,?,1,1,'synthetic only','rf12-example-001','example')`).run(81);
  const blocked = await parse(await preview({ env: f.env, params: { id: "81" },
    request: request(f, "/api/admin/projects/81/permanent-deletion/preview", { userId: 3 }) }));
  assert.ok(blocked.data.blockers.includes("CHANGE_HISTORY"));
  f.db.exec(`INSERT INTO projects(id,organization_id,name,slug,dropbox_root_path,active)
    VALUES(83,1,'History','history','/offline/a/history',1);
    INSERT INTO audit_logs(user_id,project_id,action) VALUES(3,83,'ticket.example');`);
  f.db.prepare(insertEvent).run(...values(1, { actor: 3, project: 83, org: 1 }));
  const legacy = await parse(await preview({ env: f.env, params: { id: "83" },
    request: request(f, "/api/admin/projects/83/permanent-deletion/preview", { userId: 3 }) }));
  assert.ok(legacy.data.blockers.includes("CHANGE_HISTORY"));
  const first = await call(preview);
  assert.equal(first.status, 200);
  assert.deepEqual(first.data.blockers, []);
  assert.equal(first.data.exclusive, 1);
  assert.equal(first.data.shared, 1);
  assert.equal(JSON.stringify(first.data).includes("/offline/"), false);
  const body = { organizationId: 1, confirmationName: first.data.name, expectedTrashVersion: 1,
    inventoryHash: first.data.inventoryHash, acknowledgeIrreversible: true };
  const key = crypto.randomUUID();
  assert.equal((await call(start, body, key)).status, 404);
  f.env.PROJECT_PERMANENT_DELETION_V1 = "true";
  assert.equal((await call(start, { ...body, confirmationName: body.confirmationName + " " })).status, 409);
  f.db.prepare("INSERT INTO audit_logs(user_id,project_id,action) VALUES(3,?,'review')").run(id);
  assert.equal((await call(start, body, key)).status, 409);
  assert.equal(writes, 0);
  const links = f.db.prepare("SELECT count(*) n FROM audit_logs WHERE project_id=?").get(id).n;
  assert.ok(links > 0);
  body.inventoryHash = (await call(preview)).data.inventoryHash;
  assert.equal((await call(start, body, key)).status, 503);
  const paused = (await call(status)).data;
  assert.equal(paused.status, "PAUSED");
  assert.equal(writes, 1);
  assert.throws(() => transition(2), /PROJECT_DELETION_LOCKED/);
  assert.equal((await call(start, body, key)).data.operationId, paused.operationId);
  assert.throws(() => f.db.prepare("INSERT INTO audit_logs(user_id,project_id,action) VALUES(3,?,'ticket.example')")
    .run(id), /PROJECT_DELETION_LOCKED/);
  assert.ok(f.db.prepare("DELETE FROM user_projects WHERE project_id=?").run(id).changes);
  f.db.prepare("INSERT INTO audit_logs(user_id,project_id,action) VALUES(3,?,'admin.access.delete')").run(id);
  const result = await call(resume, { organizationId: 1, operationId: paused.operationId });
  assert.equal(result.data.status, "COMPLETED");
  assert.equal(result.data.removed, 1);
  assert.equal((await call(start, body, key)).data.status, "COMPLETED");
  assert.equal(writes, 1);
  assert.equal(f.db.prepare("SELECT count(*) n FROM projects WHERE id=?").get(id).n, 0);
  assert.equal(f.db.prepare("SELECT count(*) n FROM projects WHERE id IN (81,82)").get().n, 2);
  assert.equal(f.db.prepare("SELECT count(*) n FROM project_deletion_audit_links").get().n, links + 1);
  assert.equal(f.db.prepare("SELECT count(*) n FROM project_trash_events WHERE project_id=?").get(id).n, 1);
  assert.equal(f.objects.size, 1);
  assert.ok(f.objects.has(sharedPath));
  assert.deepEqual(f.db.prepare("PRAGMA foreign_key_check").all(), []);
});
