import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import test from 'node:test';
import { can } from '../functions/_lib/permissions.js';
import { ACTORS, grant, integratedDb, PAYLOAD, seedTicket } from './helpers/ticket-integrated-db.mjs';

// The first organization permission required for each operation. Object ACLs,
// authorship, internal notes, export privileges, etc. are additional checks.
const view = 'ticket.view';
const manage = 'ticket.manage';
const access = 'ticket.access.manage';
const create = 'ticket.create';
const routes = {
  'tickets': { GET: view, POST: create },
  'tickets/intake': { POST: create },
  'tickets/flow': { GET: view, PUT: manage },
  'tickets/metrics': { GET: view, POST: manage },
  'tickets/sla-policies': { GET: manage, POST: manage },
  'tickets/[ticketId]': { GET: view, PATCH: manage },
  'tickets/[ticketId]/access': { GET: access, PUT: access },
  'tickets/[ticketId]/labels': { GET: view, PUT: manage },
  'tickets/[ticketId]/state': { GET: view },
  'tickets/[ticketId]/timeline': { GET: view },
  'tickets/[ticketId]/sla': { GET: view, POST: manage },
  'tickets/[ticketId]/changes': { GET: view, POST: manage },
  'tickets/[ticketId]/reopen': { POST: manage },
  'tickets/[ticketId]/transitions': { POST: manage },
  'tickets/[ticketId]/waits': { POST: manage },
  'tickets/[ticketId]/events/[eventId]/corrections': { POST: manage },
  'tickets/[ticketId]/messages': { GET: view, POST: view },
  'tickets/[ticketId]/messages/[messageId]': { PATCH: view },
  'tickets/[ticketId]/messages/[messageId]/revisions': { GET: view },
  'tickets/[ticketId]/drafts': { GET: view, POST: view },
  'tickets/[ticketId]/drafts/[draftId]': { GET: view, PATCH: view, DELETE: view },
  'tickets/[ticketId]/attachments': { GET: view, POST: view },
  'tickets/[ticketId]/attachments/[attachmentId]': { PATCH: view, DELETE: view },
  'tickets/[ticketId]/attachments/[attachmentId]/download': { GET: view },
  'tickets/[ticketId]/attachments/uploads': { GET: view },
  'tickets/[ticketId]/attachments/uploads/[uploadId]': { HEAD: view, PATCH: view, POST: view, DELETE: view },
  'tickets/exports': { GET: view, POST: view },
  'tickets/exports/[exportId]': { GET: view },
  'tickets/exports/[exportId]/cancel': { POST: view },
  'tickets/exports/[exportId]/download': { GET: view },
  'tickets/exports/[exportId]/retry': { POST: view },
  'ticket-access/groups': { GET: access, POST: access },
  'ticket-access/groups/[groupId]': { PATCH: access },
  'ticket-access/policies': { GET: access, POST: access },
  'ticket-access/policies/[policyId]': { PATCH: access },
  'ticket-cases': { GET: view, POST: manage },
  'ticket-cases/[caseId]': { GET: view, POST: manage },
  'ticket-cases/[caseId]/communicate': { POST: manage },
  'ticket-feedback': { GET: view },
  'ticket-feedback/[inviteId]': { POST: view },
  'ticket-feedback/instrument': { GET: manage, POST: manage },
  'ticket-feedback/reconcile': { POST: manage },
  'ticket-knowledge': { GET: view, POST: manage },
  'ticket-knowledge/[articleId]': { GET: view, POST: manage },
  'ticket-knowledge/[articleId]/select': { POST: view },
  'ticket-knowledge/[articleId]/send': { POST: view },
  'ticket-notifications': { GET: view, PATCH: view },
  'ticket-notifications/operations': { GET: view, POST: view },
};

const api = new URL('../functions/api/organizations/[id]/', import.meta.url);

