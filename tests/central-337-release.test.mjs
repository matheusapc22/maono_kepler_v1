import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { persistenceFixture } from './helpers/project-persistence-fixture.mjs';
import { onRequest as manage } from '../functions/api/admin/organization-management/[[path]].js';
import { onRequest as tickets } from '../functions/api/organizations/[id]/tickets.js';
import { onRequest as intake } from '../functions/api/organizations/[id]/tickets/intake.js';
import { onRequest as permissions } from '../functions/api/organizations/[id]/tickets/[ticketId]/access.js';
import { onRequest as choose } from '../functions/api/session/active-organization.js';
import { onRequest as inbox } from '../functions/api/organizations/[id]/ticket-notifications.js';
import { createInput, requestHash } from '../functions/_lib/organization-management-contract.js';
import { denyPilotMutation } from '../functions/_lib/central-337-pilot.js';
import worker from '../workers/central-337-pilot.js';

const version = crypto.randomUUID();
const tick = async (env) => {
  const work = [];
  const entries = [];
  const original = console.log;
  try {
    console.log = text => entries.push(JSON.parse(text));
    worker.scheduled({ cron: '* * * * *', scheduledTime: Date.now() },
      { CF_VERSION_METADATA: { id: version }, ...env }, { waitUntil: p => work.push(p) });
    assert.equal(work.length, 1);
    await work[0];
    assert.equal(entries.length, 1);
    assert.equal(entries[0].versionId, version);
    return entries[0];
  } finally { console.log = original; }
};

test('337 dedicated Worker never falls back to CC07 or opens D1 with the closed release', async () => {
  assert.deepEqual(Object.keys(worker), ['scheduled']);
  let calls = 0;
  const env = { DB: { prepare() { calls++; throw Error('Unexpected D1'); } },
    MAONO_RUNTIME_ENV: 'production', MAONO_TICKET_SELECTIVE_ACCESS_ENABLED: 'true',
    MAONO_TICKET_NOTIFICATION_CONSUMER_ENABLED: 'false',
    MAONO_TICKET_NOTIFICATION_EPOCH_FENCE_ENABLED: 'true' };
  assert.equal((await tick(env)).claimed, 0);
  env.MAONO_TICKET_NOTIFICATION_CONSUMER_ENABLED = 'true';
  await assert.rejects(tick(env), /CENTRAL_PILOT_BATCH_FAILED/);
  env.MAONO_TICKET_NOTIFICATION_ACCEPTANCE_JSON = '{}';
  env.MAONO_TICKET_NOTIFICATION_EPOCH_FENCE_ENABLED = 'false';
  await assert.rejects(tick(env), /CENTRAL_PILOT_BATCH_FAILED/);
  assert.equal(calls, 0);
});

