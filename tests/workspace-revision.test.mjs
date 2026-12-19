import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { onRequest } from "../functions/api/organizations/[id]/workspace-revision.js";
import { replaceTicketAccessConfiguration } from "../functions/_lib/ticket-access.js";
import { createTicketCommandDb } from "./helpers/ticket-command-db.mjs";
import { grant, integratedDb, seedTicket } from "./helpers/ticket-integrated-db.mjs";

async function fixture(t) {
  const f = await integratedDb(t);
  f.sqlite.exec(readFileSync(new URL("../migrations/0011_roadmap_gantt.sql", import.meta.url), "utf8"));
  return f;
}

function query(f, section, { user = 1, org = 1, cookie, method = "GET" } = {}) {
  const url = `https://workspace.test/api/organizations/${org}/workspace-revision?section=${section}`;
  const headers = user ? { cookie: cookie || f.sessionCookie(user) } : {};
  return onRequest({ env: f.env, params: { id: String(org) }, request: new Request(url, { headers, method }) });
}

async function read(f, section, user = 1) {
  const response = await query(f, section, { user });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.match(body.revision, /^[a-f0-9]{64}$/);
  assert.match(body.accessRevision, /^[a-f0-9]{64}$/);
  assert.deepEqual(Object.keys(body).sort(), section === "tickets"
    ? ["accessRevision", "ok", "panels", "revision"] : ["accessRevision", "ok", "revision"]);
  return body;
}

function dataChange(before, after) {
  assert.notEqual(after.revision, before.revision);
  assert.equal(after.accessRevision, before.accessRevision);
}

test("workspace revisions require the current organization, membership, permission and an active organization", async t => {
  const f = await fixture(t);
  assert.equal((await query(f, "tickets", { method: "POST" })).status, 405);
  for (const invalid of ["", "invalid", "constructor", "tickets&section=files"]) {
    assert.equal((await query(f, invalid)).status, 400);
  }
  assert.equal((await query(f, "tickets", { org: "-1" })).status, 400);
  const cookie = f.sessionCookie(1);
  for (const section of ["tickets", "files", "roadmap"]) {
    assert.equal((await query(f, section, { user: null })).status, 401);
    assert.equal((await query(f, section, { cookie, org: 2 })).status, 403);
    assert.equal((await query(f, section, { cookie })).status, 200);
  }
  f.sqlite.exec("INSERT INTO user_permission_denials(user_id, organization_id, permission) VALUES (1, 1, 'ticket.view')");
  assert.equal((await query(f, "tickets", { cookie })).status, 403);
  assert.equal((await query(f, "files", { user: 3 })).status, 403);
  f.sqlite.exec("DELETE FROM user_permission_denials; DELETE FROM organization_users WHERE user_id = 1 AND organization_id = 1");
  for (const section of ["tickets", "files", "roadmap"]) {
    assert.equal((await query(f, section, { cookie })).status, 403);
  }
  f.sqlite.exec("UPDATE organizations SET active = 0 WHERE id = 1");
  assert.ok([403, 404].includes((await query(f, "tickets", { user: 2 })).status));
});

test("revisions use actual panel flags and export permission and perform no writes", async t => {
  const f = await fixture(t);
  const cookie = f.sessionCookie(5);
  const before = f.sqlite.prepare("SELECT total_changes() n").get().n;
  const editor = await (await query(f, "tickets", { cookie })).json();
  assert.deepEqual(editor.panels, { metrics: true, cases: false, knowledge: false, feedback: false, exports: true });
  assert.deepEqual(await (await query(f, "tickets", { cookie })).json(), editor);
  assert.equal(f.sqlite.prepare("SELECT total_changes() n").get().n, before);
  assert.equal((await read(f, "tickets", 3)).panels.exports, false);
  f.sqlite.exec("DELETE FROM user_permissions WHERE user_id = 5 AND permission = 'export.view'");
  const after = await read(f, "tickets", 5);
  assert.equal(after.panels.exports, false);
  assert.notEqual(after.accessRevision, editor.accessRevision);
  f.env.MAONO_TICKET_METRICS_ENABLED = "false";
  assert.equal((await read(f, "tickets", 5)).panels.metrics, false);
});

