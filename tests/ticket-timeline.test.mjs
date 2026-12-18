import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { onRequest as timeline } from "../functions/api/organizations/[id]/tickets/[ticketId]/timeline.js";
import { onRequestGet as detail } from "../functions/api/organizations/[id]/tickets/[ticketId].js";
import { createTicketCommandDb } from "./helpers/ticket-command-db.mjs";

async function fixture(t, conversations = true) {
  const db = await createTicketCommandDb(t, { commandsSchema: conversations, commandsEnabled: conversations, marker: conversations });
  if (conversations) {
    for (const file of ["0027_ticket_selective_access.sql", "0028_ticket_conversations.sql"]) {
      db.sqlite.exec(readFileSync(new URL("../migrations/" + file, import.meta.url), "utf8"));
    }
    db.env.MAONO_TICKET_CONVERSATIONS_ENABLED = "true";
    db.env.MAONO_TICKET_SELECTIVE_ACCESS_ENABLED = "true";
  }
  db.sqlite.exec(`
    INSERT OR IGNORE INTO role_permissions(role,permission,scope_type,active) VALUES ('viewer','ticket.view','organization',1);
    INSERT INTO organization_tickets(id,organization_id,subject,description,created_by) VALUES (1,1,'Teste','Pedido',1);
    INSERT INTO ticket_events(organization_id,ticket_id,event_type,created_at) VALUES (1,1,'ticket.created','2026-09-02 01:00:00');
  `);
  const cookies = { owner: db.sessionCookie(1), viewer: db.sessionCookie(3) };
  async function get(query = "", role = "viewer", route = timeline, status = 200) {
    const path = route === timeline ? "/timeline" : "";
    const request = new Request("https://local.test/api/organizations/1/tickets/1" + path + "?" + query, {
      headers: { Cookie: cookies[role] },
    });
    const response = await route({ env: db.env, params: { id: "1", ticketId: "1" }, request });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  }
  return { ...db, get };
}

test("Timeline pagina pelo mesmo instante UTC e ID, sem truncar o histórico anterior às conversas", async t => {
  const { sqlite, get, statements } = await fixture(t, false);
  sqlite.exec(`WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<201)
    INSERT INTO ticket_events(organization_id,ticket_id,event_type,created_at)
    SELECT 1,1,'ticket.updated','2026-09-01T22:00:00-03:00' FROM n;
    INSERT INTO ticket_events(organization_id,ticket_id,event_type,created_at) VALUES
      (1,1,'ticket.closed','2026-09-02T01:00:00.001Z'),(1,1,'ticket.updated','inválida');`);
  const start = statements.length;
  const recent = await get("limit=100");
  const prev = await get("limit=100&cursor=" + recent.nextCursor);
  const oldest = await get("cursor=" + prev.nextCursor);
  const items = [...oldest.items, ...prev.items, ...recent.items];
  assert.equal(oldest.hasMore, false);
  assert.equal(oldest.nextCursor, null);
  assert.equal(items[0].createdAt, null);
  assert.equal(items[1].createdAt, "2026-09-02T01:00:00.000Z");
  assert.equal(items.at(-1).createdAt, "2026-09-02T01:00:00.001Z");
  assert.deepEqual(items.slice(1).map(i => i.key), Array.from({ length: 203 }, (_, i) => "event:" + (i + 1)));
  assert.equal((await get("filter=messages")).items.length, 0);
  await get("filter=changes&cursor=" + recent.nextCursor, "viewer", timeline, 400);
  await get("limit=101", "viewer", timeline, 400);
  assert.ok(statements.slice(start).every(({ sql }) => !/\b(?:INSERT|UPDATE|DELETE|REPLACE)\s/i.test(sql)));
});

