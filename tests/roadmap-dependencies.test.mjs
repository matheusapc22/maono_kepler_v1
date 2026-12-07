import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { sha256Hex } from "../functions/_lib/auth.js";
import { onRequest as roadmap } from "../functions/api/organizations/[id]/roadmaps/[roadmapId].js";
import { onRequest as dependencies } from "../functions/api/organizations/[id]/roadmaps/[roadmapId]/tasks/[taskId]/dependencies.js";
import { onRequest as remove } from "../functions/api/organizations/[id]/roadmaps/[roadmapId]/tasks/[taskId]/dependencies/[dependencyId].js";
import { adminUsersFixture } from "./helpers/admin-users-sqlite.mjs";

async function fixture(t) {
  const { db, env } = await adminUsersFixture(t);
  db.exec(readFileSync(new URL("../migrations/0011_roadmap_gantt.sql", import.meta.url), "utf8"));
  db.exec(`UPDATE users SET role='owner' WHERE id=2;
    UPDATE organization_users SET access_level='viewer' WHERE user_id=3;
    DELETE FROM role_permissions WHERE role='viewer' AND permission LIKE 'roadmap.%' AND permission<>'roadmap.view';
    INSERT INTO organization_roadmaps(id,organization_id,name,start_date,end_date,created_by) VALUES
      (81,1,'QA A','2026-01-01','2026-12-31',1),(82,1,'QA B','2026-01-01','2026-12-31',1),(83,2,'QA C','2026-01-01','2026-12-31',1);
    INSERT INTO roadmap_phases(id,organization_id,roadmap_id,name) VALUES (91,1,81,'Inicial'),(92,1,82,'Outro plano'),(93,2,83,'Outra organização');`);
  for (let id = 101; id <= 117; id++) {
    const plan = id === 115 ? 82 : id === 116 ? 83 : 81;
    db.prepare(
      `INSERT INTO roadmap_tasks(id,organization_id,roadmap_id,phase_id,title,start_date,end_date,is_milestone,progress,version,created_by,archived_at)
      VALUES(?,?,?,?,?,'2026-03-01','2026-03-02',?,45,3,1,?)`,
    ).run(
      id,
      plan === 83 ? 2 : 1,
      plan,
      plan + 10,
      "Tarefa " + id,
      id === 112 ? 1 : 0,
      id === 117 ? "2026-03-03" : null,
    );
  }
  for (const actor of [2, 3]) {
    db.prepare(
      "INSERT INTO sessions(token_hash,user_id,active_organization_id,expires_at) VALUES(?,?,1,?)",
    ).run(await sha256Hex("deps-" + actor), actor, new Date(Date.now() + 3600000).toISOString());
  }
  async function call(method, task, argument, actor = "deps-2", roadmapId = 81, org = 1) {
    const path = "https://qa.invalid/api/organizations/" + org + "/roadmaps/" + roadmapId;
    const isBundle = !task;
    const url = isBundle
      ? path + (argument ?? "")
      : path + "/tasks/" + task + "/dependencies" + (method === "DELETE" ? "/" + argument : "");
    const request = new Request(url, {
      method,
      headers: { Cookie: "maono_session=" + actor, "Content-Type": "application/json" },
      ...(method === "POST" ? { body: JSON.stringify({ predecessorTaskId: argument }) } : {}),
    });
    const handler = isBundle ? roadmap : method === "DELETE" ? remove : dependencies;
    const response = await handler({
      env,
      request,
      params: {
        id: String(org),
        roadmapId: String(roadmapId),
        taskId: String(task),
        dependencyId: String(argument),
      },
    });
    return { status: response.status, body: await response.json() };
  }
  const tasks = () => db.prepare("SELECT * FROM roadmap_tasks ORDER BY id").all();
  const events = () =>
    db
      .prepare(
        "SELECT metadata FROM roadmap_events WHERE event_type='roadmap.dependency.changed' ORDER BY id",
      )
      .all()
      .map((e) => JSON.parse(e.metadata));
  return { db, env, call, tasks, events };
}