test("SLA policy publication refreshes managers only", async t => {
  const f = await fixture(t);
  const before = await read(f, "tickets", 7);
  const reader = await read(f, "tickets", 3);
  f.sqlite.exec("INSERT INTO ticket_sla_policies VALUES (1,1,'example',7,'fixture','{}','Testing SLA changes','2026-10-04T12:00:00Z')");
  dataChange(before, await read(f, "tickets", 7));
  assert.deepEqual(reader, await read(f, "tickets", 3));
});

test("permission expiry and revocation between authorization and the read cannot preserve the old revision", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-04-07T12:00:00.000Z") });
  const f = await fixture(t);
  f.sqlite.exec("UPDATE user_permissions SET expires_at = '2026-04-07T12:01:00.000Z' WHERE user_id = 5 AND permission = 'export.view'");
  const allowed = await read(f, "tickets", 5);
  assert.equal(allowed.panels.exports, true);
  t.mock.timers.tick(61000);
  const expired = await read(f, "tickets", 5);
  assert.equal(expired.panels.exports, false);
  assert.notEqual(expired.accessRevision, allowed.accessRevision);
  f.beforeNextBatch(db => db.exec("INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES(5,1,'ticket.view')"));
  assert.equal((await query(f, "tickets", { user: 5 })).status, 403);
  f.beforeNextBatch(db => db.exec("DELETE FROM organization_users WHERE organization_id=1 AND user_id=1"));
  assert.equal((await query(f, "files")).status, 403);
});

test("ticket creation, edits, removal, queue changes and deadlines affect only content", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-04-07T12:00:00.000Z") });
  const f = await fixture(t);
  Object.assign(f.env, { MAONO_TICKET_FLOW_ENABLED: "true", MAONO_TICKET_FLOW_ORGANIZATION_IDS: "1" });
  const get = () => read(f, "tickets");
  const empty = await get();
  seedTicket(f, { id: 202, org: 2, author: 4 });
  assert.deepEqual(await get(), empty);
  seedTicket(f);
  seedTicket(f, { id: 102 });
  let before = await get();
  dataChange(empty, before);
  for (const mutation of [
    "UPDATE organization_tickets SET version = version + 1, subject = 'Changed' WHERE id = 101",
    "UPDATE organization_tickets SET active = 0 WHERE id = 101",
    "INSERT INTO ticket_queue_policies(organization_id,queue,updated_by,updated_at,change_id) VALUES(1,'in_review',1,'2026-04-01','q1')",
    "UPDATE organization_tickets SET due_at = '2026-04-07T12:01:00.000Z' WHERE id = 102",
  ]) {
    f.sqlite.exec(mutation);
    const after = await get();
    dataChange(before, after);
    before = after;
  }
  t.mock.timers.tick(61000);
  dataChange(before, await get());
});

test("private tickets, ACL loss and conversion from public to private invalidate the correct scope", async t => {
  const f = await fixture(t);
  const get = () => read(f, "tickets", 3);
  const before = await get();
  seedTicket(f, { visibility: "private", author: 1 });
  f.sqlite.exec("UPDATE organization_tickets SET version = version + 1 WHERE id = 101");
  assert.deepEqual(await get(), before);
  grant(f, 101, 3);
  const allowed = await get();
  assert.notEqual(allowed.accessRevision, before.accessRevision);
  f.sqlite.exec("DELETE FROM ticket_acl_entries");
  assert.deepEqual(await get(), before);
  seedTicket(f, { id: 102, author: 1 });
  const visible = await get();
  await replaceTicketAccessConfiguration(f.env, 1, 102, {
    visibility: "private", acl: [{ principalType: "user", principalId: 1, action: "ticket.view", effect: "allow" }],
  }, 1);
  assert.notEqual((await get()).accessRevision, visible.accessRevision);
});

