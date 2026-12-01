import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { dropboxContentHashHex } from "../functions/_lib/dropbox-content-hash.js";
import { isolatedFixture, json } from "./helpers/a04-isolated-acceptance.mjs";
import { getSuite, listSuites, publicManifest } from "../scripts/acceptance/registry.mjs";
import { onRequest as tickets } from "../functions/api/organizations/[id]/tickets.js";
import { onRequest as detail } from "../functions/api/organizations/[id]/tickets/[ticketId].js";
import { onRequest as drafts } from "../functions/api/organizations/[id]/tickets/[ticketId]/drafts.js";
import { onRequest as draftItem } from "../functions/api/organizations/[id]/tickets/[ticketId]/drafts/[draftId].js";
import { onRequest as messages } from "../functions/api/organizations/[id]/tickets/[ticketId]/messages.js";
import { onRequest as attachments } from "../functions/api/organizations/[id]/tickets/[ticketId]/attachments.js";
import { onRequest as attachmentItem } from "../functions/api/organizations/[id]/tickets/[ticketId]/attachments/[attachmentId].js";
import { onRequest as download } from "../functions/api/organizations/[id]/tickets/[ticketId]/attachments/[attachmentId]/download.js";
import { onRequest as sessions } from "../functions/api/organizations/[id]/tickets/[ticketId]/attachments/uploads.js";
import { onRequest as uploadItem } from "../functions/api/organizations/[id]/tickets/[ticketId]/attachments/uploads/[uploadId].js";
import { onRequest as state } from "../functions/api/organizations/[id]/tickets/[ticketId]/state.js";
import { onRequest as transition } from "../functions/api/organizations/[id]/tickets/[ticketId]/transitions.js";

const pilot = 9, control = 2, MiB = 1024 * 1024;
const viewer = "viewer@cc03.test", operator = "owner@cc03.test";
test("A04 | protected catalogue routes Pages separately from the disposable functional rehearsal", () => {
  const id = "a04-conversations-attachments";
  assert.equal(listSuites().filter(s => s.id === id).length, 1);
  const manifest = publicManifest(id);
  assert.equal(manifest.executionStage, "protected-pages");
  assert.equal(manifest.requiredOrganization.id, pilot);
  assert.deepEqual(manifest.managedFlags, {});
  assert.equal(typeof getSuite(id).runProtected, "function");
  assert.equal(manifest.pagesFlagNames.length, 3);
});

async function ticket(f, actor) {
  const created = await json(await f.call(tickets, "POST", actor, {}, {
    json: { subject: "A-04 QA", description: "Disposable acceptance ticket", priority: "normal", category: "support" },
    headers: { "Idempotency-Key": randomUUID() },
  }), 201);
  return { ticketId: String(created.ticket.id) };
}
async function closeTicket(f, actor, ids) {
  const current = await f.call(state, "GET", actor, ids);
  assert.equal(current.status, 200);
  const result = await json(await f.call(transition, "POST", actor, ids, {
    headers: { "If-Match": current.headers.get("etag"), "Idempotency-Key": randomUUID() },
    json: { status: "closed", closure: { outcomeCode: "answered", summary: "QA finished", evidence: "Isolated test", communication: "QA closure", pendingChangeAcknowledged: true } },
  }), 200);
  assert.equal(result.state?.status ?? result.ticket?.status, "closed");
}
async function send(f, actor, ids, body, replay = false) {
  const intent = { json: body, headers: { "Idempotency-Key": randomUUID() } };
  const result = await json(await f.call(messages, "POST", actor, ids, intent), 201);
  if (replay) {
    const retry = await json(await f.call(messages, "POST", actor, ids, intent), 200);
    assert.equal(retry.message.id, result.message.id);
  }
  return result.message;
}
async function begin(f, actor, ids, metadata, expected = 201) {
  return json(await f.call(attachments, "POST", actor, ids, { json: metadata }), expected);
}
async function erase(f, actor, ids) {
  assert.equal((await json(await f.call(attachmentItem, "DELETE", actor, ids), 200)).deleted, true);
  assert.equal((await f.call(download, "GET", actor, ids)).status, 404);
}