test("Timeline protege notas, anexos e cadeias de correções antes do limite e resolve edição fora da página", async t => {
  const { sqlite, get, env } = await fixture(t);
  sqlite.exec(`
    INSERT INTO ticket_commands(id,organization_id,actor_user_id,operation,request_hash,result_json,response_status,created_at)
      SELECT value,1,1,'ticket.message.created','hash','{}',201,'2026-09-02' FROM json_each('["c1","c2","c3","c4"]');
    INSERT INTO ticket_messages(id,organization_id,ticket_id,author_user_id,kind,audience,body,command_id,last_command_id,created_at)
      VALUES ('7',1,1,1,'response','ticket','Inicial','c1','c1','2026-09-02T01:00:00Z'),
             ('nota',1,1,1,'internal','internal','Segredo','c2','c2','2026-09-02T03:00:00Z'),
             ('antiga',1,1,1,'response','ticket','Sem evento','c3','c3','2026-09-02T01:05:00Z');
    INSERT INTO ticket_drafts(id,organization_id,ticket_id,user_id,audience,body,created_at,updated_at)
      VALUES ('d1',1,1,1,'internal','Segredo','2026-09-02','2026-09-02');
    INSERT INTO ticket_attachments(organization_id,ticket_id,original_name,stored_name,storage_key,mime_type,size_bytes,status,uploaded_by,audience,draft_id)
      VALUES(1,1,'reservado.txt','x','/x','text/plain',1,'ACTIVE',1,'draft','d1');
    UPDATE ticket_attachments SET message_id='nota',audience='internal',draft_id=NULL WHERE draft_id='d1';
    UPDATE ticket_messages SET body='Editada',version=2,last_command_id='c4',edit_reason='Motivo',edited_at='2026-09-02T02:00:00Z' WHERE id='7';
    INSERT INTO ticket_events(organization_id,ticket_id,event_type,audience,message_id,created_at) VALUES
      (1,1,'ticket.message.created','ticket',7,'2026-09-02T01:00:00Z'),
      (1,1,'ticket.message.edited','ticket','7','2026-09-02T02:00:00Z'),
      (1,1,'ticket.note.created','internal','nota','2026-09-02T03:00:00Z');
    INSERT INTO ticket_events(organization_id,ticket_id,event_type,corrects_event_id,metadata,created_at) VALUES
      (1,1,'ticket.event.corrected',4,'{"reason":"Segredo"}','2026-09-02T04:00:00Z'),
      (1,1,'ticket.event.corrected',5,'{"correction":"Segredo"}','2026-09-02T05:00:00Z'),
      (1,1,'ticket.event.corrected',NULL,'{"reason":"Segredo"}','2026-09-02T06:00:00Z');`);
  const page = await get("limit=1");
  assert.equal(page.items[0].message.body, "Editada");
  assert.equal(page.items[0].message.version, 2);
  assert.equal(page.items[0].eventType, "ticket.message.edited");
  const publicPage = await get("limit=4");
  assert.deepEqual(publicPage.items.map(x => x.key), ["event:1", "message:7", "message:antiga", "event:3"]);
  assert.equal(publicPage.hasMore, false);
  const workspace = await get("view=workspace", "viewer", detail);
  assert.deepEqual(workspace.timeline, publicPage);
  assert.deepEqual(workspace.events, []);
  assert.deepEqual(workspace.conversation.messages, []);
  assert.equal(workspace.capabilities.slaEnabled, false);
  assert.equal(workspace.capabilities.changesEnabled, false);
  assert.doesNotMatch(JSON.stringify([publicPage, await get("", "viewer", detail)]), /Segredo|reservado|ticket.note|ticket.event.corrected/);
  const internal = await get("filter=messages", "owner");
  assert.equal(internal.items.at(-1).message.attachments[0].name, "reservado.txt");
  const changes = await get("filter=changes", "owner");
  assert.deepEqual(changes.items.map(i => i.key), ["event:1", "event:3", "event:5", "event:6"]);
  assert.doesNotMatch(JSON.stringify(changes), /Segredo|metadata|Motivo/);
  env.MAONO_TICKET_CONVERSATIONS_ENABLED = "false";
  await get("cursor=" + page.nextCursor, "viewer", timeline, 409);
  assert.deepEqual((await get()).items.map(i => i.key), ["event:1"]);
  assert.deepEqual((await get("view=workspace", "viewer", detail)).timeline, await get());
});

test("O acesso do chamado é revalidado a cada página e as ações respeitam a ACL privada", async t => {
  const { get, sqlite } = await fixture(t);
  sqlite.exec(`UPDATE organization_tickets SET visibility='private' WHERE id=1;
    INSERT INTO ticket_acl_entries(organization_id,ticket_id,principal_type,principal_id,action,effect,created_by,created_at)
      VALUES(1,1,'user','1','ticket.view','allow',1,'2026-09-02');
    INSERT INTO ticket_events(organization_id,ticket_id,event_type) VALUES (1,1,'ticket.updated');`);
  const { capabilities } = await get("", "owner", detail);
  assert.equal(capabilities.canManage, false);
  assert.equal(capabilities.canUpload, false);
  const first = await get("limit=1", "owner");
  assert.ok(first.nextCursor);
  sqlite.exec("DELETE FROM ticket_acl_entries");
  await get("view=workspace", "owner", detail, 404);
  await get("cursor=" + first.nextCursor, "owner", timeline, 404);
});
