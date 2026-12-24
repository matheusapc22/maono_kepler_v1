import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {PRODUCTION_APP_ORIGIN} from '../scripts/acceptance/production-acceptance-lib.mjs';
import {createEvidence350} from '../scripts/acceptance/central-350-evidence.mjs';

function fixture(t) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const op='12345678-4321-4000-8432-012345678901';
  const now=Math.floor(Date.now()/1000);
  const policy={managerId:1,recipientId:2,createKey:'a',ticketKey:'b',createHash:'c',ticketHash:'d',start:now-1,end:now+1200};
  const plan={policy,generation:4};
  const recipient={email:'owner@example.invalid',password:'only-a-fixture'};
  const env={MAONO_350_D1_READ_TOKEN:'synthetic',MAONO_350_RECIPIENT_JSON:JSON.stringify({recipient}),
    MODE:'run',SUITE:'central-350-pilot',GITHUB_JOB:'central-350',GITHUB_EVENT_NAME:'workflow_dispatch',
    CONFIRMATION:'RUN_PRODUCTION_ACCEPTANCE'};
  db.exec(`
    CREATE TABLE central_notice_settings(id INTEGER PRIMARY KEY,enabled INTEGER,generation INTEGER);
    INSERT INTO central_notice_settings VALUES(1,0,4);
    CREATE TABLE users(id INTEGER PRIMARY KEY,email TEXT,role TEXT,active INTEGER);
    INSERT INTO users VALUES(1,'manager@example.invalid','super_admin',1),(2,'owner@example.invalid','client',1);
    CREATE TABLE organizations(id INTEGER PRIMARY KEY,management_create_key TEXT,central_notice_epoch INTEGER,
      central_prepared_at TEXT,central_notice_cutoff_at TEXT,management_owner_id INTEGER,active INTEGER,
      storage_status TEXT,storage_error TEXT,management_actor_id INTEGER,management_action TEXT,management_request_id TEXT);
    CREATE TABLE organization_management_operations(id TEXT,actor_id INTEGER,idempotency_key TEXT,payload_hash TEXT,kind TEXT,payload_json TEXT,created_at TEXT);
    CREATE TABLE organization_management_operation_items(operation_id TEXT,item_index INTEGER,state TEXT,result_json TEXT,lease_token TEXT,lease_until TEXT);
    CREATE TABLE organization_users(id INTEGER PRIMARY KEY,organization_id INTEGER,user_id INTEGER,access_level TEXT);
    CREATE TABLE organization_deletions(organization_id INTEGER);
    CREATE TABLE organization_tickets(id INTEGER PRIMARY KEY,organization_id INTEGER,last_command_id TEXT,created_by INTEGER,assigned_to INTEGER,active INTEGER);
    CREATE TABLE ticket_commands(id TEXT,actor_user_id INTEGER,idempotency_key TEXT,organization_id INTEGER,operation TEXT,request_hash TEXT);
    CREATE TABLE ticket_events(id INTEGER PRIMARY KEY,organization_id INTEGER,ticket_id INTEGER,event_type TEXT,actor_user_id INTEGER,
      command_id TEXT,audience TEXT,metadata TEXT);
    CREATE TABLE ticket_command_outbox(id TEXT,organization_id INTEGER,ticket_id INTEGER,command_id TEXT,event_id INTEGER,
      event_type TEXT,payload TEXT,central_notice_epoch INTEGER,central_notice_global_epoch INTEGER,status TEXT,
      notification_attempts INTEGER,notification_completed_at TEXT,notification_lease_until TEXT,notification_token TEXT,
      notification_next_at TEXT,notification_error TEXT);
    CREATE TABLE ticket_notifications(id INTEGER PRIMARY KEY,outbox_id TEXT,event_id INTEGER,ticket_id INTEGER,
      organization_id INTEGER,recipient_id INTEGER,channel TEXT,audience TEXT);
    INSERT INTO ticket_notifications VALUES(20,'previous',12,96,9,8,'in_app','ticket');
    CREATE TABLE ticket_notification_candidates(outbox_id TEXT,recipient_id INTEGER,state TEXT);
    CREATE TABLE central_notice_recipient_preferences(membership_id INTEGER,enabled INTEGER);
  `);
  const state={calls:[],primary:true,auth:false,context:false,paused:false};
  const fetchImpl=async(url,req)=>{
    const path=new URL(url).pathname;
    if(path.endsWith('/query')){
      const {sql,params}=JSON.parse(req.body);
      assert.equal(req.headers.Authorization,'Bearer synthetic');
      assert.match(sql,/^(WITH|SELECT)\s/);
      assert.doesNotMatch(sql,/(?:\bUPDATE\b|\bDELETE\b|\bINSERT\b|;|only-a-fixture)/i);
      const values=[];
      const query=sql.replace(/\?(\d+)/g,(_,n)=>{values.push(params[Number(n)-1]);return '?';});
      const rows=db.prepare(query).all(...values);
      return Response.json({success:true,result:[{success:true,meta:{served_by_primary:state.primary,
        changes:0,changed_db:false,rows_written:0},results:rows}]});
    }
    assert.equal(url.origin,PRODUCTION_APP_ORIGIN);
    assert.equal(req.redirect,'error');
    assert.equal(req.headers.Origin,PRODUCTION_APP_ORIGIN);
    state.calls.push(req.method+' '+path);
    const data=req.body&&JSON.parse(req.body);
    const user={id:2,role:'owner',email:recipient.email};
    if(path==='/api/auth/login'){
      assert.deepEqual(data,recipient);
      state.auth=true;
      return Response.json({ok:true,authenticated:true,user},{headers:{'Set-Cookie':'maono_session=fake; Secure; HttpOnly'}});
    }
    assert.equal(req.headers.Cookie,'maono_session=fake');
    if(path==='/api/auth/logout') {state.auth=false;return Response.json({ok:true,authenticated:false});}
    if(path==='/api/session/active-organization'){
      assert.deepEqual(data,{organizationId:15});state.context=true;
    }
    if(path.startsWith('/api/session')) {
      if(!state.auth)return Response.json({authenticated:false,user:null});
      return Response.json({authenticated:true,user:{...user,role:state.context?'owner':'viewer'},
        activeOrganization:state.context?{id:15}:null,permissions:['ticket.view'],deniedPermissions:[]});
    }
    assert.equal(path,'/api/organizations/15/ticket-notifications');
    if(req.method==='PATCH'){
      assert.deepEqual(data,{receivesNotices:false});
      if(!state.fakePause)db.exec('INSERT INTO central_notice_recipient_preferences VALUES(18,0)');
      state.paused=true;
      return Response.json({ok:true,preference:{receivesNotices:false}});
    }
    return Response.json({ok:true,enabled:true,preference:{receivesNotices:!state.paused},
      items:[{ticketId:50,id:21,readAt:null}],nextCursor:null,unread:1});
  };
  const create=()=>createEvidence350(plan,env,{fetchImpl,sleep:async()=>{}});
  const evidence=create();
  const prepare=async()=>{
    assert.deepEqual(await evidence.check(),{baseline:20,generation:4});
    await evidence.login();
    db.exec(`UPDATE central_notice_settings SET enabled=1,generation=5;
      INSERT INTO organization_management_operations VALUES('${op}',1,'a','c','create',
       '[{"ownerEmail":"owner@example.invalid","centralSetup":"activate","centralCustomer":true}]',datetime('now'));
      INSERT INTO organization_management_operation_items VALUES('${op}',0,'pending',NULL,NULL,NULL);`);
    assert.equal((await evidence.accepted()).operationId,op);
    db.exec(`INSERT INTO organizations VALUES(15,'${op}:0',0,datetime('now'),datetime('now'),2,1,'READY',NULL,1,NULL,NULL);
      INSERT INTO organization_users VALUES(18,15,2,'owner');
      UPDATE organization_management_operation_items SET state='succeeded',result_json='{"id":15,"centralPrepared":true,"centralNoticesActivated":true}';`);
    assert.equal((await evidence.ready()).organizationId,15);
    db.exec(`INSERT INTO ticket_commands VALUES('cmd',1,'b',15,'ticket.created','d');
      INSERT INTO organization_tickets VALUES(50,15,'cmd',1,2,1);
      INSERT INTO ticket_events VALUES(51,15,50,'ticket.created',1,'cmd','ticket','{"centralOpeningV1":1}');
      INSERT INTO ticket_command_outbox VALUES('q',15,50,'cmd',51,'ticket.created',
        '{"centralEnrollment":"${op}:0"}',0,5,'pending',0,NULL,NULL,NULL,NULL,NULL);
      INSERT INTO ticket_notification_candidates VALUES('q',2,'pending');`);
    assert.equal((await evidence.ticket()).ticketId,50);
    db.exec(`UPDATE ticket_command_outbox SET status='delivered',notification_completed_at=datetime('now'),notification_attempts=1;
      UPDATE ticket_notification_candidates SET state='delivered';
      INSERT INTO ticket_notifications VALUES(21,'q',51,50,15,2,'in_app','ticket');`);
  };
  return {db,env,state,recipient,evidence,prepare,create};
}

