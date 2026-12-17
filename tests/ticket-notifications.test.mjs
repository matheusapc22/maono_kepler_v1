import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createTicketCommandDb,COMMAND_ACTORS} from './helpers/ticket-command-db.mjs';
import {executeTicketCreate} from '../functions/_lib/ticket-commands.js';
import {createTicketMessage,resolveTicketConversationContext} from '../functions/_lib/ticket-conversations.js';
import {consumeTicketNotifications,listTicketNotifications,markTicketNotification,changeTicketNotification,notificationReady,
 notificationOperations,retryTicketNotification} from '../functions/_lib/ticket-notifications.js';
import {onRequest} from '../functions/api/organizations/[id]/ticket-notifications.js';
import {onRequest as operationsHttp} from '../functions/api/organizations/[id]/ticket-notifications/operations.js';
const source=p=>readFileSync(new URL(p,import.meta.url),'utf8');
const payload={subject:'CC07 privado',description:'Teste local',category:'support',priority:'normal',assignedTo:2,
 demandNature:'question_request',expectedResult:'Notificação',context:'Teste',impact:'team',urgency:'soon',priorityReason:'',triageAnswers:{},triageFormVersion:1};
const request=key=>new Request('https://cc07.test/tickets',{method:'POST',headers:{'Idempotency-Key':key,'Content-Type':'application/json'}});
async function fixture(t,{schema=true,recipientState=false}={}) {
 const db=await createTicketCommandDb(t);
 db.sqlite.exec(source('../migrations/0027_ticket_selective_access.sql'));
 db.sqlite.exec(source('../migrations/0028_ticket_conversations.sql'));
 if(schema)db.sqlite.exec(source('../migrations/0030_ticket_notifications.sql'));
 if(recipientState)db.sqlite.exec(source('../migrations/0041_ticket_notification_recipient_state.sql'));
 Object.assign(db.env,{MAONO_TICKET_NOTIFICATION_ORGANIZATION_IDS:'1,2',MAONO_RUNTIME_ENV:'local',MAONO_TICKET_SELECTIVE_ACCESS_ENABLED:'true',MAONO_TICKET_CONVERSATIONS_ENABLED:'true',
 MAONO_TICKET_NOTIFICATIONS_ENABLED:'true',MAONO_TICKET_NOTIFICATION_CONSUMER_ENABLED:'true',MAONO_TICKET_NOTIFICATION_START_AT:'2026-01-01T00:00:00.000Z'});
 const {ticket}=await executeTicketCreate(db.env,1,COMMAND_ACTORS.owner,payload,request('create'));
 return {db,ticket,env:db.env};
}
const peer=COMMAND_ACTORS.peer;
async function inbox(env,user=peer,opts={}) {return listTicketNotifications(env,1,user,opts);}

test('recipient state migration preserves history and supports audited reversible deletion',async t=>{
 const {db,env}=await fixture(t,{recipientState:true});
 await consumeTicketNotifications(env);
 const ledger=JSON.stringify({events:db.rows('ticket_events'),outbox:db.rows('ticket_command_outbox'),candidates:db.rows('ticket_notification_candidates')});
 let page=await inbox(env); const id=page.items[0].id;
 assert.equal(page.recipientState,true);assert.equal(page.unread,1);
 const before=db.snapshot();await inbox(env);assert.deepEqual(db.snapshot(),before,'opening the board is read-only');
 await changeTicketNotification(env,1,peer,id,'read',1);
 page=await inbox(env);assert.equal(page.unread,0);assert.equal(page.items[0].version,2);
 await changeTicketNotification(env,1,peer,id,'dismiss',2);
 assert.equal((await inbox(env)).items.length,0);
 const deleted=await inbox(env,peer,{folder:'deleted'});assert.equal(deleted.items[0].version,3);
 assert.equal(deleted.unread,0);assert.ok(deleted.items[0].readAt);
 const snap=db.snapshot();
 assert.equal((await changeTicketNotification(env,1,peer,id,'dismiss',2)).replayed,true);
 assert.deepEqual(db.snapshot(),snap,'lost response retry must not duplicate audit or timestamp');
 await changeTicketNotification(env,1,peer,id,'restore',3);
 page=await inbox(env);assert.equal(page.items.length,1);assert.equal(page.items[0].version,4);assert.equal(page.unread,0);
 assert.equal(JSON.stringify({events:db.rows('ticket_events'),outbox:db.rows('ticket_command_outbox'),candidates:db.rows('ticket_notification_candidates')}),ledger);
 assert.deepEqual(db.rows('audit_logs').filter(r=>r.action.startsWith('ticket.notification.')).map(r=>r.action),['ticket.notification.read','ticket.notification.dismiss','ticket.notification.restore']);
});

test('recipient updates reject stale intent and rollback atomically without erasing other recipients',async t=>{
 const {db,env}=await fixture(t,{recipientState:true});await consumeTicketNotifications(env);
 const id=(await inbox(env)).items[0].id;
 await assert.rejects(()=>changeTicketNotification(env,1,COMMAND_ACTORS.owner,id,'dismiss',1),e=>e.code==='TICKET_NOTIFICATION_NOT_FOUND');
 await assert.rejects(()=>changeTicketNotification(env,2,peer,id,'dismiss',1),e=>e.status===403);
 await changeTicketNotification(env,1,peer,id,'read',1);
 await assert.rejects(()=>changeTicketNotification(env,1,peer,id,'dismiss',1),e=>e.code==='TICKET_NOTIFICATION_CONFLICT');
 const before=db.snapshot();db.failNextBatchAt(1);
 await assert.rejects(()=>changeTicketNotification(env,1,peer,id,'dismiss',2));assert.deepEqual(db.snapshot(),before);
 await changeTicketNotification(env,1,peer,id,'dismiss',2);
 await assert.rejects(()=>markTicketNotification(env,1,peer,id,true),e=>e.code==='TICKET_NOTIFICATION_NOT_FOUND');
 db.sqlite.exec('DELETE FROM organization_users WHERE organization_id=1 AND user_id=2');
 await assert.rejects(()=>inbox(env,peer,{folder:'deleted'}),e=>e.code==='TICKET_NOTIFICATION_FORBIDDEN');
 await assert.rejects(()=>changeTicketNotification(env,1,peer,id,'restore',3),e=>e.code==='TICKET_NOTIFICATION_FORBIDDEN');
 assert.ok(db.rows('ticket_notifications')[0].dismissed_at);
});