test("changing group membership or disabling an access policy revokes private tickets", async t => {
  const f = await fixture(t);
  seedTicket(f, { visibility: "private", author: 1 });
  const get = () => read(f, "tickets", 3);
  const hidden = await get();
  f.sqlite.exec(`
    INSERT INTO ticket_access_groups(id,organization_id,name,created_by,created_at,updated_at)
      VALUES('g',1,'Group',1,'2026-01-01','2026-01-01');
    INSERT INTO ticket_access_group_members(group_id,organization_id,user_id,created_by,created_at)
      VALUES('g',1,3,1,'2026-01-01');
    INSERT INTO ticket_access_policies(id,organization_id,name,created_by,created_at,updated_at)
      VALUES('p',1,'Policy',1,'2026-01-01','2026-01-01');
    INSERT INTO ticket_access_policy_entries(policy_id,organization_id,principal_type,principal_id,action,effect,created_by,created_at)
      VALUES('p',1,'group','g','ticket.view','allow',1,'2026-01-01');
    INSERT INTO ticket_ticket_access_policies(organization_id,ticket_id,policy_id,created_by,created_at)
      VALUES(1,101,'p',1,'2026-01-01');
  `);
  assert.notEqual((await get()).accessRevision, hidden.accessRevision);
  f.sqlite.exec("UPDATE ticket_access_policies SET active = 0");
  assert.deepEqual(await get(), hidden);
  f.sqlite.exec("UPDATE ticket_access_policies SET active = 1; DELETE FROM ticket_access_group_members");
  assert.deepEqual(await get(), hidden);
});

test("only visible messages and attachments affect ticket revisions, including note permission loss", async t => {
  const f = await fixture(t);
  seedTicket(f);
  const viewer = await read(f, "tickets", 3);
  const owner = await read(f, "tickets");
  f.sqlite.exec(`
    INSERT INTO ticket_commands(id,organization_id,actor_user_id,operation,request_hash,result_json,response_status,created_at)
      VALUES('cmd',1,1,'ticket.message.created','hash','{}',201,'2026-01-01');
    INSERT INTO ticket_messages(id,organization_id,ticket_id,author_user_id,kind,audience,body,command_id,last_command_id,created_at)
      VALUES('m',1,101,1,'internal','internal','Synthetic note','cmd','cmd','2026-01-01');
    INSERT INTO ticket_drafts(id,organization_id,ticket_id,user_id,audience,body,created_at,updated_at)
      VALUES('d',1,101,1,'internal','Synthetic note','2026-01-01','2026-01-01');
    INSERT INTO ticket_attachments(organization_id,ticket_id,original_name,stored_name,storage_key,mime_type,size_bytes,status,uploaded_by,audience,draft_id)
      VALUES(1,101,'draft.txt','b','/b','text/plain',1,'ACTIVE',1,'draft','d');
  `);
  const withNote = await read(f, "tickets");
  dataChange(owner, withNote);
  assert.deepEqual(await read(f, "tickets", 3), viewer);
  f.sqlite.exec("UPDATE ticket_attachments SET message_id='m', audience='internal', draft_id=NULL WHERE stored_name='b'");
  const withAttachment = await read(f, "tickets");
  dataChange(withNote, withAttachment);
  assert.deepEqual(await read(f, "tickets", 3), viewer);
  f.sqlite.exec("INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES(1,1,'ticket.note.view')");
  assert.notEqual((await read(f, "tickets")).accessRevision, withAttachment.accessRevision);
  f.sqlite.exec(`INSERT INTO ticket_attachments(organization_id,ticket_id,original_name,stored_name,storage_key,mime_type,size_bytes,status,uploaded_by)
    VALUES(1,101,'a.txt','a','/a','text/plain',1,'ACTIVE',1)`);
  dataChange(viewer, await read(f, "tickets", 3));
});