test('physical delivery and GET agree, PATCH confirms pause by GET and primary, fresh closure sees managed deactivation',async t=>{
  const {db,state,evidence,prepare,create}=fixture(t);await prepare();
  const delivered=await evidence.delivered();
  assert.deepEqual(delivered,{organizationId:15,ticketId:50,noticeId:21,recipientId:2,notices:1,othersNew:0});
  const pause=await evidence.pause();assert.equal(pause.receivesNotices,false);
  await assert.rejects(evidence.pause());
  assert.equal(state.calls.filter(v=>v.startsWith('PATCH')).length,1);
  assert.equal((await evidence.logout()).sessionClosed,true);
  assert.doesNotMatch(JSON.stringify([delivered,pause]),/fake|example|fixture/);
  db.exec(`UPDATE central_notice_settings SET enabled=0,generation=6;
    UPDATE organizations SET active=0,storage_status='DISABLED',management_action='organization.paused',management_request_id='pause:0';
    INSERT INTO organization_management_operations VALUES('pause',1,'unused','hash','pause','[]',datetime('now'));
    INSERT INTO organization_management_operation_items VALUES('pause',0,'succeeded','{}',NULL,NULL);`);
  assert.deepEqual(await create().cleanup(),{organizationId:15,paused:true,unresolved:0});
  db.exec("UPDATE ticket_command_outbox SET status='processing'");
  await assert.rejects(create().cleanup(),{code:'CENTRAL_350_CLEANUP_PENDING'});
});