test('old schema remains readable but reversible actions fail closed until migration',async t=>{
 const {env}=await fixture(t);await consumeTicketNotifications(env);const page=await inbox(env);
 assert.equal(page.recipientState,false);
 await assert.rejects(()=>changeTicketNotification(env,1,peer,page.items[0].id,'dismiss',1),e=>e.code==='TICKET_NOTIFICATION_RECIPIENT_SCHEMA_REQUIRED');
 await assert.rejects(()=>inbox(env,peer,{folder:'deleted'}),e=>e.code==='TICKET_NOTIFICATION_RECIPIENT_SCHEMA_REQUIRED');
});

test('snapshot at enqueue excludes author and delivers once, with authorized unread/read',async t=>{
 const {db,env}=await fixture(t);
 assert.deepEqual(db.rows('ticket_notification_candidates').map(r=>r.recipient_id),[2]);
 assert.equal((await consumeTicketNotifications(env)).delivered,1);
 assert.equal((await consumeTicketNotifications(env)).claimed,0);
 const page=await inbox(env);assert.equal(page.unread,1);assert.equal(page.items.length,1);
 await markTicketNotification(env,1,peer,page.items[0].id,true);
 await markTicketNotification(env,1,peer,page.items[0].id,true);
 assert.equal((await inbox(env)).unread,0);
 await markTicketNotification(env,1,peer,page.items[0].id,false);assert.equal((await inbox(env)).unread,1);
 assert.equal(db.rows('ticket_notifications')[0].channel,'in_app');
});
test('OFF performs no database work and missing schema fails closed',async t=>{
 assert.deepEqual(await consumeTicketNotifications({}),{enabled:false,claimed:0});
 assert.equal((await listTicketNotifications({},1,peer)).enabled,false);
 const {env}=await fixture(t,{schema:false});
 await assert.rejects(()=>notificationReady(env),e=>e.code==='TICKET_NOTIFICATION_SCHEMA_OUTDATED');
});

test('consumer shutdown preserves pending events while commands and inbox remain enabled',async t=>{
 const {db,env}=await fixture(t);
 env.MAONO_TICKET_NOTIFICATION_CONSUMER_ENABLED='false';
 const before=db.snapshot();
 assert.deepEqual(await consumeTicketNotifications(env),{enabled:false,claimed:0});
 assert.deepEqual(db.snapshot(),before);
 assert.equal((await inbox(env)).enabled,true);
 assert.equal(String(env.MAONO_TICKET_COMMANDS_ENABLED),'true');
 assert.equal(env.MAONO_TICKET_SELECTIVE_ACCESS_ENABLED,'true');
});

test('inbox shutdown does not stop the independently enabled consumer',async t=>{
 const {db,env}=await fixture(t);
 env.MAONO_TICKET_NOTIFICATIONS_ENABLED='false';
 assert.equal((await consumeTicketNotifications(env)).delivered,1);
 const before=db.snapshot();
 assert.equal((await inbox(env)).enabled,false);
 assert.deepEqual(db.snapshot(),before);
 assert.equal(db.rows('ticket_notifications').length,1);
 env.MAONO_TICKET_NOTIFICATIONS_ENABLED='true';
 assert.equal((await inbox(env)).unread,1);
});

test('command notifications work without enabling conversations',async t=>{
 const {env}=await fixture(t);
 env.MAONO_TICKET_CONVERSATIONS_ENABLED='false';
 await executeTicketCreate(env,1,COMMAND_ACTORS.owner,payload,request('commands-only'));
 assert.equal((await consumeTicketNotifications(env)).delivered,2);
 assert.equal((await inbox(env)).unread,2);
 assert.equal(String(env.MAONO_TICKET_COMMANDS_ENABLED),'true');
});

test('excluded organization preserves all candidate, pending and exhausted lease rows',async t=>{
 const {db,env}=await fixture(t);
 // Keep each synthetic creator below the real command rate limit.
 for(let i=0;i<12;i++)await executeTicketCreate(env,1,i<8?COMMAND_ACTORS.owner:peer,
  {...payload,assignedTo:i<8?2:1},request('excluded-'+i));
 db.sqlite.exec("UPDATE ticket_command_outbox SET status='processing',notification_attempts=5,notification_token='expired-local-worker',notification_lease_until='2026-01-01T00:00:00.000Z' WHERE id IN (SELECT id FROM ticket_command_outbox ORDER BY id LIMIT 4)");
 assert.equal(db.rows('ticket_command_outbox').length,13);
 assert.equal(db.rows('ticket_notification_candidates').length,13);
 env.MAONO_TICKET_NOTIFICATION_ORGANIZATION_IDS='2';
 const before=db.snapshot();
 assert.equal((await consumeTicketNotifications(env,{batchSize:25})).claimed,0);
 assert.deepEqual(db.snapshot(),before);
 assert.equal((await inbox(env)).enabled,false);
 assert.deepEqual(db.snapshot(),before);
});

