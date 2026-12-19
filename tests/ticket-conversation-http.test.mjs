import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { executeTicketCreate } from "../functions/_lib/ticket-commands.js";
import { replaceTicketAccessConfiguration } from "../functions/_lib/ticket-access.js";
import { onRequestGet as ticketDetail } from "../functions/api/organizations/[id]/tickets/[ticketId].js";
import { onRequestGet as ticketList } from "../functions/api/organizations/[id]/tickets.js";
import { onRequestGet as messageList, onRequestPost as messageCreate } from "../functions/api/organizations/[id]/tickets/[ticketId]/messages.js";
import { onRequestPost as draftCreate } from "../functions/api/organizations/[id]/tickets/[ticketId]/drafts.js";
import { onRequest as draftItem, onRequestGet as draftGet, onRequestPatch as draftPatch } from "../functions/api/organizations/[id]/tickets/[ticketId]/drafts/[draftId].js";
import { onRequestPatch as messagePatch } from "../functions/api/organizations/[id]/tickets/[ticketId]/messages/[messageId].js";
import { onRequestGet as revisions } from "../functions/api/organizations/[id]/tickets/[ticketId]/messages/[messageId]/revisions.js";
import { onRequestGet as attachments } from "../functions/api/organizations/[id]/tickets/[ticketId]/attachments.js";
import { onRequestDelete as deleteAttachment } from "../functions/api/organizations/[id]/tickets/[ticketId]/attachments/[attachmentId].js";
import { onRequestGet as download } from "../functions/api/organizations/[id]/tickets/[ticketId]/attachments/[attachmentId]/download.js";
import { createTicketCommandDb, COMMAND_ACTORS } from "./helpers/ticket-command-db.mjs";

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const { owner } = COMMAND_ACTORS;

function markCommandReady(db) {
  db.sqlite.exec(`
    INSERT INTO ticket_command_backfills
      (organization_id,status,schema_version,source_count,canonical_count,pending_count,skipped_count,last_legacy_id,completed_at,updated_at,last_run_id)
    VALUES
      (1,'ready',1,0,0,0,0,NULL,'2026-09-26T00:00:00.000Z','2026-09-26T00:00:00.000Z','cc05-http'),
      (2,'ready',1,0,0,0,0,NULL,'2026-09-26T00:00:00.000Z','2026-09-26T00:00:00.000Z','cc05-http');
  `);
}

async function fixture(t) {
  const db = await createTicketCommandDb(t, { marker: false });
  markCommandReady(db);
  db.sqlite.exec(source("../migrations/0028_ticket_conversations.sql"));
  db.env.MAONO_TICKET_CONVERSATIONS_ENABLED = "true";
  db.sqlite.exec(`
    INSERT OR IGNORE INTO role_permissions(role, permission, scope_type, active)
      VALUES ('viewer', 'ticket.view', 'organization', 1),
             ('viewer', 'ticket.comment', 'organization', 1);
  `);
  const request = new Request("https://cc05.test/create", {
    method: "POST",
    headers: { "Idempotency-Key": "cc05-http-ticket", "Content-Type": "application/json" },
  });
  const created = await executeTicketCreate(db.env, 1, owner, {
    subject: "HTTP CC-05", description: "Validação das rotas", category: "support", priority: "normal",
    assignedTo: 2, demandNature: "question_request", expectedResult: "Conversa funcional", context: "HTTP",
    impact: "team", urgency: "soon", priorityReason: "", triageAnswers: {}, triageFormVersion: 1,
  }, request);
  return { db, ticket: created.ticket };
}