test("optional features may be disabled on a legacy schema, incomplete reads fail closed", async t => {
  const f = await createTicketCommandDb(t, { commandsSchema: false, commandsEnabled: false, triageSchema: false, triageEnabled: false });
  assert.deepEqual((await read(f, "tickets")).panels, { metrics: false, cases: false, knowledge: false, feedback: false, exports: false });
  f.failNextBatchAt(1);
  const response = await query(f, "tickets");
  assert.equal(response.status, 503);
  assert.deepEqual(Object.keys(await response.json()).sort(), ["error", "ok"]);
  f.env.MAONO_TICKET_SELECTIVE_ACCESS_ENABLED = "true";
  assert.equal((await query(f, "tickets")).status, 503);
  // Let parallel reads finish before the fixture closes its SQLite database.
  await new Promise(resolve => setImmediate(resolve));
});

test("files include authorized folders and trash deadlines but exclude internal objects and restricted geographic data", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-04-07T12:00:00.000Z") });
  const f = await fixture(t);
  const get = () => read(f, "files");
  const empty = await get();
  f.sqlite.exec(`INSERT INTO organization_files(organization_id,name,file_name,dropbox_path) VALUES
    (2, 'Other', 'Other.pdf', '/other.pdf'),
    (1, 'Internal', '.maono-preview-1-1-sha256-${"0".repeat(64)}.png', '/protected'),
    (1, 'Hidden.geojson', 'Hidden.geojson', '/hidden.geojson')`);
  assert.deepEqual(await get(), empty);
  let before = empty;
  for (const mutation of [
    "INSERT INTO organization_files(organization_id,name,file_name,dropbox_path) VALUES(1, 'A', 'a.pdf', '/a.pdf')",
    "INSERT INTO organization_file_folders(organization_id,name) VALUES(1,'Archive')",
    "UPDATE organization_files SET name='Renamed', folder_id=1 WHERE name='A'",
    "UPDATE organization_files SET status='TRASHED', deleted_at='2026-04-01', purge_after='2026-04-07T12:01:00.000Z' WHERE name='Renamed'",
  ]) {
    f.sqlite.exec(mutation);
    const after = await get();
    dataChange(before, after);
    before = after;
  }
  t.mock.timers.tick(61000);
  dataChange(before, await get());
  f.sqlite.exec("INSERT INTO user_permissions(user_id,permission,organization_id) VALUES(1,'organization.projects.geojson.view',1)");
  assert.notEqual((await get()).accessRevision, before.accessRevision);
});

test("roadmap changes cover tasks, dependencies, comments, people and a new UTC day", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-04-07T23:59:45.000Z") });
  const f = await fixture(t);
  const get = () => read(f, "roadmap");
  let before = await get();
  for (const mutation of [
    "INSERT INTO organization_roadmaps(organization_id,name,start_date,end_date,created_by) VALUES(1,'Plan','2026-01-01','2026-12-31',1)",
    "INSERT INTO roadmap_phases(organization_id,roadmap_id,name) VALUES(1,1,'Phase')",
    `INSERT INTO roadmap_tasks(organization_id,roadmap_id,phase_id,title,start_date,end_date,created_by) VALUES
       (1,1,1,'Task 1','2026-04-01','2026-04-05',1),(1,1,1,'Task 2','2026-04-10','2026-04-11',1)`,
    "UPDATE roadmap_tasks SET version=version+1, progress=10 WHERE id=1",
    "INSERT INTO roadmap_dependencies(organization_id,roadmap_id,predecessor_task_id,successor_task_id,created_by) VALUES(1,1,1,2,1)",
    "INSERT INTO roadmap_comments(organization_id,roadmap_id,task_id,author_user_id,content) VALUES(1,1,1,1,'Synthetic comment')",
    "UPDATE roadmap_comments SET active=0",
    "DELETE FROM roadmap_dependencies",
    "UPDATE users SET name='Another name' WHERE id=3",
  ]) {
    f.sqlite.exec(mutation);
    const after = await get();
    dataChange(before, after);
    before = after;
  }
  t.mock.timers.tick(30000);
  dataChange(before, await get());
});