test('cutoff preserves excluded historical pending and exhausted lease rows',async t=>{
 const {db,env}=await fixture(t);
 await executeTicketCreate(env,1,COMMAND_ACTORS.owner,payload,request('old-exhausted'));
 db.sqlite.exec("UPDATE ticket_command_outbox SET status='processing',notification_attempts=5,notification_token='expired-local-worker',notification_lease_until='2026-01-01T00:00:00.000Z' WHERE id IN (SELECT id FROM ticket_command_outbox ORDER BY id LIMIT 1)");
 env.MAONO_TICKET_NOTIFICATION_START_AT='2099-01-01T00:00:00.000Z';
 const before=db.snapshot();
 assert.equal((await consumeTicketNotifications(env)).claimed,0);
 assert.deepEqual(db.snapshot(),before);
});
test('requires access flag and a fixed valid cutoff',async t=>{
 const {env}=await fixture(t);env.MAONO_TICKET_NOTIFICATION_START_AT='';
 await assert.rejects(()=>consumeTicketNotifications(env),e=>e.code==='TICKET_NOTIFICATION_START_REQUIRED');
 env.MAONO_TICKET_NOTIFICATION_START_AT='2026-01-01T00:00:00.000Z';env.MAONO_TICKET_SELECTIVE_ACCESS_ENABLED='false';
 await assert.rejects(()=>inbox(env),e=>e.code==='TICKET_NOTIFICATION_ACCESS_REQUIRED');
});
test('rollback leaves neither command, event, outbox nor candidate',async t=>{
 const {db,env}=await fixture(t);const snap=db.snapshot();db.failNextBatchAt(5);
 await assert.rejects(()=>executeTicketCreate(env,1,COMMAND_ACTORS.owner,payload,request('rollback')));
 assert.deepEqual(db.snapshot(),snap);
});
test('two consumers claim a single event once',async t=>{
 const {db,env}=await fixture(t);
 const reports=await Promise.all([consumeTicketNotifications(env),consumeTicketNotifications(env)]);
 assert.equal(reports.reduce((n,r)=>n+r.claimed,0),1);assert.equal(db.rows('ticket_notifications').length,1);
});
test('CT24 atomic batch failure leaves no delivery; retry succeeds',async t=>{
 const {db,env}=await fixture(t);db.failNextBatchAt(1);
 const report=await consumeTicketNotifications(env);assert.equal(report.retried,1);
 assert.equal(db.rows('ticket_notifications').length,0);assert.equal(db.rows('ticket_command_outbox')[0].status,'pending');
 assert.equal((await consumeTicketNotifications(env)).claimed,0);
 db.sqlite.exec('UPDATE ticket_command_outbox SET notification_next_at=NULL');
 await consumeTicketNotifications(env);assert.equal(db.rows('ticket_notifications').length,1);
});
test('CT24 simulated lost ACK replays without visible duplication',async t=>{
 const {db,env}=await fixture(t);await consumeTicketNotifications(env);
 db.sqlite.exec("UPDATE ticket_command_outbox SET status='processing',notification_token='dead',notification_lease_until='2026-01-01T00:00:00.000Z'");
 await consumeTicketNotifications(env);assert.equal(db.rows('ticket_notifications').length,1);
});
test('old worker is fenced after lease is reclaimed before its commit',async t=>{
 const {db,env}=await fixture(t);
 db.beforeNextBatch(sqlite=>sqlite.exec("UPDATE ticket_command_outbox SET notification_token='new-worker'"));
 const report=await consumeTicketNotifications(env);assert.equal(report.lostLease,1);assert.equal(db.rows('ticket_notifications').length,0);
 assert.equal(db.rows('ticket_command_outbox')[0].notification_token,'new-worker');
});
test('expired lease cannot ACK even without another worker',async t=>{
 const {db,env}=await fixture(t);const base=Date.now();let clock=base;
 // Advance at the real delivery boundary, not after an implementation-specific
 // number of clock reads (policy validation also reads the clock).
 const originalPrepare=db.env.DB.prepare.bind(db.env.DB);
 db.env.DB.prepare=(sql)=>{if(sql.includes('SELECT e.audience,e.event_type'))clock=base+121000;return originalPrepare(sql);};
 await consumeTicketNotifications(env,{now:()=>clock});
 assert.equal(db.rows('ticket_notifications').length,0);
});

test('production always rejects QA9 scope even when a configuration includes it',async t=>{
 const {db,env}=await fixture(t);env.MAONO_RUNTIME_ENV='production';env.MAONO_TICKET_NOTIFICATION_ORGANIZATION_IDS='1,9';
 const before=db.snapshot();await assert.rejects(()=>consumeTicketNotifications(env),e=>e.code==='TICKET_NOTIFICATION_QA_EXCLUDED');assert.deepEqual(db.snapshot(),before);
});

