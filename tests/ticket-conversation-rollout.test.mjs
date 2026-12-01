import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isTicketConversationsEnabled, isTicketResumableUploadsEnabled } from "../functions/_lib/ticket-collaboration-rollout.js";
import { executeTicketCreate } from "../functions/_lib/ticket-commands.js";
import { onRequestGet as detail } from "../functions/api/organizations/[id]/tickets/[ticketId].js";
import { onRequestPost as send } from "../functions/api/organizations/[id]/tickets/[ticketId]/messages.js";
import { onRequestPost as createDraft } from "../functions/api/organizations/[id]/tickets/[ticketId]/drafts.js";
import { onRequestPost as attach } from "../functions/api/organizations/[id]/tickets/[ticketId]/attachments.js";
import { onRequestGet as sessions } from "../functions/api/organizations/[id]/tickets/[ticketId]/attachments/uploads.js";
import { onRequestHead as head } from "../functions/api/organizations/[id]/tickets/[ticketId]/attachments/uploads/[uploadId].js";
import { COMMAND_ACTORS, createTicketCommandDb } from "./helpers/ticket-command-db.mjs";
import { providerHarness } from "./helpers/ticket-upload-provider.mjs";

test("collaboration requires an explicit valid cohort and independent feature switches", () => {
  const env = { MAONO_TICKET_CONVERSATIONS_ENABLED: "true", MAONO_TICKET_RESUMABLE_UPLOADS_ENABLED: "true" };
  for (const ids of [undefined, "", " ", "*", "1,*", "1,", "0,1", "1,-2", "1,01", "1,1e2", "1,9007199254740992"]) {
    env.MAONO_TICKET_COLLABORATION_ORGANIZATION_IDS = ids;
    assert.equal(isTicketConversationsEnabled(env, 1), false);
    assert.equal(isTicketResumableUploadsEnabled(env, 1), false);
  }
  env.MAONO_TICKET_COLLABORATION_ORGANIZATION_IDS = " 1, 12 ";
  assert.equal(isTicketConversationsEnabled(env, 2), false);
  assert.equal(isTicketConversationsEnabled(env, 12), true);
  env.MAONO_TICKET_CONVERSATIONS_ENABLED = "false";
  assert.equal(isTicketConversationsEnabled(env, 1), false);
  assert.equal(isTicketResumableUploadsEnabled(env, 1), true);
  env.MAONO_TICKET_CONVERSATIONS_ENABLED = "true";
  env.MAONO_TICKET_RESUMABLE_UPLOADS_ENABLED = "false";
  assert.equal(isTicketConversationsEnabled(env, 1), true);
  assert.equal(isTicketResumableUploadsEnabled(env, 1), false);
});

test("one deployment scopes real ticket handlers and preserves legacy attachments outside the pilot", async (t) => {
  const db = await createTicketCommandDb(t);
  for (const migration of ["0028_ticket_conversations.sql", "0029_ticket_attachment_upload_sessions.sql"]) {
    db.sqlite.exec(readFileSync(new URL("../migrations/" + migration, import.meta.url), "utf8"));
  }
  db.sqlite.exec("UPDATE organizations SET storage_status='READY', storage_error=NULL");
  Object.assign(db.env, {
    MAONO_TICKET_COLLABORATION_ORGANIZATION_IDS: "1",
    MAONO_TICKET_CONVERSATIONS_ENABLED: "true", MAONO_TICKET_RESUMABLE_UPLOADS_ENABLED: "true",
    DROPBOX_APP_KEY: "fixture", DROPBOX_APP_SECRET: "fixture", DROPBOX_REFRESH_TOKEN: "fixture",
  });
  t.mock.method(globalThis, "fetch", providerHarness().fetch);
  for (const actor of [COMMAND_ACTORS.owner, COMMAND_ACTORS.otherOwner]) {
    const org = actor.activeOrganizationId;
    const pilot = org === 1;
    const { ticket } = await executeTicketCreate(db.env, org, actor, {
      subject: "Pilot scope", description: "Synthetic ticket", priority: "normal", category: "support",
    }, new Request("https://local.test/tickets", { method: "POST", headers: { "Idempotency-Key": "create-scope-" + org } }));
    const cookie = db.sessionCookie(actor.id, org);
    const call = (handler, path, { method = "GET", body, extra = {} } = {}) => {
      const request = new Request("https://local.test/api/organizations/" + org + "/tickets/" + ticket.id + path, {
        method, headers: { Cookie: cookie, "Content-Type": "application/json", "Idempotency-Key": "scope-message-" + org },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return handler({ env: db.env, params: { id: String(org), ticketId: String(ticket.id), ...extra }, request });
    };
    const ticketDetail = await call(detail, "");
    assert.equal(ticketDetail.status, 200);
    assert.equal((await ticketDetail.json()).conversation.enabled, pilot);
    const response = await call(send, "/messages", { method: "POST", body: { kind: "response", body: "Public reply" } });
    assert.equal(response.status, pilot ? 201 : 503, await response.clone().text());
    const draft = await call(createDraft, "/drafts", { method: "POST", body: { kind: "internal", body: "Private draft" } });
    assert.equal(draft.status, pilot ? 201 : 503, await draft.clone().text());
    const upload = await call(attach, "/attachments", { method: "POST", body: {
      name: "fixture.pdf", size: 12, mimeType: "application/pdf", contentHash: "a".repeat(64),
    } });
    assert.equal(upload.status, 201, await upload.clone().text());
    const started = await upload.json();
    assert.equal(started.upload.resumable === true, pilot);
    const listing = await call(sessions, "/attachments/uploads");
    assert.equal(listing.status, 200);
    assert.equal((await listing.json()).configured, pilot);
    if (pilot) {
      const pilotSession = started.upload.sessionId;
      const probe = () => call(head, "/attachments/uploads/" + pilotSession, { method: "HEAD", extra: { uploadId: pilotSession } });
      assert.equal((await probe()).status, 204);
      db.env.MAONO_TICKET_COLLABORATION_ORGANIZATION_IDS = "2";
      assert.equal((await probe()).status, 503);
      db.env.MAONO_TICKET_COLLABORATION_ORGANIZATION_IDS = "1";
    }
  }
  assert.deepEqual(db.rows("ticket_messages").map(row => row.organization_id), [1]);
  assert.deepEqual(db.rows("ticket_drafts").map(row => row.organization_id), [1]);
  assert.deepEqual(db.rows("ticket_attachment_upload_sessions").map(row => row.organization_id), [1]);
});