function routeContext(db, cookie, ticketId, {
  method = "GET", body, headers = {}, query = "", path = "", params = {},
} = {}) {
  return {
    env: db.env,
    params: { id: "1", ticketId: String(ticketId), ...params },
    request: new Request(`https://cc05.test/api/organizations/1/tickets/${ticketId}${path}${query}`, {
      method,
      headers: { Cookie: cookie, "Content-Type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  };
}

test("CC-05 rechecks private ticket access on replay, editing, revisions and draft operations", async t => {
  const { db, ticket } = await fixture(t);
  db.sqlite.exec(source("../migrations/0027_ticket_selective_access.sql"));
  db.env.MAONO_TICKET_SELECTIVE_ACCESS_ENABLED = "true";
  const cookie = db.sessionCookie(3, 1);
  const ctx = options => routeContext(db, cookie, ticket.id, options);
  const allow = (principalId, action) => ({ principalType: "user", principalId, action, effect: "allow" });
  const access = (...actions) => replaceTicketAccessConfiguration(db.env, 1, ticket.id, {
    visibility: "private", acl: [allow(1, "ticket.manage"), ...actions.map(action => allow(3, action))],
  }, 1);
  await access("ticket.view", "ticket.comment");
  const intent = { method: "POST", path: "/messages", body: { kind: "response", body: "Exemplo local" },
    headers: { "Idempotency-Key": "local-recheck-replay" } };
  const post = await messageCreate(ctx(intent));
  assert.equal(post.status, 201);
  const { message } = await post.json();
  const messageParams = { messageId: message.id };
  const history = () => revisions(ctx({ path: `/messages/${message.id}/revisions`, params: messageParams }));
  const { draft } = await (await draftCreate(ctx({ ...intent, path: "/drafts" }))).json();
  const draftRequest = method => draftItem(ctx({ method, path: `/drafts/${draft.id}`, params: { draftId: draft.id },
    headers: { "If-Match": draft.etag }, body: method === "PATCH" ? { body: "Atualização" } : undefined }));
  assert.equal((await draftRequest("GET")).status, 200);

  await access("ticket.view");
  assert.equal((await history()).status, 200);
  assert.equal((await messageCreate(ctx(intent))).status, 403);
  assert.equal((await messagePatch(ctx({ method: "PATCH", path: `/messages/${message.id}`, params: messageParams,
    body: { body: "Atualização", reason: "Teste" },
    headers: { "If-Match": message.etag, "Idempotency-Key": "local-recheck-edit" } }))).status, 403);
  for (const method of ["GET", "PATCH", "DELETE"]) assert.equal((await draftRequest(method)).status, 404, method);
  assert.equal(db.rows("ticket_drafts")[0].state, "active");
  assert.equal(db.rows("ticket_messages").length, 1);

  await access("ticket.comment");
  assert.equal((await history()).status, 404);
  assert.equal((await messageList(ctx({ path: "/messages" }))).status, 404);
  assert.equal((await messageCreate(ctx(intent))).status, 404);
  assert.equal((await attachments(ctx({ path: "/attachments" }))).status, 404);
});

test("CC-05 revoking internal note access hides revisions, attachment preview and deletion even from the author", async t => {
  const { db, ticket } = await fixture(t);
  db.sqlite.exec(`INSERT INTO role_permissions(role, permission, scope_type, active)
    VALUES ('viewer','ticket.note.view','organization',1), ('viewer','ticket.note.create','organization',1)`);
  const cookie = db.sessionCookie(3, 1);
  const ctx = options => routeContext(db, cookie, ticket.id, options);
  const body = { kind: "internal", body: "Nota fictícia" };
  const { draft } = await (await draftCreate(ctx({ method: "POST", path: "/drafts", body }))).json();
  const result = db.sqlite.prepare(`INSERT INTO ticket_attachments
    (organization_id,ticket_id,original_name,stored_name,storage_key,mime_type,size_bytes,status,uploaded_by,created_at,updated_at,audience,draft_id)
    VALUES (1,?,'exemplo.txt','exemplo.txt','/exemplo','text/plain',3,'ACTIVE',3,'2026-09-26T00:00:00Z','2026-09-26T00:00:00Z','draft',?)`)
    .run(ticket.id, draft.id);
  const attachmentId = String(result.lastInsertRowid);
  const storage = t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected storage request"));
  const post = await messageCreate(ctx({ method: "POST", path: "/messages", headers: { "Idempotency-Key": "local-note" },
    body: { ...body, draftId: draft.id, draftVersion: draft.version, attachmentIds: [Number(attachmentId)] } }));
  assert.equal(post.status, 201, await post.clone().text());
  const { message } = await post.json();
  const history = () => revisions(ctx({ path: `/messages/${message.id}/revisions`, params: { messageId: message.id } }));
  const list = async () => (await (await attachments(ctx({ path: "/attachments" }))).json()).attachments;
  assert.equal((await history()).status, 200);
  assert.equal((await list()).length, 1);

  db.sqlite.exec("DELETE FROM role_permissions WHERE role='viewer' AND permission='ticket.note.view'");
  assert.equal((await history()).status, 404);
  assert.deepEqual(await list(), []);
  const path = `/attachments/${attachmentId}`, params = { attachmentId };
  assert.equal((await download(ctx({ path: path + "/download", params }))).status, 404);
  assert.equal((await deleteAttachment(ctx({ method: "DELETE", path, params }))).status, 404);
  assert.equal(storage.mock.callCount(), 0);
  assert.equal(db.rows("ticket_attachments")[0].status, "ACTIVE");
});

test("CC-05 HTTP detail and message endpoints expose public/internal content according to current grants", async (t) => {
  const { db, ticket } = await fixture(t);
  const ownerCookie = db.sessionCookie(1, 1);
  const viewerCookie = db.sessionCookie(3, 1);

  const publicResponse = await messageCreate(routeContext(db, ownerCookie, ticket.id, {
    method: "POST", body: { kind: "response", body: "Resposta HTTP pública" },
    headers: { "Idempotency-Key": "cc05-http-public" }, path: "/messages",
  }));
  assert.equal(publicResponse.status, 201, await publicResponse.clone().text());

  const internalResponse = await messageCreate(routeContext(db, ownerCookie, ticket.id, {
    method: "POST", body: { kind: "internal", body: "Nota HTTP confidencial" },
    headers: { "Idempotency-Key": "cc05-http-internal" }, path: "/messages",
  }));
  assert.equal(internalResponse.status, 201, await internalResponse.clone().text());

  const ownerDetailResponse = await ticketDetail(routeContext(db, ownerCookie, ticket.id));
  assert.equal(ownerDetailResponse.status, 200, await ownerDetailResponse.clone().text());
  const ownerDetail = await ownerDetailResponse.json();
  assert.equal(ownerDetail.conversation.enabled, true);
  assert.equal(ownerDetail.conversation.permissions.noteView, true);
  assert.deepEqual(ownerDetail.conversation.messages.map((message) => message.body), ["Resposta HTTP pública", "Nota HTTP confidencial"]);

  const viewerDetailResponse = await ticketDetail(routeContext(db, viewerCookie, ticket.id));
  assert.equal(viewerDetailResponse.status, 200, await viewerDetailResponse.clone().text());
  const viewerDetail = await viewerDetailResponse.json();
  assert.equal(viewerDetail.conversation.permissions.noteView, false);
  assert.deepEqual(viewerDetail.conversation.messages.map((message) => message.body), ["Resposta HTTP pública"]);
  assert.equal(viewerDetail.events.some((event) => event.type === "ticket.note.created"), false);

  const viewerMessagesResponse = await messageList(routeContext(db, viewerCookie, ticket.id, { path: "/messages" }));
  assert.equal(viewerMessagesResponse.status, 200, await viewerMessagesResponse.clone().text());
  const viewerMessages = await viewerMessagesResponse.json();
  assert.deepEqual(viewerMessages.messages.map((message) => message.body), ["Resposta HTTP pública"]);

  const deniedNote = await messageCreate(routeContext(db, viewerCookie, ticket.id, {
    method: "POST", body: { kind: "internal", body: "Tentativa indevida" },
    headers: { "Idempotency-Key": "cc05-http-denied-note" }, path: "/messages",
  }));
  assert.equal(deniedNote.status, 403);
});

test("CC-05 HTTP drafts are server-side, own-user scoped and list counters do not leak internal attachments", async (t) => {
  const { db, ticket } = await fixture(t);
  const ownerCookie = db.sessionCookie(1, 1);
  const viewerCookie = db.sessionCookie(3, 1);

  const createdDraftResponse = await draftCreate(routeContext(db, ownerCookie, ticket.id, {
    method: "POST", body: { kind: "internal", body: "Rascunho só do operador" }, path: "/drafts",
  }));
  assert.equal(createdDraftResponse.status, 201, await createdDraftResponse.clone().text());
  const createdDraft = (await createdDraftResponse.json()).draft;
  assert.match(createdDraft.etag, /^"cc05:/);

  db.sqlite.prepare(`INSERT INTO ticket_attachments
    (organization_id,ticket_id,original_name,stored_name,storage_key,mime_type,size_bytes,status,uploaded_by,created_at,updated_at,audience,message_id,draft_id)
    VALUES (1,?,'privado.txt','privado.txt','/private','text/plain',3,'ACTIVE',1,'2026-09-26T00:00:00Z','2026-09-26T00:00:00Z','draft',NULL,?)`)
    .run(ticket.id, createdDraft.id);

  const viewerListResponse = await ticketList({
    env: db.env,
    params: { id: "1" },
    request: new Request("https://cc05.test/api/organizations/1/tickets", { headers: { Cookie: viewerCookie } }),
  });
  assert.equal(viewerListResponse.status, 200, await viewerListResponse.clone().text());
  const viewerList = await viewerListResponse.json();
  assert.equal(viewerList.tickets.find((item) => String(item.id) === String(ticket.id)).attachmentsCount, 0);

  const viewerDetailResponse = await ticketDetail(routeContext(db, viewerCookie, ticket.id));
  const viewerDetail = await viewerDetailResponse.json();
  assert.deepEqual(viewerDetail.conversation.drafts, []);
  assert.deepEqual(viewerDetail.attachments, []);
});

test('CC-05 strong draft/message validators survive the HTTP contract; weak If-Match is still rejected', async t => {
  const { db, ticket } = await fixture(t), cookie = db.sessionCookie(1, 1);
  const check = async (response, field, status) => {
    assert.equal(response.status, status, await response.clone().text());
    const object = (await response.json())[field];
    assert.equal(response.headers.get('cache-control'), 'private, no-store, no-transform');
    assert.equal(response.headers.get('etag'), object.etag);
    return object;
  };
  const draft = await check(await draftCreate(routeContext(db, cookie, ticket.id, {
    method: 'POST', body: { kind: 'response', body: 'Synthetic draft' }, path: '/drafts' })), 'draft', 201);
  const draftContext = options => ({ ...routeContext(db, cookie, ticket.id, options), params: {
    id: '1', ticketId: String(ticket.id), draftId: draft.id } });
  await check(await draftGet(draftContext({})), 'draft', 200);
  const weakDraft = await draftPatch(draftContext({ method: 'PATCH', body: { body: 'Rejected' }, headers: { 'If-Match': `W/${draft.etag}` } }));
  assert.equal(weakDraft.status, 412);
  await check(await draftPatch(draftContext({ method: 'PATCH', body: { body: 'Synthetic update' }, headers: { 'If-Match': draft.etag } })), 'draft', 200);
  const message = await check(await messageCreate(routeContext(db, cookie, ticket.id, { method: 'POST',
    body: { kind: 'response', body: 'Synthetic message' }, headers: { 'Idempotency-Key': 'etag-contract-create' } })), 'message', 201);
  const messageContext = etag => ({ ...routeContext(db, cookie, ticket.id, { method: 'PATCH',
    body: { body: 'Synthetic edit', reason: 'Synthetic correction' }, headers: { 'If-Match': etag, 'Idempotency-Key': 'etag-contract-edit' } }),
    params: { id: '1', ticketId: String(ticket.id), messageId: message.id } });
  assert.equal((await messagePatch(messageContext(`W/${message.etag}`))).status, 412);
  await check(await messagePatch(messageContext(message.etag)), 'message', 200);
});