test('bounded Worker policy excludes foreign activity and honors time/attempt limits',async t=>{
 const {db,env,ticket}=await fixture(t);const runId='11111111-1111-4111-8111-111111111111';const start='2026-01-01T00:00:00.000Z',end='2026-01-01T03:30:00.000Z';
 const policy={runId,organizationId:1,managerId:1,startAt:start,endAt:end,maxEvents:2,maxAttempts:1,batchSize:1};
 env.MAONO_TICKET_NOTIFICATION_ORGANIZATION_IDS='1';env.MAONO_TICKET_NOTIFICATION_ACCEPTANCE_JSON=JSON.stringify(policy);
 let before=db.snapshot();assert.equal((await consumeTicketNotifications(env,{now:()=>Date.parse(end)})).windowClosed,true);assert.deepEqual(db.snapshot(),before);
 await assert.rejects(()=>consumeTicketNotifications(env,{now:()=>Date.parse(start)+1000}),e=>e.code==='TICKET_NOTIFICATION_ACCEPTANCE_DRIFT');assert.deepEqual(db.snapshot(),before);
 db.sqlite.prepare('UPDATE organization_tickets SET subject=?,created_at=? WHERE id=?').run('QA-CC07-'+runId,start,ticket.id);
 assert.equal((await consumeTicketNotifications(env,{now:()=>Date.parse(start)+1000})).delivered,1);
 db.sqlite.exec("UPDATE ticket_command_outbox SET status='pending',notification_next_at=NULL");before=db.snapshot();
 assert.equal((await consumeTicketNotifications(env,{now:()=>Date.parse(start)+2000})).claimed,0);assert.deepEqual(db.snapshot(),before);
});
test('CT25 revoked private ACL suppresses delivery',async t=>{
 const {db,env,ticket}=await fixture(t);
 db.sqlite.prepare("UPDATE organization_tickets SET visibility='private' WHERE id=?").run(ticket.id);
 const report=await consumeTicketNotifications(env);assert.equal(report.suppressed,1);assert.equal(db.rows('ticket_notifications').length,0);
});
test('CT25 revocation after delivery hides items and unread count, denies read mutation',async t=>{
 const {db,env,ticket}=await fixture(t);await consumeTicketNotifications(env);
 const id=(await inbox(env)).items[0].id;
 db.sqlite.prepare("UPDATE organization_tickets SET visibility='private' WHERE id=?").run(ticket.id);
 assert.equal((await inbox(env)).unread,0);assert.equal((await inbox(env)).items.length,0);
 await assert.rejects(()=>markTicketNotification(env,1,peer,id,true),e=>e.status===404);
});
test('membership revocation and inactive user deny inbox even for owner',async t=>{
 const {db,env}=await fixture(t);await consumeTicketNotifications(env);
 db.sqlite.exec('DELETE FROM organization_users WHERE organization_id=1 AND user_id=2');
 await assert.rejects(()=>inbox(env),e=>e.status===403);
});
test('other organization/user cannot enumerate or mark another inbox',async t=>{
 const {env}=await fixture(t);await consumeTicketNotifications(env);const id=(await inbox(env)).items[0].id;
 assert.equal((await inbox(env,COMMAND_ACTORS.owner)).items.length,0);
 await assert.rejects(()=>listTicketNotifications(env,2,peer),e=>e.status===403);
 await assert.rejects(()=>markTicketNotification(env,1,COMMAND_ACTORS.owner,id,true),e=>e.status===404);
});
test('snapshot does not add a replacement assignee during retry',async t=>{
 const {db,env,ticket}=await fixture(t);db.sqlite.prepare('UPDATE organization_tickets SET assigned_to=3 WHERE id=?').run(ticket.id);
 await consumeTicketNotifications(env);assert.deepEqual(db.rows('ticket_notifications').map(r=>r.recipient_id),[2]);
});
test('historical events before cutoff are not delivered',async t=>{
 const {db,env}=await fixture(t);env.MAONO_TICKET_NOTIFICATION_START_AT='2099-01-01T00:00:00.000Z';
 assert.equal((await consumeTicketNotifications(env)).claimed,0);assert.equal(db.rows('ticket_notifications').length,0);
});
test('migration does not backfill old outbox rows',async t=>{
 const {db,env}=await fixture(t,{schema:false});db.sqlite.exec(source('../migrations/0030_ticket_notifications.sql'));
 assert.equal(db.rows('ticket_notification_candidates').length,0);assert.equal((await consumeTicketNotifications(env)).claimed,0);
 assert.equal(db.sqlite.prepare('PRAGMA quick_check').get().quick_check,'ok');assert.equal(db.sqlite.prepare('PRAGMA foreign_key_check').all().length,0);
});
test('CT25 five failures enter failed queue; owner cannot retry, super admin can with audit',async t=>{
 const {db,env}=await fixture(t);
 for(let i=0;i<5;i++){db.failNextBatchAt(0);db.sqlite.exec('UPDATE ticket_command_outbox SET notification_next_at=NULL');await consumeTicketNotifications(env);}
 const row=db.rows('ticket_command_outbox')[0];assert.equal(row.status,'failed');assert.equal(row.notification_attempts,5);
 await assert.rejects(()=>retryTicketNotification(env,1,peer,row.id),e=>e.status===403);
 const admin={...COMMAND_ACTORS.owner,role:'super_admin'};
 assert.equal((await notificationOperations(env,1,admin)).failures.length,1);
 await retryTicketNotification(env,1,admin,row.id);
 assert.equal(db.rows('audit_logs').filter(r=>r.action==='ticket.notification.retried').length,1);
 await consumeTicketNotifications(env);assert.equal(db.rows('ticket_notifications').length,1);
});
test('crash at final attempt becomes failed instead of infinitely reclaiming',async t=>{
 const {db,env}=await fixture(t);
 db.sqlite.exec("UPDATE ticket_command_outbox SET status='processing',notification_attempts=5,notification_lease_until='2026-01-01T00:00:00.000Z'");
 const report=await consumeTicketNotifications(env);
 assert.equal(db.rows('ticket_command_outbox')[0].status,'failed');
 assert.equal(report.failed,1,'the scheduled batch must report exhausted attempts');
 assert.equal(report.claimed,0,'an exhausted attempt is not claimed again');
 assert.equal((await consumeTicketNotifications(env)).failed,0,'a later batch must not count the same terminal row again');
});
test('internal note never goes to viewer and loses visibility on note permission revocation',async t=>{
 const {db,env,ticket}=await fixture(t);await consumeTicketNotifications(env);
 const ctx=await resolveTicketConversationContext(env,1,ticket.id,COMMAND_ACTORS.owner);
 await createTicketMessage(env,ctx,{kind:'internal',body:'TOP SECRET'},request('note'));
 await consumeTicketNotifications(env);
 assert.equal((await inbox(env)).items.filter(n=>n.internal).length,1);
 db.sqlite.exec("UPDATE users SET role='viewer' WHERE id=2; UPDATE organization_users SET access_level='viewer' WHERE user_id=2; INSERT OR IGNORE INTO role_permissions(role,permission,scope_type,active) VALUES ('viewer','ticket.view','organization',1)");
 const page=await inbox(env);assert.equal(page.items.filter(n=>n.internal).length,0);assert.equal(page.unread,1);
 assert.ok(!JSON.stringify(db.rows('ticket_notifications')).includes('TOP SECRET'));
});
test('pagination is keyset ordered and count independent of page',async t=>{
 const {env}=await fixture(t);
 for(let i=0;i<3;i++)await executeTicketCreate(env,1,COMMAND_ACTORS.owner,payload,request('page'+i));
 await consumeTicketNotifications(env);const first=await inbox(env,peer,{limit:2});assert.equal(first.unread,4);assert.ok(first.nextCursor);
 const second=await inbox(env,peer,{limit:2,before:first.nextCursor});assert.equal(second.items.length,2);assert.equal(second.nextCursor,null);
 assert.equal(new Set([...first.items,...second.items].map(r=>r.id)).size,4);
});
test('HTTP requires authentication, rejects cross origin and scopes to session',async t=>{
 const {db,env}=await fixture(t);await consumeTicketNotifications(env);
 const url='https://cc07.test/api/organizations/1/ticket-notifications';
 const call=(opts={})=>onRequest({env,params:{id:'1'},request:new Request(url,opts)});
 assert.equal((await call()).status,401);
 const cookie=db.sessionCookie(2);const res=await call({headers:{cookie}});assert.equal(res.status,200);
 assert.equal(res.headers.get('Cache-Control'),'private, no-store');const data=await res.json();assert.equal(data.items.length,1);
 assert.equal((await call({method:'PATCH',headers:{cookie,Origin:'https://evil.test','Content-Type':'application/json'},body:JSON.stringify({id:data.items[0].id,read:true})})).status,403);
 const good=await call({method:'PATCH',headers:{cookie,'Content-Type':'application/json'},body:JSON.stringify({id:data.items[0].id,read:true})});assert.equal(good.status,200);
 assert.equal((await operationsHttp({env,params:{id:'1'},request:new Request(url+'/operations',{headers:{cookie}})})).status,403);
});

