import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { persistenceFixture } from './helpers/project-persistence-fixture.mjs';
import { onRequest as inbox } from '../functions/api/organizations/[id]/ticket-notifications.js';
import { requestHash } from '../functions/_lib/organization-management-contract.js';
import { executeTicketCreate } from '../functions/_lib/ticket-commands.js';
import { consumeTicketNotifications } from '../functions/_lib/ticket-notifications.js';
import { reconcileStoppedPilot } from '../functions/_lib/central-337-pilot.js';

async function fixture(t) {
  t.mock.method(globalThis, 'fetch', () => { throw Error('No network'); });
  const hooks={};
  const {db,env,headers}=persistenceFixture(t,hooks);
  assert.equal(db.prepare('PRAGMA database_list').get().file,'');
  for (const table of ['central_n1_organization_preparation','central_n2_notification_epoch','central_n2_recipient_preferences']) {
    db.exec(readFileSync(new URL('../scripts/migrations/candidates/'+table+'.sql',import.meta.url),'utf8'));
  }
  // The pilot customer has already succeeded. Account 2 owns org 2.
  const body={subject:'QA entrega',description:'Fictício',category:'support',priority:'normal',assignedTo:2,
    demandNature:'question_request',expectedResult:'QA',context:'QA',impact:'team',urgency:'soon',
    priorityReason:'QA',triageAnswers:{},triageFormVersion:1};
  const start=db.prepare('SELECT unixepoch() AS epoch').get().epoch;
  const item={centralCustomer:true,centralSetup:'activate',ownerEmail:'other@offline.invalid'};
  const policy={start,end:start+600,managerId:1,recipientId:2,acceptNew:false,
    createKey:crypto.randomUUID(),ticketKey:crypto.randomUUID(),
    createHash:await requestHash(item),ticketHash:await requestHash(body)};
  db.prepare(`INSERT INTO organization_management_operations(id,actor_id,idempotency_key,payload_hash,kind,payload_json)
    VALUES('qa',1,?,?,'create',?)`).run(policy.createKey,policy.createHash,JSON.stringify([item]));
  db.exec(`UPDATE users SET role='super_admin' WHERE id=1;
    INSERT INTO organization_management_operation_items(operation_id,item_index,state,result_json)
      VALUES('qa',0,'succeeded','{"id":2,"centralPrepared":true,"centralNoticesActivated":true}');
    UPDATE organizations SET management_create_key='qa:0',management_owner_id=2,
      central_prepared_at=CURRENT_TIMESTAMP, central_notice_cutoff_at=CURRENT_TIMESTAMP WHERE id=2;
    UPDATE central_notice_settings SET enabled=1 WHERE id=1`);
  Object.assign(env,{MAONO_RUNTIME_ENV:'local',MAONO_TICKET_ONBOARDING_ENABLED:'true',
    MAONO_TICKET_COMMANDS_ENABLED:'true',MAONO_TICKET_TRIAGE_ENABLED:'true',
    MAONO_TICKET_SELECTIVE_ACCESS_ENABLED:'true',MAONO_TICKET_NOTIFICATION_EPOCH_FENCE_ENABLED:'true',
    MAONO_TICKET_NOTIFICATIONS_ENABLED:'true',MAONO_TICKET_NOTIFICATION_CONSUMER_ENABLED:'false',
    MAONO_CENTRAL_337_PILOT_JSON:JSON.stringify(policy)});
  const patch=async (value,status=200,user=2,org=2) => {
    const origin='https://offline.invalid';
    const request=new Request(origin+'/api/organizations/'+org+'/ticket-notifications',{
      method:'PATCH',headers:{...headers(user), Origin:origin,'Content-Type':'application/json'},
      body:JSON.stringify(typeof value==='boolean'?{receivesNotices:value}:value)});
    const response=await inbox({env,request,params:{id:String(org)}});
    const result=await response.json();
    assert.equal(response.status,status,result.code);
    if(status===200) assert.deepEqual(result.preference,{receivesNotices:value});
  };
  const create=()=>executeTicketCreate(env,2,{id:1,role:'super_admin'},body,
    new Request('https://offline.invalid/api/organizations/2/tickets',{method:'POST',headers:{'Idempotency-Key':policy.ticketKey}}));
  const tick=()=>consumeTicketNotifications({...env,MAONO_TICKET_NOTIFICATION_CONSUMER_ENABLED:'true'});
  const state=()=>db.prepare('SELECT state FROM ticket_notification_candidates').get()?.state;
  const enabled=()=>db.prepare('SELECT enabled FROM central_notice_recipient_preferences').get()?.enabled;
  return {db,env,policy,hooks,patch,create,tick,state,enabled};
}