test('337 merged intake and ACL routes preserve the event consumed by the isolated scheduled entry', async t => {
  const network = t.mock.method(globalThis, 'fetch', () => { throw Error('No external network'); });
  const { db, env, headers, sqlCalls } = persistenceFixture(t);
  assert.equal(db.prepare('PRAGMA database_list').get().file, '');
  // Compose the integrated in-memory fixture only. No remote migration runner.
  for (const table of ['central_n1_organization_preparation','central_n2_notification_epoch','central_n2_recipient_preferences']) {
    db.exec(readFileSync(new URL('../scripts/migrations/candidates/' + table + '.sql', import.meta.url), 'utf8'));
  }
  db.exec("UPDATE users SET role='super_admin' WHERE id=1");
  db.exec("INSERT INTO ticket_command_backfills(organization_id,status,completed_at) VALUES (1,'ready',CURRENT_TIMESTAMP)");
  Object.assign(env, { MAONO_RUNTIME_ENV:'local', ORGANIZATION_MANAGEMENT_V1:'true',
    ADMIN_AUDIT_OPERATIONS_V1:'true', MAONO_TICKET_COMMANDS_ENABLED:'true',
    MAONO_TICKET_TRIAGE_ENABLED:'true', MAONO_TICKET_SELECTIVE_ACCESS_ENABLED:'true',
    MAONO_TICKET_REQUEST_INTAKE_ENABLED:'true' });
  const operations = '/api/admin/organization-management/operations';
  const call = async (handler, path, status, body, key, org, actor = 1, ticketId) => {
    const origin = 'https://offline.invalid';
    const request = new Request(origin + path, {
      method: !body ? 'GET' : handler === choose || handler === permissions ? 'PUT' : 'POST',
      headers: { ...headers(actor), 'Content-Type':'application/json', Origin:origin,
        'X-Maono-Management':'1', ...(key ? {'Idempotency-Key':key} : {}) },
      body: JSON.stringify(body),
    });
    const response = await handler({env, request, params:{id:String(org),ticketId:String(ticketId)}});
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify([path,response.status,result.code,result.error?.code]));
    return result;
  };
  const item = { name:'QA 337 integração', ownerEmail:'other@offline.invalid', centralCustomer:true };
  const create = {kind:'create', items:[item]};
  const prior = await call(manage, operations, 200, {kind:'create',items:[{...item,name:'QA anterior'}]}, crypto.randomUUID());
  const finish = async id => (await call(manage, operations+'/'+id+'/step', 200, {retry:false})).items[0];
  // Only the runtime selector changes. DB, HTTP and storage stay synthetic.
  env.MAONO_RUNTIME_ENV = 'production';
  await call(manage, operations, 403, create, crypto.randomUUID());
  const previous = await finish(prior.id);
  assert.equal(previous.state, 'succeeded');
  assert.equal(db.prepare('SELECT central_prepared_at FROM organizations WHERE id=?').get(previous.result.id).central_prepared_at,null);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM organization_management_operations').get().n,1);
  const body = {subject:'QA 337',description:'Fictício',category:'support',priority:'normal',assignedTo:2,
    demandNature:'question_request',expectedResult:'QA',context:'QA',impact:'team',urgency:'soon',
    priorityReason:'QA',triageAnswers:{},triageFormVersion:1};
  const start = db.prepare('SELECT unixepoch() AS epoch').get().epoch;
  const policy = {managerId:1, recipientId:2, createKey:crypto.randomUUID(), ticketKey:crypto.randomUUID(),
    createHash:await requestHash({kind:'create',items:[createInput(item,true)]}), ticketHash:await requestHash(body),
    start, end:start+600, acceptNew:true};
  Object.assign(env, { MAONO_TICKET_ONBOARDING_ENABLED:'true', MAONO_TICKET_NOTIFICATION_AUTO_ACTIVATE_ENABLED:'true',
    MAONO_TICKET_NOTIFICATION_EPOCH_FENCE_ENABLED:'true', MAONO_TICKET_NOTIFICATIONS_ENABLED:'true',
    MAONO_CENTRAL_337_PILOT_JSON:JSON.stringify(policy) });
  db.exec('UPDATE central_notice_settings SET enabled=1 WHERE id=1');
  const on = {...env, MAONO_TICKET_NOTIFICATION_CONSUMER_ENABLED:'true'};
  const reads = sqlCalls.length;
  await assert.rejects(tick(on), /CENTRAL_PILOT_BATCH_FAILED/);
  assert.equal(sqlCalls.length,reads);
  const operation = await call(manage,operations,200,create,policy.createKey);
  env.MAONO_CENTRAL_337_PILOT_JSON = JSON.stringify({...policy,acceptNew:false});
  const result = await finish(operation.id);
  assert.equal(result.state,'succeeded',result.code);
  const org = result.result.id;
  assert.equal(result.result.centralNoticesActivated,true);
  const root = '/api/organizations/'+org+'/tickets';
  const simple = {intakeFormVersion:1,subject:'QA relato',description:'Sintético',priority:'normal',category:'map',
    requestIntake:{demandNature:'question_request',expectedResult:'Preservar relato',impact:'team'}};
  await call(intake, root+'/intake',403,simple,policy.ticketKey,org);
  const ordinary = await call(intake,'/api/organizations/1/tickets/intake',201,simple,crypto.randomUUID(),1);
  assert.equal(ordinary.ticket.requestIntake.expectedResult,'Preservar relato');
  assert.equal(db.prepare('SELECT central_notice_global_epoch FROM ticket_command_outbox WHERE organization_id=1').get().central_notice_global_epoch,null);
  const {ticket} = await call(tickets,root,201,body,policy.ticketKey,org);
  const original = db.prepare('SELECT last_command_id FROM organization_tickets WHERE id=?').get(ticket.id).last_command_id;
  assert.ok(original);
  await call(permissions,root+'/'+ticket.id+'/access',403,{visibility:'organization'},null,org,1,ticket.id);
  assert.equal(db.prepare('SELECT last_command_id FROM organization_tickets WHERE id=?').get(ticket.id).last_command_id,original);
  const report = await tick({...env, MAONO_TICKET_NOTIFICATION_CONSUMER_ENABLED:'true'});
  assert.deepEqual([report.claimed,report.delivered,report.failed],[1,1,0]);
  assert.deepEqual(db.prepare('SELECT organization_id,ticket_id,recipient_id,channel FROM ticket_notifications').all()
    .map(row => Object.values(row)),[[org,ticket.id,2,'in_app']]);
  assert.equal(db.prepare('SELECT state FROM ticket_notification_candidates WHERE recipient_id=2').get().state,'delivered');
  await call(choose,'/api/session/active-organization',200,{organizationId:org},null,org,2);
  const page = await call(inbox,'/api/organizations/'+org+'/ticket-notifications',200,undefined,null,org,2);
  assert.deepEqual(page.items.map(i=>i.ticketId),[ticket.id]);
  assert.equal(network.mock.calls.length,0);
});

test('337 partial rollback with missing bindings keeps the original enrolled target locked', async t => {
  const { db, env: { DB } } = persistenceFixture(t);
  // A saved operation from the active revision, with a different unmarked control.
  db.exec(`INSERT INTO organization_management_operations(id,actor_id,idempotency_key,payload_hash,kind,payload_json)
    VALUES('prior',1,'saved','saved','create','[{"centralCustomer":true,"centralSetup":"activate"}]')`);
  db.exec("UPDATE organizations SET management_create_key='prior:0' WHERE id=1");
  for (const settings of [{}, {MAONO_RUNTIME_ENV:'production', MAONO_TICKET_NOTIFICATION_EPOCH_FENCE_ENABLED:'true'}]) {
    const env = { DB, ...settings };
    await assert.rejects(denyPilotMutation(DB,env,1), {code:'CENTRAL_PILOT_DENIED'});
    await denyPilotMutation(DB,env,2);
  }
});