test('consumer refuses Preview/unknown runtime and missing organization scope',async t=>{
 const {env}=await fixture(t);env.MAONO_RUNTIME_ENV='preview';
 await assert.rejects(()=>consumeTicketNotifications(env),e=>e.code==='TICKET_NOTIFICATION_RUNTIME_DENIED');
 env.MAONO_RUNTIME_ENV='local';env.MAONO_TICKET_NOTIFICATION_ORGANIZATION_IDS='';
 await assert.rejects(()=>consumeTicketNotifications(env),e=>e.code==='TICKET_NOTIFICATION_SCOPE_REQUIRED');
});
test('canary scope prevents processing and listing other organizations',async t=>{
 const {db,env}=await fixture(t);env.MAONO_TICKET_NOTIFICATION_ORGANIZATION_IDS='2';
 assert.equal((await consumeTicketNotifications(env)).claimed,0);assert.equal((await inbox(env)).enabled,false);
 assert.equal(db.rows('ticket_notifications').length,0);
});
test('batch size is bounded and backlog remains pending',async t=>{
 const {db,env}=await fixture(t);
 for(let i=0;i<2;i++)await executeTicketCreate(env,1,COMMAND_ACTORS.owner,payload,request('bounded'+i));
 assert.equal((await consumeTicketNotifications(env,{batchSize:1})).claimed,1);
 assert.equal(db.rows('ticket_command_outbox').filter(r=>r.status==='pending').length,2);
});
test('retry audit and state reset roll back together',async t=>{
 const {db,env}=await fixture(t);db.sqlite.exec("UPDATE ticket_command_outbox SET status='failed',notification_attempts=5");
 const before=db.snapshot();db.failNextBatchAt(1);
 await assert.rejects(()=>retryTicketNotification(env,1,{...COMMAND_ACTORS.owner,role:'super_admin'},db.rows('ticket_command_outbox')[0].id));
 assert.deepEqual(db.snapshot(),before);
});
test('fresh schema contains valid notifications expansion and integrity',async()=>{
 const {DatabaseSync}=await import('node:sqlite');const sqlite=new DatabaseSync(':memory:');
 try{sqlite.exec('PRAGMA foreign_keys=ON');sqlite.exec(source('../schema.sql'));
 assert.equal(sqlite.prepare('PRAGMA quick_check').get().quick_check,'ok');
 assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
 assert.ok(sqlite.prepare("SELECT name FROM sqlite_master WHERE name='ticket_notification_snapshot'").get());
 }finally{sqlite.close();}
});

test('0041 upgrades existing recipient rows without changing delivery history; raw reapply is rejected',async t=>{
 const {db,env}=await fixture(t);await consumeTicketNotifications(env);
 const previous=db.rows('ticket_notifications'),outbox=db.rows('ticket_command_outbox'),events=db.rows('ticket_events');
 const sql=source('../migrations/0041_ticket_notification_recipient_state.sql');db.sqlite.exec(sql);
 const upgraded=db.rows('ticket_notifications');assert.equal(upgraded.length,previous.length);
 for(let i=0;i<upgraded.length;i++){const {dismissed_at,version,action_token,...old}=upgraded[i];assert.deepEqual(old,previous[i]);assert.equal(dismissed_at,null);assert.equal(version,1);assert.equal(action_token,null);}
 assert.deepEqual(db.rows('ticket_command_outbox'),outbox);assert.deepEqual(db.rows('ticket_events'),events);
 assert.throws(()=>db.sqlite.exec(sql),/duplicate column/i);assert.deepEqual(db.rows('ticket_notifications'),upgraded);
 assert.equal(db.sqlite.prepare('PRAGMA quick_check').get().quick_check,'ok');assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});

