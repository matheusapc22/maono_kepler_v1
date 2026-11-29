import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { sha256Hex } from "../functions/_lib/auth.js";
import { onRequest as getRoadmap } from "../functions/api/organizations/[id]/roadmaps/[roadmapId].js";
import { onRequest as editTask } from "../functions/api/organizations/[id]/roadmaps/[roadmapId]/tasks/[taskId].js";
import { adminUsersFixture } from "./helpers/admin-users-sqlite.mjs";

async function fixture(t) {
  const { db, env } = await adminUsersFixture(t, { initialize: false });
  for (const file of ["schema.sql", "migrations/0011_roadmap_gantt.sql"]) {
    db.exec(readFileSync(new URL("../" + file, import.meta.url), "utf8"));
  }
  db.exec(`
    INSERT INTO organizations (id, name, slug, dropbox_root_path) VALUES
      (7401, 'Roadmap A', 'roadmap-a', '/roadmap-a'), (7402, 'Roadmap B', 'roadmap-b', '/roadmap-b');
    INSERT INTO users (id, email, role, password_hash) VALUES
      (71, 'a@example.test', 'owner', '-'), (72, 'b@example.test', 'owner', '-'), (73, 'c@example.test', 'viewer', '-');
    INSERT INTO organization_users (organization_id, user_id, access_level) VALUES
      (7401, 71, 'owner'), (7401, 72, 'owner'), (7401, 73, 'viewer');
    INSERT INTO organization_roadmaps (id, organization_id, name, start_date, end_date, created_by) VALUES
      (81, 7401, 'A', '2026-01-01', '2026-12-31', 71), (82, 7401, 'B', '2026-01-01', '2026-12-31', 71),
      (83, 7402, 'C', '2026-01-01', '2026-12-31', 71);
    INSERT INTO roadmap_phases (id, organization_id, roadmap_id, name, active) VALUES
      (91,7401,81,'Planejamento',1), (92,7401,81,'Revisão',1), (93,7401,81,'Inativa',0),
      (94,7401,82,'Outro roadmap',1), (95,7402,83,'Outra organização',1);
    INSERT INTO roadmap_tasks (id, organization_id, roadmap_id, phase_id, title, start_date, end_date, duration_days, progress, created_by)
      VALUES (101,7401,81,91,'Entrega','2026-03-28','2026-04-02',6,45,71);
  `);
  for (const actor of [71, 72, 73]) {
    db.prepare("INSERT INTO sessions (token_hash,user_id,active_organization_id,expires_at) VALUES (?,?,7401,?)")
      .run(await sha256Hex("roadmap-" + actor), actor, new Date(Date.now() + 3_600_000).toISOString());
  }
  const params = { id: "7401", roadmapId: "81", taskId: "101" };
  async function call(actor, payload) {
    const url = "https://roadmap.example.test/api/organizations/7401/roadmaps/81";
    const request = new Request(payload ? url + "/tasks/101" : url, {
      method: payload ? "PATCH" : "GET",
      headers: { Cookie: "maono_session=roadmap-" + actor, "Content-Type": "application/json" },
      body: payload && JSON.stringify(payload),
    });
    const response = await (payload ? editTask : getRoadmap)({ env, request, params });
    return { status: response.status, data: await response.json() };
  }
  async function load(actor = 71) {
    const { status, data } = await call(actor);
    assert.equal(status, 200, JSON.stringify(data));
    return data.tasks[0];
  }
  const events = () => db.prepare("SELECT actor_user_id, metadata FROM roadmap_events WHERE task_id=101 AND event_type='roadmap.task.updated' ORDER BY id").all();
  return { db, env, call, load, events };
}