test("manager writes and view-only reads across filters and pages without changing any task", async (t) => {
  const { call, tasks, events } = await fixture(t);
  const original = tasks();
  const created = await call("POST", 101, 112);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const link = created.body.dependency;
  assert.equal(link.type, "finish_to_start");
  const all = (await call("GET", null)).body.tasks;
  assert.ok(all.findIndex((task) => task.id === 112) >= 10);
  assert.deepEqual(
    (await call("GET", null, "?search=Tarefa%20101")).body.tasks.map((t) => t.id),
    [101],
  );
  const list = await call("GET", 101, null, "deps-3");
  assert.equal(list.status, 200);
  const edge = list.body.links[0];
  assert.deepEqual(
    [edge.id, edge.predecessorTaskId, edge.predecessorTitle, edge.successorTaskId, edge.successorTitle],
    [link.id, 112, "Tarefa 112", 101, "Tarefa 101"],
  );
  assert.deepEqual((await call("GET", 112, null, "deps-3")).body.links, [edge]);
  assert.ok(!list.body.candidates.some((t) => [101, 115, 116, 117].includes(t.id)));
  assert.equal((await call("POST", 101, 111, "deps-3")).status, 403);
  assert.equal((await call("DELETE", 101, link.id, "deps-3")).status, 403);
  assert.equal((await call("DELETE", 102, link.id)).status, 404);
  assert.equal((await call("DELETE", 101, link.id, "deps-2", 82)).status, 404);
  assert.equal((await call("DELETE", 101, link.id)).status, 200);
  assert.deepEqual((await call("GET", 101)).body.links, []);
  assert.deepEqual((await call("GET", 112)).body.links, []);
  assert.deepEqual(tasks(), original);
  assert.deepEqual(
    events().map((e) => e.action),
    ["created", "deleted"],
  );
});

test("server refuses self, duplicate, foreign, archived, direct and indirect cyclic pairs", async (t) => {
  const { db, call, tasks, events } = await fixture(t);
  const before = tasks();
  for (const [s, p] of [
    [101, 115],
    [101, 116],
    [101, 117],
    [115, 101],
    [116, 101],
    [117, 101],
  ]) {
    assert.equal((await call("POST", s, p)).status, 404);
  }
  for (const foreign of [115, 116, 117]) assert.equal((await call("GET", foreign)).status, 404);
  assert.equal((await call("POST", 101, 101)).body.code, "DEPENDENCY_CYCLE");
  assert.equal((await call("POST", 102, 101)).status, 201);
  assert.equal((await call("POST", 102, 101)).body.code, "DEPENDENCY_EXISTS");
  assert.equal((await call("POST", 101, 102)).body.code, "DEPENDENCY_CYCLE");
  assert.equal((await call("POST", 103, 102)).status, 201);
  assert.equal((await call("POST", 101, 103)).body.code, "DEPENDENCY_CYCLE");
  assert.equal(events().length, 2);
  assert.deepEqual(tasks(), before);
  db.prepare("UPDATE roadmap_tasks SET archived_at='2026-03-01' WHERE id=101").run();
  const historical = (await call("GET", 102)).body.links.find((e) => e.predecessorTaskId === 101);
  assert.equal(historical.predecessorTitle, "Tarefa arquivada");
});

test("opposite, duplicate and repeated delete requests serialize with one success event per mutation", async (t) => {
  const { env, call, tasks, events } = await fixture(t);
  const original = tasks();
  const batch = env.DB.batch.bind(env.DB);
  async function together(a, b) {
    const barrier = Promise.withResolvers();
    const timeout = setTimeout(
      () => barrier.reject(new Error("Both writes must reach the transaction")),
      3000,
    );
    let arrived = 0;
    env.DB.batch = async (statements) => {
      if (++arrived === 2) barrier.resolve();
      await barrier.promise;
      return batch(statements);
    };
    try {
      return await Promise.all([a(), b()]);
    } finally {
      env.DB.batch = batch;
      clearTimeout(timeout);
    }
  }
  const opposite = await together(
    () => call("POST", 102, 101),
    () => call("POST", 101, 102, "synthetic-admin"),
  );
  assert.deepEqual(opposite.map((r) => r.status).sort(), [201, 400]);
  assert.equal(opposite.find((r) => r.status === 400).body.code, "DEPENDENCY_CYCLE");
  const winner = opposite.find((r) => r.status === 201).body.dependency;
  const removed = await together(
    () => call("DELETE", winner.successorTaskId, winner.id),
    () => call("DELETE", winner.successorTaskId, winner.id, "synthetic-admin"),
  );
  assert.deepEqual(removed.map((r) => r.status).sort(), [200, 404]);
  const dup = await together(
    () => call("POST", 102, 101),
    () => call("POST", 102, 101, "synthetic-admin"),
  );
  assert.deepEqual(dup.map((r) => r.status).sort(), [201, 409]);
  assert.deepEqual(
    events().map((e) => e.action),
    ["created", "deleted", "created"],
  );
  assert.deepEqual(tasks(), original);
});

test("event failure rolls back both insert and delete", async (t) => {
  const { db, call, tasks, events } = await fixture(t);
  const before = tasks();
  const id = (await call("POST", 102, 101)).body.dependency.id;
  db.exec(
    "CREATE TRIGGER fail_event BEFORE INSERT ON roadmap_events BEGIN SELECT RAISE(ABORT,'test rollback'); END",
  );
  assert.equal((await call("POST", 103, 102)).status, 500);
  assert.equal((await call("DELETE", 102, id)).status, 500);
  assert.deepEqual(
    (await call("GET", 102)).body.links.map((e) => e.id),
    [id],
  );
  assert.deepEqual((await call("GET", 103)).body.links, []);
  assert.equal(events().length, 1);
  assert.deepEqual(tasks(), before);
});