const centralCutoff='2026-02-01T00:00:00.000Z';
async function epochFixture(t) {
 const f=await fixture(t,{recipientState:true});
 f.db.sqlite.exec(source('../scripts/migrations/candidates/central_n1_organization_preparation.sql'));
 f.db.sqlite.exec(source('../scripts/migrations/candidates/central_n2_notification_epoch.sql'));
 f.db.sqlite.exec(source('../scripts/migrations/candidates/central_n2_recipient_preferences.sql'));
 // Synthetic managed activation. Keep the isolated delivery fixture independent
 // of the management HTTP tests, but include the actual 0042 tables.
 f.db.sqlite.exec(source('../migrations/0007_create_organization_limit_requests.sql'));
 f.db.sqlite.exec(source('../migrations/0042_organization_management.sql'));
 f.db.sqlite.exec(`
   INSERT INTO organization_management_operations(id,actor_id,idempotency_key,payload_hash,kind,payload_json)
   VALUES('enroll',1,'fixture','fixture','create','[{"centralCustomer":true,"centralSetup":"activate"}]');
   INSERT INTO organization_management_operation_items(operation_id,item_index,state,result_json,updated_at)
   VALUES('enroll',0,'succeeded','{"id":1,"centralPrepared":true,"centralNoticesActivated":true}','2026-02-01T00:00:00.000Z');
   UPDATE organizations SET management_create_key='enroll:0' WHERE id=1;
 `);
 f.db.sqlite.prepare('UPDATE organizations SET central_prepared_at=?, central_notice_cutoff_at=? WHERE id=1')
   .run('2026-01-31T00:00:00.000Z',centralCutoff);
 f.db.sqlite.prepare('UPDATE organization_tickets SET created_at=? WHERE id=?')
   .run('2026-01-20T00:00:00.000Z',f.ticket.id);
 f.db.sqlite.exec('UPDATE central_notice_settings SET enabled=1 WHERE id=1');
 f.env.MAONO_TICKET_NOTIFICATION_EPOCH_FENCE_ENABLED='true';
 delete f.env.MAONO_TICKET_NOTIFICATION_ORGANIZATION_IDS;
 delete f.env.MAONO_TICKET_NOTIFICATION_START_AT;
 return f;
}
async function epochTicket(env,key) {
 return (await executeTicketCreate(env,1,COMMAND_ACTORS.owner,payload,request(key))).ticket;
}
for(const reactivateBeforeCommit of [false,true]) {
 test(`N2a pause fence denies final writes with reactivateBeforeCommit=${reactivateBeforeCommit}`,async t=>{
  const {db,ticket:old,env}=await epochFixture(t);
  const open=await epochTicket(env,'n2-race');
  let seen;
  db.beforeNextBatch(sqlite=>{
   seen=sqlite.prepare('SELECT status,notification_token FROM ticket_command_outbox WHERE ticket_id=?').get(open.id);
   assert.equal(seen.status,'processing');
   assert.ok(seen.notification_token);
   sqlite.exec('UPDATE organizations SET active=0 WHERE id=1');
   if(reactivateBeforeCommit)sqlite.exec('UPDATE organizations SET active=1 WHERE id=1');
  });
  const attempt=await consumeTicketNotifications(env);
  assert.equal(attempt.claimed,1);
  assert.equal(attempt.delivered,0);
  assert.equal(attempt.epochBlocked,1);
  const denied=db.rows('ticket_command_outbox').find(row=>row.ticket_id===open.id);
  assert.equal(denied.status,'failed');
  assert.equal(denied.notification_error,'CENTRAL_EPOCH_INELIGIBLE');
  assert.equal(denied.notification_completed_at,null);
  assert.equal(db.rows('ticket_notifications').length,0);
  db.sqlite.exec('UPDATE organizations SET active=1 WHERE id=1');
  assert.equal((await consumeTicketNotifications(env)).claimed,0);
  const fresh=await epochTicket(env,'n2-fresh');
  assert.equal((await consumeTicketNotifications(env)).delivered,1);
  assert.deepEqual(db.rows('ticket_notifications').map(row=>row.ticket_id),[fresh.id]);
  assert.equal(db.rows('ticket_command_outbox').find(row=>row.ticket_id===old.id).status,'pending');
  assert.equal((await consumeTicketNotifications(env)).delivered,0);
 });
}

test('N2a excludes new activity on a pre-cutoff ticket and keeps prior delivery history',async t=>{
 const {db,ticket:old,env}=await epochFixture(t);
 const fresh=await epochTicket(env,'n2-history');
 assert.equal((await consumeTicketNotifications(env)).delivered,1);
 const history=db.rows('ticket_notifications');
 assert.equal(history[0].ticket_id,fresh.id);
 db.sqlite.exec('UPDATE organizations SET active=0 WHERE id=1');
 db.sqlite.exec('UPDATE organizations SET active=1 WHERE id=1');
 const ctx=await resolveTicketConversationContext(env,1,old.id,COMMAND_ACTORS.owner);
 await createTicketMessage(env,ctx,{body:'Resposta em chamado anterior à ativação',kind:'response'},request('n2-old-msg'));
 const newerEvent=db.rows('ticket_command_outbox').filter(row=>row.ticket_id===old.id).at(-1);
 assert.equal(newerEvent.central_notice_epoch,null);
 assert.equal((await consumeTicketNotifications(env)).claimed,0);
 assert.deepEqual(db.rows('ticket_notifications'),history);
});

test('N2a stamps no event during pause, and expired reserved work does not replay',async t=>{
 const {db,env}=await epochFixture(t);
 const fresh=await epochTicket(env,'n2-before-pause');
 const before=db.rows('ticket_command_outbox').find(row=>row.ticket_id===fresh.id);
 db.sqlite.prepare("UPDATE ticket_command_outbox SET status='processing',notification_token='offline',notification_lease_until='2026-01-01T00:00:00.000Z' WHERE id=?").run(before.id);
 db.sqlite.exec('UPDATE organizations SET active=0 WHERE id=1');
 const ctx=await resolveTicketConversationContext(env,1,fresh.id,COMMAND_ACTORS.owner);
 await createTicketMessage(env,ctx,{body:'Nota de teste durante pausa',kind:'response'},request('n2-paused-msg'));
 const event=db.rows('ticket_command_outbox').find(row=>row.ticket_id===fresh.id&&row.id!==before.id);
 assert.ok(event);
 assert.equal(event.central_notice_epoch,null);
 db.sqlite.exec('UPDATE organizations SET active=1 WHERE id=1');
 assert.equal((await consumeTicketNotifications(env)).claimed,0);
 assert.equal(db.rows('ticket_notifications').length,0);
});