test("PATCH and GET persist phase and both milestone transitions without losing dates or progress", async t => {
  const { call, load, events } = await fixture(t);
  const original = await load();
  async function save(version, patch) {
    const { status, data } = await call(71, { version, ...patch });
    assert.equal(status, 200, JSON.stringify(data));
    const reloaded = await load(72);
    assert.deepEqual(reloaded, data.task);
    assert.equal(reloaded.version, version + 1);
    assert.equal(reloaded.startDate, original.startDate);
    assert.equal(reloaded.endDate, original.endDate);
    assert.equal(reloaded.progress, original.progress);
    return reloaded;
  }
  const moved = await save(original.version, { phaseId: 92 });
  assert.equal(moved.phaseId, 92);
  assert.equal(moved.phaseName, "Revisão");
  const marked = await save(moved.version, { isMilestone: true });
  assert.equal(marked.isMilestone, true);
  assert.equal(marked.durationDays, 0);
  assert.equal(marked.phaseId, 92);
  const renamed = await save(marked.version, { title: "Marco revisado" });
  assert.equal(renamed.isMilestone, true);
  const unmarked = await save(renamed.version, { isMilestone: false });
  assert.equal(unmarked.isMilestone, false);
  assert.equal(unmarked.durationDays, 6);
  assert.equal(events().length, 4);
});

test("required, active and scoped phase validation and read-only permissions leave the task intact", async t => {
  const { call, load, events } = await fixture(t);
  const original = await load();
  for (const phaseId of [null, "", 0, 93, 94, 95, 999]) {
    const { status } = await call(71, { version: original.version, phaseId });
    assert.equal(status, 400, "phaseId " + phaseId);
  }
  assert.equal((await call(71, { version: original.version, isMilestone: "false" })).status, 400);
  assert.equal((await call(73, { version: original.version, isMilestone: true })).status, 403);
  assert.deepEqual(await load(), original);
  assert.equal(events().length, 0);
});

test("two sessions with the same snapshot yield one winner and no success event for the loser or retry", async t => {
  const { env, call, load, events } = await fixture(t);
  const [first, second] = await Promise.all([load(71), load(72)]);
  assert.deepEqual(first, second);
  // Make both handlers read the old row before either can write. A sequential stale request
  // alone would only exercise the early version check.
  const prepare = env.DB.prepare.bind(env.DB);
  const gate = Promise.withResolvers();
  let reads = 0;
  env.DB.prepare = sql => {
    const statement = prepare(sql);
    if (sql.includes("SELECT * FROM roadmap_tasks WHERE")) {
      const read = statement.first.bind(statement);
      statement.first = async () => {
        const row = await read();
        if (++reads === 2) gate.resolve();
        await gate.promise;
        return row;
      };
    }
    return statement;
  };
  const edits = [{ version: first.version, title: "A", phaseId: 92 }, { version: second.version, title: "B", isMilestone: true }];
  const replies = await Promise.all([call(71, edits[0]), call(72, edits[1])]);
  assert.equal(reads, 2);
  assert.deepEqual(replies.map(r => r.status).sort(), [200, 409]);
  const winner = replies.findIndex(r => r.status === 200), loser = 1 - winner;
  assert.equal(replies[loser].data.code, "VERSION_CONFLICT");
  assert.equal((await call(71 + loser, edits[loser])).status, 409);
  const saved = await load();
  assert.deepEqual(saved, replies[winner].data.task);
  assert.equal(saved.version, first.version + 1);
  assert.equal(saved.title, edits[winner].title);
  assert.equal(saved.phaseId, edits[winner].phaseId ?? first.phaseId);
  assert.equal(saved.isMilestone, edits[winner].isMilestone ?? first.isMilestone);
  assert.deepEqual(events().map(e => [e.actor_user_id, JSON.parse(e.metadata).beforeVersion]), [[71 + winner, first.version]]);
});

test("event insertion failure rolls back the task edit and version", async t => {
  const { db, call, load, events } = await fixture(t);
  const original = await load();
  db.exec("CREATE TRIGGER fail_event BEFORE INSERT ON roadmap_events BEGIN SELECT RAISE(ABORT, 'test event failure'); END");
  assert.equal((await call(71, { version: original.version, phaseId: 92, title: "Revisão" })).status, 500);
  assert.deepEqual(await load(), original);
  assert.equal(events().length, 0);
});
