import test from "node:test";
import assert from "node:assert/strict";
import { ACTORS, WINDOW, grant, integratedDb, seedTicket } from "./helpers/ticket-integrated-db.mjs";
import { ticketExportRoute } from "../functions/_lib/ticket-export-http.js";
import { ticketCaseRoute } from "../functions/_lib/ticket-case-http.js";
import { ticketKnowledgeRoute } from "../functions/_lib/ticket-knowledge-http.js";
import { onRequest as detail } from "../functions/api/organizations/[id]/tickets/[ticketId].js";
import { onRequest as messages } from "../functions/api/organizations/[id]/tickets/[ticketId]/messages.js";
import { onRequest as attachments } from "../functions/api/organizations/[id]/tickets/[ticketId]/attachments.js";
import { onRequest as download } from "../functions/api/organizations/[id]/tickets/[ticketId]/attachments/[attachmentId]/download.js";
import { onRequest as changes } from "../functions/api/organizations/[id]/tickets/[ticketId]/changes.js";
import { onRequest as sla } from "../functions/api/organizations/[id]/tickets/[ticketId]/sla.js";
import { onRequest as policies } from "../functions/api/organizations/[id]/tickets/sla-policies.js";
import { onRequest as metrics } from "../functions/api/organizations/[id]/tickets/metrics.js";
import { onRequest as feedback } from "../functions/api/organizations/[id]/ticket-feedback/instrument.js";
import { onRequest as operations } from "../functions/api/organizations/[id]/ticket-notifications/operations.js";