test('N2a rejects missing schema and combined product/protected-pilot modes without writes',async t=>{
 const {db,env}=await epochFixture(t);
 env.MAONO_TICKET_NOTIFICATION_ORGANIZATION_IDS='1';
 env.MAONO_TICKET_NOTIFICATION_START_AT='2026-01-01T00:00:00.000Z';
 env.MAONO_TICKET_NOTIFICATION_ACCEPTANCE_JSON=JSON.stringify({runId:'11111111-1111-4111-8111-111111111111',organizationId:1,managerId:1,
  startAt:env.MAONO_TICKET_NOTIFICATION_START_AT,endAt:'2026-01-01T03:30:00.000Z',maxEvents:2,maxAttempts:1,batchSize:1});
 const before=db.snapshot();await assert.rejects(()=>consumeTicketNotifications(env),e=>e.code==='CENTRAL_NOTIFICATION_MODES_CONFLICT');
 assert.deepEqual(db.snapshot(),before);
 delete env.MAONO_TICKET_NOTIFICATION_ACCEPTANCE_JSON;
 db.sqlite.exec('DROP TRIGGER central_notice_epoch_on_activity_change');
 await assert.rejects(()=>consumeTicketNotifications(env),e=>e.code==='CENTRAL_NOTIFICATION_EPOCH_SCHEMA_REQUIRED');
 assert.deepEqual(db.snapshot(),before);
});

test('N2b product inbox discovers eligibility without configured IDs and keeps only product history',async t=>{
 const {db,env,ticket:old}=await epochFixture(t);
 assert.equal(env.MAONO_TICKET_NOTIFICATION_ORGANIZATION_IDS,undefined);
 assert.equal(env.MAONO_TICKET_NOTIFICATION_START_AT,undefined);
 const eligible=await epochTicket(env,'n2b-inbox');
 const foreign=(await executeTicketCreate(env,2,COMMAND_ACTORS.otherOwner,{...payload,assignedTo:null},request('n2b-foreign'))).ticket;
 assert.equal((await consumeTicketNotifications(env)).delivered,1);
 const product=await inbox(env);
 assert.equal(product.enabled,true);
 assert.equal(product.unread,1);
 assert.deepEqual(product.items.map(row=>row.ticketId),[eligible.id]);
 assert.equal((await listTicketNotifications(env,2,COMMAND_ACTORS.otherOwner)).enabled,false);
 for(const id of [old.id,foreign.id]) {
  assert.ok(db.rows('ticket_command_outbox').filter(row=>row.ticket_id===id)
    .every(row=>row.notification_attempts===0));
 }
});

test('N2b global stop prevents a claimed write and reopening does not drain held events',async t=>{
 const {db,env}=await epochFixture(t);
 const old=await epochTicket(env,'global-held');
 db.beforeNextBatch(sqlite=>{
   assert.equal(sqlite.prepare("SELECT status FROM ticket_command_outbox WHERE ticket_id=?").get(old.id).status,'processing');
   sqlite.exec('UPDATE central_notice_settings SET enabled=0 WHERE id=1');
 });
 const stopped=await consumeTicketNotifications(env);
 assert.equal(stopped.delivered,0);
 assert.equal(stopped.epochBlocked,1);
 assert.equal(db.rows('ticket_notifications').length,0);
 const during=await epochTicket(env,'while-gate-closed');
 assert.equal(db.rows('ticket_command_outbox').find(row=>row.ticket_id===during.id).central_notice_epoch,null);
 assert.deepEqual(await consumeTicketNotifications(env),{enabled:false,claimed:0});
 db.sqlite.exec('UPDATE central_notice_settings SET enabled=1 WHERE id=1');
 const admin={...COMMAND_ACTORS.owner,role:'super_admin'};
 const denied=db.rows('ticket_command_outbox').find(row=>row.ticket_id===old.id);
 await assert.rejects(()=>retryTicketNotification(env,1,admin,denied.id),e=>e.code==='TICKET_NOTIFICATION_NOT_FOUND');
 assert.equal((await consumeTicketNotifications(env)).claimed,0);
 const fresh=await epochTicket(env,'after-global-reopen');
 assert.equal((await consumeTicketNotifications(env)).delivered,1);
 assert.deepEqual((await inbox(env)).items.map(row=>row.ticketId),[fresh.id]);
});

function changePreferenceHttp(env,db,userId=2,organizationId=1){
 const cookie=db.sessionCookie(userId,1);
 const url=`https://cc07.test/api/organizations/${organizationId}/ticket-notifications`;
 return async body=>{
  const response=await onRequest({env,params:{id:String(organizationId)},request:new Request(url,{method:'PATCH',
   headers:{cookie,Origin:'https://cc07.test','Content-Type':'application/json'},body:JSON.stringify(body)})});
  return {status:response.status,body:await response.json()};
 };
}

test('N2 preference is self-service in the authenticated organization and leaves inbox history intact',async t=>{
 const {db,env}=await epochFixture(t);
 const set=changePreferenceHttp(env,db);
 const already=await epochTicket(env,'pref-kept');
 assert.equal((await consumeTicketNotifications(env)).delivered,1);
 const history=db.rows('ticket_notifications');
 assert.deepEqual((await inbox(env)).preference,{receivesNotices:true});
 assert.equal((await set({receivesNotices:false,userId:1})).status,400);
 assert.equal((await changePreferenceHttp(env,db,2,2)({receivesNotices:false})).status,403);
 assert.deepEqual(await set({receivesNotices:false}),{status:200,body:{ok:true,preference:{receivesNotices:false}}});
 assert.deepEqual((await inbox(env)).preference,{receivesNotices:false});
 const queued=await epochTicket(env,'pref-no-delivery');
 const report=await consumeTicketNotifications(env);
 assert.equal(report.delivered,0);assert.equal(report.suppressed,1);
 assert.deepEqual(db.rows('ticket_notifications'),history);
 assert.deepEqual((await inbox(env)).items.map(row=>row.ticketId),[already.id]);
 assert.equal(db.rows('ticket_notification_candidates').find(item=>
   item.outbox_id===db.rows('ticket_command_outbox').find(row=>row.ticket_id===queued.id).id).state,'suppressed');
 assert.deepEqual((await inbox(env,COMMAND_ACTORS.owner)).preference,{receivesNotices:true});
 db.sqlite.exec('DELETE FROM organization_users WHERE organization_id=1 AND user_id=2');
 assert.equal(db.rows('central_notice_recipient_preferences').length,0);
 assert.deepEqual(db.rows('ticket_notifications'),history);
 await assert.rejects(()=>inbox(env),e=>e.code==='TICKET_NOTIFICATION_FORBIDDEN');
});