test("A04 | viewer creates; new login recovers private draft; public reply, internal file, resumption and cleanup", async t => {
  const f = await isolatedFixture(t);
  const requester = await f.signIn(viewer, pilot);
  const ids = await ticket(f, requester);
  assert.equal(f.db.row(ids.ticketId).created_by, 3);
  let staff = await f.signIn(operator, pilot);
  const publicBody = "A04 public reply";
  const privateBody = "A04 staff only";
  const fileName = "a04-internal.txt";
  const draft = (await json(await f.call(drafts, "POST", staff, ids, { json: { kind: "response", body: publicBody } }), 201)).draft;
  assert.deepEqual((await json(await f.call(drafts, "GET", requester, ids), 200)).drafts, []);
  const oldCookie = staff.cookie;
  await f.signOut(staff);
  assert.equal((await f.call(drafts, "GET", staff, ids)).status, 401);
  staff = await f.signIn(operator, pilot);
  assert.ok(staff.cookie !== oldCookie, "new login must issue a distinct session");
  const recovered = (await json(await f.call(drafts, "GET", staff, ids), 200)).drafts;
  assert.deepEqual(recovered.map(d => [d.id, d.body, d.version]), [[draft.id, publicBody, draft.version]]);
  const published = await send(f, staff, ids, { kind: "response", body: publicBody, draftId: draft.id, draftVersion: draft.version }, true);
  const note = (await json(await f.call(drafts, "POST", staff, ids, { json: { kind: "internal", body: privateBody } }), 201)).draft;
  const bytes = Buffer.from("A04 synthetic internal attachment. Two chunks.");
  const hash = await dropboxContentHashHex(bytes);
  const started = await begin(f, staff, ids, { draftId: note.id, name: fileName, size: bytes.length, mimeType: "text/plain", contentHash: hash });
  assert.equal(started.upload.resumable, true);
  const sessionIds = { ...ids, uploadId: started.upload.sessionId };
  const chunk = (actor, start, etag, data) => f.call(uploadItem, "PATCH", actor, sessionIds, {
    headers: { "Upload-Offset": String(start), "If-Match": etag }, bytes: data,
  });
  const split = 16;
  await json(await chunk(staff, 0, started.upload.etag, bytes.subarray(0, split)), 200);
  // The resumed client has only the server-side session, not the first PATCH response.
  await f.signOut(staff);
  staff = await f.signIn(operator, pilot);
  const listed = (await json(await f.call(sessions, "GET", staff, ids), 200)).sessions;
  assert.deepEqual(listed.map(s => s.id), [sessionIds.uploadId]);
  const head = await f.call(uploadItem, "HEAD", staff, sessionIds);
  assert.equal(head.status, 204);
  assert.equal(Number(head.headers.get("Upload-Offset")), split);
  const completed = await json(await chunk(staff, split, head.headers.get("etag"), bytes.subarray(split)), 200);
  assert.equal(completed.complete, true);
  const file = { ...ids, attachmentId: String(completed.attachment.id) };
  const terminal = await json(await f.call(uploadItem, "POST", staff, sessionIds), 409);
  assert.equal(terminal.code, "ATTACHMENT_UPLOAD_TERMINAL");
  assert.equal(f.store.commits, 1);
  assert.equal(f.store.objects.size, 1);
  assert.ok([...f.store.objects.keys()][0].startsWith("/projects/maono-preview-qa/tickets/" + ids.ticketId + "/attachments/"));
  assert.equal(f.db.rows("ticket_attachments").filter(a => a.status === "ACTIVE").length, 1);
  assert.equal(f.db.rows("ticket_events").filter(e => e.event_type === "ticket.attachment.added").length, 0);
  assert.equal(f.db.rows("audit_logs").filter(e => e.action === "ticket.draft.attachment.uploaded").length, 1);
  assert.equal(f.db.rows("ticket_attachment_upload_sessions")[0].provider_content_hash, hash);
  const currentNote = (await json(await f.call(draftItem, "GET", staff, { ...ids, draftId: note.id }), 200)).draft;
  const sent = await send(f, staff, ids, { kind: "internal", body: privateBody, draftId: note.id, draftVersion: currentNote.version, attachmentIds: [completed.attachment.id] });
  assert.deepEqual(sent.attachments.map(a => a.name), [fileName]);
  const staffView = await json(await f.call(detail, "GET", staff, ids), 200);
  assert.deepEqual(new Set(staffView.conversation.messages.map(m => m.id)), new Set([published.id, sent.id]));
  const allowed = await f.call(download, "GET", staff, file);
  assert.equal(allowed.status, 200);
  assert.deepEqual(Buffer.from(await allowed.arrayBuffer()), bytes);
  const requesterView = await json(await f.call(detail, "GET", requester, ids), 200);
  assert.equal(requesterView.conversation.permissions.noteView, false);
  assert.deepEqual(requesterView.conversation.messages.map(m => m.id), [published.id]);
  assert.ok(!JSON.stringify(requesterView).includes(privateBody));
  assert.ok(!JSON.stringify(requesterView).includes(fileName));
  assert.deepEqual((await json(await f.call(attachments, "GET", requester, ids), 200)).attachments, []);
  const reads = f.store.reads;
  assert.equal((await f.call(download, "GET", requester, file)).status, 404);
  assert.equal(f.store.reads, reads);
  assert.equal((await f.call(attachmentItem, "DELETE", requester, file)).status, 404);
  assert.equal(f.store.objects.size, 1);
  await erase(f, staff, file);
  assert.equal(f.store.objects.size, 0);
  assert.deepEqual((await json(await f.call(sessions, "GET", staff, ids), 200)).sessions, []);
  assert.deepEqual((await json(await f.call(drafts, "GET", staff, ids), 200)).drafts, []);
  await closeTicket(f, staff, ids);
});