test('337 pilot preference is scoped to the active owner, window, organization and live ticket.view', async t=>{
  const {db,env,policy,hooks,patch,enabled}=await fixture(t);
  await patch(false,403,1);
  await patch({action:'dismiss',id:1,version:1},403);
  await patch({read:true,id:1},403);
  db.exec(`INSERT INTO organization_users(organization_id,user_id,access_level) VALUES(1,2,'owner');
    UPDATE sessions SET active_organization_id=1 WHERE user_id=2`);
  await patch(false,403,2,1);
  db.exec('UPDATE sessions SET active_organization_id=2 WHERE user_id=2');
  env.MAONO_CENTRAL_337_PILOT_JSON=JSON.stringify({...policy,start:policy.start-1,end:policy.start});
  await patch(false,403);
  env.MAONO_CENTRAL_337_PILOT_JSON=JSON.stringify(policy);
  hooks.beforeBatch=()=>db.exec(`INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES(2,2,'ticket.view')`);
  await patch(false,403);
  delete hooks.beforeBatch;
  await patch(false,403);
  db.exec('DELETE FROM user_permission_denials');
  hooks.beforeBatch=()=>db.exec('UPDATE central_notice_settings SET enabled=0');
  await patch(false,403);
  assert.equal(enabled(),undefined);
});

test('337 pause, resume and replay cannot deliver tickets opened before or during the pause',async t=>{
  for (const pausedFirst of [false,true]) {
    await t.test(pausedFirst?'opening while paused':'opening just before pause',async t=>{
      const {db,hooks,patch,create,tick,state,enabled}=await fixture(t);
      if (!pausedFirst) await create();
      await patch(false);
      if (pausedFirst) await create();
      assert.equal(enabled(),0);
      hooks.beforeBatch=()=>db.exec(`INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES(2,2,'ticket.view')`);
      await patch(true,403);
      assert.equal(enabled(),0);
      assert.equal(state(),'pending');
      delete hooks.beforeBatch;
      db.exec('DELETE FROM user_permission_denials');
      await patch(true);
      assert.equal(state(),'suppressed');
      await patch(true);
      assert.equal(enabled(),1);
      const report=await tick();
      assert.deepEqual([report.claimed,report.suppressed,report.delivered],[1,1,0]);
      assert.equal((await tick()).claimed,0);
      assert.equal(db.prepare('SELECT count(*) AS n FROM ticket_notifications').get().n,0);
    });
  }
});

test('337 a fresh opening after resume delivers once and pause does not delete it', async t=>{
  const {db,patch,create,tick,state}=await fixture(t);
  await patch(false);
  await patch(true);
  await create();
  assert.equal((await tick()).delivered,1);
  await patch(false);
  await patch(true);
  assert.equal(state(),'delivered');
  assert.equal((await tick()).delivered,0);
  assert.deepEqual(db.prepare('SELECT recipient_id,channel FROM ticket_notifications').all().map(Object.values),[[2,'in_app']]);
});

test('337 stopped processing accepts a suppressed candidate only if no physical notice exists',async t=>{
  const {db,env,policy,patch,create,state}=await fixture(t);
  await create();
  const token=crypto.randomUUID();
  const observed=db.prepare(`UPDATE ticket_command_outbox SET status='processing',
    notification_token=?,notification_attempts=1,notification_lease_until=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    RETURNING id,event_id AS eventId,notification_attempts AS attempts,notification_token AS token,
    notification_lease_until AS leaseUntil`).get(token);
  await patch(false);
  await patch(true);
  assert.equal(state(),'suppressed');
  const end=db.prepare('SELECT unixepoch() AS epoch').get().epoch+1;
  env.MAONO_CENTRAL_337_PILOT_JSON=JSON.stringify({...policy,end});
  await wait(Math.max(0,end*1000-Date.now()+10));
  db.exec(`INSERT INTO ticket_notifications(outbox_id,organization_id,ticket_id,event_id,recipient_id,audience,created_at)
    SELECT id,organization_id,ticket_id,event_id,2,'ticket',CURRENT_TIMESTAMP FROM ticket_command_outbox`);
  await assert.rejects(reconcileStoppedPilot(env,observed),/CHECK constraint/);
  assert.equal(db.prepare('SELECT status FROM ticket_command_outbox').get().status,'processing');
  db.exec('DELETE FROM ticket_notifications');
  await assert.rejects(reconcileStoppedPilot(env,{...observed,token:crypto.randomUUID()}),/CHECK constraint/);
  assert.deepEqual(await reconcileStoppedPilot(env,observed),{suppressed:1,delivered:0});
  assert.deepEqual(await reconcileStoppedPilot(env,observed),{suppressed:0,delivered:0});
});