for (const reenable of [false,true]) test(`N2 preference commit race blocks reserved notice (reenable=${reenable})`,async t=>{
 const {db,env}=await epochFixture(t);
 const set=changePreferenceHttp(env,db);
 await epochTicket(env,'pref-race-queued');
 db.beforeNextBatch(async sqlite=>{
  assert.ok(sqlite.prepare("SELECT id FROM ticket_command_outbox WHERE status='processing'").get());
  assert.equal((await set({receivesNotices:false})).status,200);
  if(reenable) assert.equal((await set({receivesNotices:true})).status,200);
 });
 const report=await consumeTicketNotifications(env);
 assert.equal(report.delivered,0);assert.equal(report.suppressed,1);
 assert.equal(db.rows('ticket_notifications').length,0);
 if(!reenable) assert.equal((await set({receivesNotices:true})).status,200);
 const preference=db.rows('central_notice_recipient_preferences')[0];
 assert.ok(preference.resumed_at);
 assert.equal((await set({receivesNotices:true})).status,200);
 assert.deepEqual(db.rows('central_notice_recipient_preferences')[0],preference);
 await new Promise(resolve=>setTimeout(resolve,20));
 const next=await epochTicket(env,'pref-race-new');
 assert.equal((await consumeTicketNotifications(env)).delivered,1);
 assert.deepEqual((await inbox(env)).items.map(row=>row.ticketId),[next.id]);
});

test('N2 authorization changes make the batch retry with fresh permissions and no partial delivery',async t=>{
 const {db,env}=await epochFixture(t);
 const ticket=await epochTicket(env,'auth-revalidation');
 db.beforeNextBatch(sqlite=>{
  sqlite.prepare("INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES(2,1,'ticket.view')").run();
 });
 const report=await consumeTicketNotifications(env);
 assert.equal(report.delivered,0);assert.equal(report.retried,1);
 assert.equal(db.rows('ticket_notifications').length,0);
 assert.equal(db.sqlite.prepare('SELECT status FROM ticket_command_outbox WHERE ticket_id=?').get(ticket.id).status,'pending');
 assert.deepEqual(db.sqlite.prepare('SELECT * FROM central_notice_authorization_guard').all(),[]);
 const later=()=>Date.now()+60000;
 const reevaluated=await consumeTicketNotifications(env,{now:later});
 assert.equal(reevaluated.delivered,0);assert.equal(reevaluated.suppressed,1);
 assert.equal(db.rows('ticket_notifications').length,0);
 assert.equal(db.sqlite.prepare('SELECT status FROM ticket_command_outbox WHERE ticket_id=?').get(ticket.id).status,'delivered');
});

test('N2 expiring permission is rechecked at the actual database write',async t=>{
 const {db,env}=await epochFixture(t);
 db.sqlite.exec("UPDATE users SET role='viewer' WHERE id=2; UPDATE organization_users SET access_level='viewer' WHERE user_id=2");
 const deadline=Date.now()+1300;
 db.sqlite.prepare("INSERT INTO user_permissions(user_id,permission,organization_id,expires_at) VALUES(2,'ticket.view',1,?)")
   .run(new Date(deadline).toISOString());
 await epochTicket(env,'auth-expiration');
 db.beforeNextBatch(async()=>new Promise(resolve=>setTimeout(resolve,Math.max(0,deadline-Date.now())+50)));
 const report=await consumeTicketNotifications(env);
 assert.equal(report.delivered,0);assert.equal(report.retried,1);
 assert.equal(db.rows('ticket_notifications').length,0);
 const rechecked=await consumeTicketNotifications(env,{now:()=>Date.now()+60000});
 assert.equal(rechecked.delivered,0);assert.equal(rechecked.suppressed,1);
});

test('N2 requires complete authorization guard schema before consuming',async t=>{
 const {db,env}=await epochFixture(t);
 await epochTicket(env,'auth-guard-schema');
 db.sqlite.exec('DROP TRIGGER central_notice_auth_ticket_access_group_members_delete');
 const before=db.snapshot();
 await assert.rejects(consumeTicketNotifications(env),e=>e.code==='CENTRAL_NOTIFICATION_EPOCH_SCHEMA_REQUIRED');
 assert.deepEqual(db.snapshot(),before);
});

for(const [label,sql] of [
 ['prepare-only plan',`UPDATE organization_management_operations SET payload_json='[{"centralCustomer":true,"centralSetup":"prepare"}]'`],
 ['unknown plan',`UPDATE organization_management_operations SET payload_json='[{"centralCustomer":true}]'`],
 ['invalid result',`UPDATE organization_management_operation_items SET result_json='{' `],
 ['wrong target',`UPDATE organization_management_operation_items SET result_json=json_set(result_json,'$.id',2)`],
 ['partial operation',`UPDATE organization_management_operation_items SET state='partial'`],
 ['lost creation key',`UPDATE organizations SET management_create_key=NULL WHERE id=1`]
]){
 test('N2 requires completed activation at delivery and inbox: '+label,async t=>{
  const {db,env}=await epochFixture(t);
  await epochTicket(env,'proof');
  db.sqlite.exec(sql);
  assert.equal((await consumeTicketNotifications(env)).claimed,0);
  assert.equal(db.rows('ticket_notifications').length,0);
  assert.equal((await inbox(env)).enabled,false);
 });
}
test('N2 activation proof is checked again at the final write',async t=>{
 const {db,env}=await epochFixture(t);
 await epochTicket(env,'proof-race');
 db.beforeNextBatch(s=>s.exec("UPDATE organization_management_operation_items SET result_json=NULL"));
 const result=await consumeTicketNotifications(env);
 assert.equal(result.claimed,1);
 assert.equal(result.delivered,0);
 assert.equal(db.rows('ticket_notifications').length,0);
});