test("A04 | file, aggregate and count boundaries; cancelled reservations release capacity", async t => {
  const f = await isolatedFixture(t);
  const staff = await f.signIn(operator, pilot);
  const ids = await ticket(f, staff);
  const reserve = (size, expected = 201) => begin(f, staff, ids, { size, name: "limit.txt", mimeType: "text/plain", contentHash: "a".repeat(64) }, expected);
  const cancel = r => f.call(uploadItem, "DELETE", staff, { ...ids, uploadId: r.upload.sessionId }).then(res => json(res, 200));
  assert.equal((await reserve(80 * MiB + 1, 413)).code, "ATTACHMENT_TOO_LARGE");
  const first = await reserve(80 * MiB);
  const second = await reserve(70 * MiB);
  assert.equal((await reserve(1, 409)).code, "ATTACHMENT_CAPACITY_LIMIT");
  await cancel(first);
  await cancel(second);
  const kept = [];
  for (let i = 0; i < 5; i++) kept.push(await reserve(1));
  assert.equal((await reserve(1, 409)).code, "ATTACHMENT_CAPACITY_LIMIT");
  for (const reservation of kept) await cancel(reservation);
  await cancel(await reserve(1));
  assert.deepEqual((await json(await f.call(sessions, "GET", staff, ids), 200)).sessions, []);
  assert.ok(f.db.rows("ticket_attachment_upload_sessions").every(s => s.state === "CANCELLED"));
  assert.ok(f.db.rows("ticket_attachments").every(a => a.status === "FAILED"));
  assert.equal(f.store.objects.size, 0);
  await closeTicket(f, staff, ids);
});

async function verifyLegacyUpload(t, organizationId) {
  const f = await isolatedFixture(t);
  if (organizationId === 19) {
    f.db.sqlite.exec(`
      INSERT INTO organizations (id,name,slug,dropbox_root_path,storage_status)
        VALUES (19,'Synthetic QA control','a04-control-19','/projects/a04-control-19','READY');
      INSERT INTO organization_users (organization_id,user_id,access_level) VALUES (19,4,'owner');
    `);
    await f.db.ready(19);
  }
  const actor = await f.signIn("other@cc03.test", organizationId);
  const ids = await ticket(f, actor);
  const view = await json(await f.call(detail, "GET", actor, ids), 200);
  assert.equal(view.conversation.enabled, false);
  assert.equal((await json(await f.call(sessions, "GET", actor, ids), 200)).configured, false);
  const data = Buffer.from("A04 legacy control");
  const started = await begin(f, actor, ids, { name: "legacy.txt", mimeType: "text/plain", size: data.length });
  assert.equal(started.upload.sessionId, undefined);
  const file = { ...ids, attachmentId: String(started.upload.attachmentId) };
  const result = await json(await f.call(attachmentItem, "PATCH", actor, file, { bytes: data, headers: { "Upload-Offset": "0" } }), 200);
  assert.equal(result.complete, true);
  assert.equal(f.db.rows("ticket_attachment_upload_sessions").length, 0);
  const res = await f.call(download, "GET", actor, file);
  assert.equal(res.status, 200);
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), data);
  await erase(f, actor, file);
  assert.equal(f.store.objects.size, 0);
  assert.equal(f.store.commits, 1);
  await closeTicket(f, actor, ids);
}

test("A04 | control outside cohort completes, downloads and removes a legacy upload", t => verifyLegacyUpload(t, control));
test("A04 | synthetic #19 control completes the legacy attachment lifecycle", t => verifyLegacyUpload(t, 19));

test("A04 | interrupted note cleanup cancels the partial upload and discards its draft", async t => {
  const f = await isolatedFixture(t);
  const actor = await f.signIn(operator, pilot);
  const ids = await ticket(f, actor);
  const note = (await json(await f.call(drafts, "POST", actor, ids, {
    json: { kind: "internal", body: "Interrupted local note" },
  }), 201)).draft;
  const data = Buffer.from("Partial test upload");
  const reserved = await begin(f, actor, ids, {
    draftId: note.id, name: "partial.txt", mimeType: "text/plain", size: data.length, contentHash: await dropboxContentHashHex(data),
  });
  const sessionIds = { ...ids, uploadId: reserved.upload.sessionId };
  await json(await f.call(uploadItem, "PATCH", actor, sessionIds, {
    bytes: data.subarray(0, 7), headers: { "If-Match": reserved.upload.etag, "Upload-Offset": "0" },
  }), 200);
  await json(await f.call(uploadItem, "DELETE", actor, sessionIds), 200);
  const draftIds = { ...ids, draftId: note.id };
  const current = await f.call(draftItem, "GET", actor, draftIds);
  assert.equal(current.status, 200);
  await json(await f.call(draftItem, "DELETE", actor, draftIds, { headers: { "If-Match": current.headers.get("etag") } }), 200);
  assert.deepEqual((await json(await f.call(drafts, "GET", actor, ids), 200)).drafts, []);
  assert.deepEqual((await json(await f.call(sessions, "GET", actor, ids), 200)).sessions, []);
  assert.equal(f.db.rows("ticket_attachment_upload_sessions")[0].state, "CANCELLED");
  assert.equal(f.db.rows("ticket_attachments")[0].status, "FAILED");
  assert.equal(f.store.commits, 0);
  assert.equal(f.store.objects.size, 0);
  await closeTicket(f, actor, ids);
});