test('preflight requires primary evidence, cleanup without reservation performs only reads',async t=>{
  const {evidence,state}=fixture(t);
  state.primary=false;await assert.rejects(evidence.check(),{code:'CENTRAL_350_PRIMARY_EVIDENCE'});
  state.primary=true;assert.deepEqual(await evidence.cleanup(),{organizationId:null,paused:false,unresolved:0});
  assert.deepEqual(state.calls,[]);
});

test('reject additional or mismatched credentials before sending a password',async t=>{
  const {evidence,env,state,recipient}=fixture(t);await evidence.check();
  for(const invalid of [{recipient,manager:{}},{recipient:{...recipient,email:'manager@example.invalid'}}]) {
    env.MAONO_350_RECIPIENT_JSON=JSON.stringify(invalid);await assert.rejects(evidence.login());
  }
  assert.deepEqual(state.calls,[]);
});

test('a suppressed candidate, a foreign notice or a changed epoch fails even if outbox is delivered',async t=>{
  for(const bad of ["UPDATE ticket_notification_candidates SET state='suppressed'",
    "INSERT INTO ticket_notifications VALUES(22,'extra',54,99,9,8,'in_app','ticket')",
    "UPDATE ticket_command_outbox SET central_notice_global_epoch=2"]) {
    const {evidence,db,prepare}=fixture(t);await prepare();db.exec(bad);
    await assert.rejects(evidence.delivered());
  }
});

test('a successful PATCH and GET cannot hide a missing preference on the primary',async t=>{
  const {evidence,prepare,state}=fixture(t);await prepare();await evidence.delivered();
  state.fakePause=true;await assert.rejects(evidence.pause(),{code:'CENTRAL_350_PREFERENCE_PRIMARY'});
});
