import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { sha256Hex } from "../functions/_lib/auth.js";
import { onRequest } from "../functions/api/organizations/[id]/roadmaps/[roadmapId]/phases.js";
import { adminUsersFixture } from "./helpers/admin-users-sqlite.mjs";

async function setup(t) {
  const { db, env } = await adminUsersFixture(t);
  db.exec(readFileSync(new URL("../migrations/0011_roadmap_gantt.sql", import.meta.url), "utf8"));
  db.exec(`UPDATE users SET role='owner' WHERE id=2;
    UPDATE organization_users SET access_level='viewer' WHERE user_id=3;
    INSERT INTO organization_roadmaps(id,organization_id,name,start_date,end_date,created_by) VALUES
    (81,1,'QA','2026-01-01','2026-12-31',1),(82,1,'Outro','2026-01-01','2026-12-31',1);
    INSERT INTO roadmap_phases(id,organization_id,roadmap_id,name) VALUES
    (90,1,81,'Planejamento'),(91,1,81,'Legado'),(92,1,81,' LEGADO '),(93,1,82,'Análise');
    INSERT INTO roadmap_tasks(organization_id,roadmap_id,phase_id,title,start_date,end_date,progress,created_by)
    VALUES(1,81,90,'Teste','2026-05-01','2026-05-02',45,2);`);
  for (const actor of [2, 3]) {
    db.prepare(
      "INSERT INTO sessions(token_hash,user_id,active_organization_id,expires_at) VALUES(?,?,1,?)",
    ).run(await sha256Hex("phase-" + actor), actor, new Date(Date.now() + 3600000).toISOString());
  }
  async function post(actor, name, roadmapId = 81) {
    const request = new Request(
      "https://qa.invalid/api/organizations/1/roadmaps/" + roadmapId + "/phases",
      {
        method: "POST",
        headers: { Cookie: "maono_session=" + actor, "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      },
    );
    const response = await onRequest({
      env,
      request,
      params: { id: "1", roadmapId: String(roadmapId) },
    });
    return { status: response.status, body: await response.json() };
  }
  return { db, env, post };
}

test("phase creation serializes Portuguese-equivalent names without touching existing phases or tasks", async (t) => {
  const { db, env, post } = await setup(t);
  const tasks = () => db.prepare("SELECT * FROM roadmap_tasks ORDER BY id").all();
  const before = tasks();
  const list = () => db.prepare("SELECT id,name FROM roadmap_phases WHERE id<=93 ORDER BY id").all();
  const legacy = list();
  const batch = env.DB.batch.bind(env.DB);
  const barrier = Promise.withResolvers();
  let calls = 0;
  const deadline = setTimeout(
    () => barrier.reject(new Error("Concurrent requests did not reach the write")),
    3000,
  );
  t.after(() => clearTimeout(deadline));
  env.DB.batch = async (statements) => {
    if (++calls === 2) barrier.resolve();
    await barrier.promise;
    return batch(statements);
  };
  const replies = await Promise.all([
    post("phase-2", " Validação   QA "),
    post("synthetic-admin", "VALIDAC\u0327A\u0303O\u00a0qa"),
  ]);
  assert.deepEqual(replies.map((r) => r.status).sort(), [201, 409]);
  const created = replies.find((r) => r.status === 201).body.phase;
  assert.equal(replies.find((r) => r.status === 409).body.code, "PHASE_NAME_EXISTS");
  const events = db.prepare("SELECT metadata FROM roadmap_events").all();
  assert.deepEqual(
    events.map((e) => JSON.parse(e.metadata)),
    [{ phaseCreated: created.id }],
  );
  assert.equal((await post("phase-2", "validação qa")).status, 409);
  assert.equal((await post("phase-2", "legado")).status, 409);
  assert.equal((await post("phase-2", "Validacao QA")).status, 201);
  assert.equal((await post("phase-2", "Análise")).status, 201);
  assert.equal((await post("phase-3", "Somente leitura")).status, 403);
  assert.deepEqual(tasks(), before);
  assert.deepEqual(list(), legacy);
});

test("phase and success event roll back together", async (t) => {
  const { db, post } = await setup(t);
  db.exec(
    "CREATE TRIGGER fail_phase_event BEFORE INSERT ON roadmap_events BEGIN SELECT RAISE(ABORT,'fixture'); END",
  );
  assert.equal((await post("phase-2", "Piloto")).status, 500);
  assert.equal(db.prepare("SELECT count(*) AS n FROM roadmap_phases WHERE name='Piloto'").get().n, 0);
});