// Invoke the actual local Pages handlers. No HTTP server, credentials, or remote services.
async function invoke(env, cookie, route, method, { headers, body = {} } = {}) {
  const { onRequest } = await import(new URL(route + '.js', api));
  const params = { id: '1' };
  const path = route.replace(/\[(\w+)\]/g, (_, name) => {
    params[name] = name === 'ticketId' ? '101' : '11';
    return params[name];
  });
  const request = new Request('https://central.test/api/organizations/1/' + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }), ...headers },
    body: ['GET', 'HEAD', 'OPTIONS'].includes(method) ? undefined : JSON.stringify(body),
  });
  return onRequest({ env, request, params });
}

test('ticket authorization matrix covers all route files and advertised methods', async () => {
  const handlers = readdirSync(api, { recursive: true })
    .filter(path => /^ticket.*\.js$/.test(path))
    .map(path => path.replaceAll('\\', '/').slice(0, -3));
  assert.deepEqual(handlers.sort(), Object.keys(routes).sort());
  for (const [route, methods] of Object.entries(routes)) {
    const response = await invoke({}, null, route, 'OPTIONS');
    assert.equal(response.status, 405, route);
    const allowed = response.headers.get('Allow').split(/,\s*/);
    assert.deepEqual(allowed.sort(), Object.keys(methods).sort(), route);
  }
});

async function fixture(t) {
  const f = await integratedDb(t);
  seedTicket(f, { subject: 'Synthetic organization A ticket' });
  // This editor already has ticket.view and all three export grants in A.
  const insert = f.sqlite.prepare('INSERT INTO user_permissions(user_id,permission,organization_id,active) VALUES(5,?,1,1)');
  for (const permission of [create, manage, access]) insert.run(permission);
  for (const permission of [view, create, manage, access]) {
    assert.ok((await can(f.env, ACTORS.editor, permission, { organizationId: 1 })).allowed, permission);
  }
  return f;
}

async function assertDenied(f, cookie, status, permission) {
  const start = f.statements.length;
  for (const [route, methods] of Object.entries(routes)) {
    for (const [method, required] of Object.entries(methods)) {
      if (permission && permission !== required) continue;
      const response = await invoke(f.env, cookie, route, method);
      const name = method + ' ' + route;
      assert.equal(response.status, status, name);
      const error = await response.json();
      assert.equal(error.code, status === 401 ? 'UNAUTHORIZED' : 'FORBIDDEN', name);
      assert.equal(error.ok, false, name);
    }
  }
  // Authorization denials may be audited, but must precede ticket data access.
  const dataQueries = f.statements.slice(start).filter(({ sql }) =>
    /\b(?:organization_tickets|ticket_\w+|tickets)\b/i.test(sql));
  assert.deepEqual(dataQueries, []);
}

test('all ticket operations require a session', async t => {
  await assertDenied(await fixture(t), null, 401);
});

test('membership in both organizations cannot replace the selected session organization', async t => {
  const f = await fixture(t);
  await assertDenied(f, f.sessionCookie(ACTORS.owner.id, 2), 403);
});

test('all ticket operations recheck membership after removal, despite a live session and grants', async t => {
  const f = await fixture(t);
  const cookie = f.sessionCookie(ACTORS.editor.id, 1);
  assert.equal((await invoke(f.env, cookie, 'tickets/[ticketId]', 'GET')).status, 200);
  f.sqlite.exec('DELETE FROM organization_users WHERE user_id=5 AND organization_id=1');
  await assertDenied(f, cookie, 403);
});

for (const permission of [view, create, manage, access]) {
  test('ticket operations enforce a current denial of ' + permission + ' for an active member', async t => {
    const f = await fixture(t);
    const cookie = f.sessionCookie(ACTORS.editor.id, 1);
    f.sqlite.prepare('INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES(5,1,?)').run(permission);
    await assertDenied(f, cookie, 403, permission);
  });
}