// In-memory SQLite and an actual session cookie. No server or external storage.
function session(f, actor) {
  const cookie = f.sessionCookie(actor.id);
  return (handler, params = {}, body, query = {}) => handler({
    env: f.env,
    params: { id: "1", ...params },
    request: new Request("https://local.test/?" + new URLSearchParams(query), {
      method: body === undefined ? "GET" : "POST",
      headers: { cookie, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
}

test("global super_admin access includes organizational tickets, never a private ticket without an ACL", async (t) => {
  // CC-01 and CC-17 preserve global administration and private object checks.
  const f = await integratedDb(t);
  const admin = session(f, ACTORS.superadmin); // Session selected organization 1.
  assert.equal(f.rows("organization_users").some(
    row => row.user_id === ACTORS.superadmin.id && row.organization_id === 2,
  ), false);
  seedTicket(f, { id: 201, org: 2, author: 4 });
  seedTicket(f, { id: 202, org: 2, author: 4, visibility: "private" });
  for (const route of [detail, messages, attachments]) {
    assert.equal((await admin(route, { id: "2", ticketId: "201" })).status, 200);
  }
  for (const route of [detail, messages, attachments, download]) {
    const response = await admin(route, { id: "2", ticketId: "202", attachmentId: "23" });
    assert.equal(response.status, 404);
    // The ticket must be denied before attachment metadata or storage is queried.
    assert.equal((await response.json()).code, "TICKET_NOT_FOUND");
  }
});

test("ticket export grants cannot replace current membership or ticket.view on any action", async (t) => {
  const f = await integratedDb(t);
  const call = session(f, ACTORS.editor);
  const collection = ticketExportRoute();
  assert.equal((await call(collection)).status, 200);
  const created = await call(collection, {}, { ...WINDOW, idempotencyKey: crypto.randomUUID() });
  assert.equal(created.status, 202);
  const params = { exportId: (await created.json()).job.id };
  assert.equal((await call(ticketExportRoute("detail"), params)).status, 200);

  async function denied() {
    for (const [action, body] of [
      ["collection"], ["collection", {}], ["detail"], ["download"], ["retry", {}], ["cancel", {}],
    ]) {
      const response = await call(ticketExportRoute(action), params, body);
      assert.equal(response.status, 403, action);
    }
    assert.equal(f.rows("ticket_export_jobs").length, 1);
    assert.equal(f.rows("ticket_export_jobs")[0].state, "queued");
  }
  f.sqlite.exec("INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES(5,1,'ticket.view')");
  await denied();
  f.sqlite.exec("DELETE FROM user_permission_denials WHERE user_id=5");
  assert.equal((await call(collection)).status, 200);
  f.sqlite.exec("DELETE FROM organization_users WHERE user_id=5 AND organization_id=1");
  await denied();
});

test("SLA, changes and metrics respect the ticket organization, private ACL and read-only grants", async (t) => {
  const f = await integratedDb(t);
  f.env.MAONO_TICKET_CHANGES_ENABLED = "true";
  seedTicket(f, { id: 101 });
  seedTicket(f, { id: 102, visibility: "private" });
  seedTicket(f, { id: 103, org: 2, author: 4 });
  const owner = session(f, ACTORS.owner);
  const count = async () => {
    const res = await owner(metrics, {}, undefined, WINDOW);
    assert.equal(res.status, 200);
    return (await res.json()).authorizedTickets;
  };
  assert.equal(await count(), 1);
  for (const route of [sla, changes]) {
    assert.equal((await owner(route, { ticketId: "101" })).status, 200);
    for (const ticketId of ["102", "103"]) {
      assert.equal((await owner(route, { ticketId })).status, 404);
      assert.equal((await owner(route, { ticketId }, {})).status, 404);
    }
  }
  grant(f, 102, ACTORS.owner.id);
  assert.equal(await count(), 2);
  for (const route of [sla, changes]) {
    assert.equal((await owner(route, { ticketId: "102" })).status, 200);
    assert.equal((await owner(route, { ticketId: "102" }, {})).status, 404);
  }
  assert.equal(f.rows("ticket_sla_assignments").length, 0);
  assert.equal(f.rows("ticket_change_links").length, 0);
});

test("management settings and notification operations enforce distinct permissions", async (t) => {
  const f = await integratedDb(t);
  f.env.MAONO_TICKET_FEEDBACK_ENABLED = "true";
  f.env.MAONO_TICKET_FEEDBACK_ORGANIZATION_IDS = "1";
  const owner = session(f, ACTORS.owner);
  const viewer = session(f, ACTORS.viewer);
  for (const route of [policies, feedback]) {
    assert.equal((await owner(route)).status, 200);
    assert.equal((await viewer(route)).status, 403);
    assert.equal((await viewer(route, {}, {})).status, 403);
  }
  assert.equal((await owner(operations)).status, 403);
  assert.equal((await owner(operations, {}, { outboxId: "fictional" })).status, 403);
  assert.equal((await session(f, ACTORS.superadmin)(operations)).status, 200);
});

test("private cases and unpublished knowledge drafts are restricted to the designated users", async (t) => {
  const f = await integratedDb(t);
  Object.assign(f.env, {
    MAONO_TICKET_CASES_ENABLED: "true", MAONO_TICKET_CASE_ORGANIZATION_IDS: "1",
    MAONO_TICKET_KNOWLEDGE_ENABLED: "true", MAONO_TICKET_KNOWLEDGE_ORGANIZATION_IDS: "1",
  });
  const owner = session(f, ACTORS.owner);
  const peer = session(f, ACTORS.peer);
  const viewer = session(f, ACTORS.viewer);
  const create = () => ({ action: "create", title: "Exemplo", idempotencyKey: crypto.randomUUID() });
  const incident = await owner(ticketCaseRoute(), {}, { ...create(), kind: "incident", visibility: "private" });
  assert.equal(incident.status, 200);
  const caseParams = { caseId: (await incident.json()).id };
  assert.equal((await owner(ticketCaseRoute("detail"), caseParams)).status, 200);
  assert.equal((await peer(ticketCaseRoute("detail"), caseParams)).status, 404);
  const draft = await owner(ticketKnowledgeRoute(), {}, { ...create(), body: "Rascunho", reviewerId: ACTORS.peer.id });
  assert.equal(draft.status, 200);
  const articleParams = { articleId: (await draft.json()).id };
  assert.equal((await peer(ticketKnowledgeRoute("detail"), articleParams)).status, 200);
  assert.equal((await viewer(ticketKnowledgeRoute("detail"), articleParams)).status, 404);
  assert.equal((await viewer(ticketKnowledgeRoute(), {}, create())).status, 403);
});