test('private ticket access and organization scope still apply to the global administrator', async t => {
  const f = await fixture(t);
  const cookie = f.sessionCookie(ACTORS.superadmin.id, 1);
  f.sqlite.exec('DELETE FROM organization_users WHERE organization_id=1 AND user_id=7');
  // The global role is explicitly authorized for organization-wide tickets.
  assert.equal((await invoke(f.env, cookie, 'tickets/[ticketId]', 'GET')).status, 200);
  seedTicket(f, { id: 201, org: 2, author: ACTORS.otherOwner.id });
  f.sqlite.exec("UPDATE organization_tickets SET visibility='private' WHERE id=101");
  const list = await invoke(f.env, cookie, 'tickets', 'GET');
  assert.equal(list.status, 200);
  assert.deepEqual((await list.json()).tickets, []);
  for (const path of ['tickets/[ticketId]', 'tickets/[ticketId]/state', 'tickets/[ticketId]/timeline']) {
    assert.equal((await invoke(f.env, cookie, path, 'GET')).status, 404, path);
  }
});

test('replaying a creation receipt respects subsequent ACL changes without duplicating the ticket', async t => {
  const f = await fixture(t);
  const cookie = f.sessionCookie(ACTORS.editor.id, 1);
  const submit = () => invoke(f.env, cookie, 'tickets', 'POST', {
    headers: { 'Idempotency-Key': 'local-creation' }, body: PAYLOAD,
  });
  const response = await submit();
  assert.equal(response.status, 201, await response.clone().text());
  const { ticket } = await response.json();
  f.sqlite.prepare("UPDATE organization_tickets SET visibility='private' WHERE id=?").run(ticket.id);
  assert.equal((await submit()).status, 404);
  grant(f, ticket.id, ACTORS.editor.id);
  const replay = await submit();
  assert.equal(replay.headers.get('Idempotency-Replayed'), 'true');
  assert.deepEqual((await replay.json()).ticket, ticket);
  assert.equal(f.rows('ticket_commands').length, 1);
});

test('ticket update receipts count only visible attachments, including after note permission revocation', async t => {
  const f = await fixture(t);
  const cookie = f.sessionCookie(ACTORS.owner.id, 1);
  f.sqlite.exec(`
    INSERT INTO ticket_commands(id,organization_id,actor_user_id,operation,request_hash,result_json,response_status,created_at)
      VALUES('note-command',1,1,'ticket.message.created','hash','{}',201,'2026-01-01');
    INSERT INTO ticket_messages(id,organization_id,ticket_id,author_user_id,kind,audience,body,command_id,last_command_id,created_at)
      VALUES('note',1,101,1,'internal','internal','Synthetic note','note-command','note-command','2026-01-01');
    INSERT INTO ticket_drafts(id,organization_id,ticket_id,user_id,audience,body,created_at,updated_at)
      VALUES('draft',1,101,1,'internal','Synthetic note','2026-01-01','2026-01-01');
    INSERT INTO ticket_attachments(organization_id,ticket_id,original_name,stored_name,storage_key,mime_type,size_bytes,status,uploaded_by,audience,draft_id)
      VALUES(1,101,'public.txt','a','/a','text/plain',1,'ACTIVE',1,'ticket',NULL),
            (1,101,'internal.txt','b','/b','text/plain',1,'ACTIVE',1,'draft','draft'),
            (1,101,'draft.txt','c','/c','text/plain',1,'ACTIVE',1,'draft','draft');
    UPDATE ticket_attachments SET message_id='note', audience='internal', draft_id=NULL WHERE stored_name='b';
  `);
  for (const count of [2, 1]) {
    if (count === 1) f.sqlite.exec("INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES(1,1,'ticket.note.view')");
    const detail = await invoke(f.env, cookie, 'tickets/[ticketId]', 'GET');
    const { ticket, attachments } = await detail.json();
    assert.equal(attachments.length, count);
    const receipt = await invoke(f.env, cookie, 'tickets/[ticketId]', 'PATCH', {
      headers: { 'If-Match': ticket.etag }, body: { subject: 'Synthetic update ' + count },
    });
    assert.equal(receipt.status, 200, await receipt.clone().text());
    assert.equal((await receipt.json()).ticket.attachmentsCount, count);
  }
});
