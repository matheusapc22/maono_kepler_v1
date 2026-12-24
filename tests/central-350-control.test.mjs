import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {createCentral350Control} from '../scripts/acceptance/central-350-control.mjs';
import {PRODUCTION_D1_ID} from '../scripts/acceptance/production-acceptance-lib.mjs';

const id=n=>'00000000-1111-4222-8333-'+String(n).padStart(12,'0');
const script='export default { scheduled(){} };';
const codeSha256=createHash('sha256').update(script).digest('hex');
const cron='* * * * *';
function lab(t) {
  let clock=Date.now();
  const start=Math.floor(clock/1000)-1;
  const worker={offDeployment:id(1),offVersion:id(2),onVersion:id(3),offEtag:'a'.repeat(64),onEtag:'b'.repeat(64),codeSha256};
  const policy={managerId:1,recipientId:2,createKey:id(7),ticketKey:id(8),createHash:'c'.repeat(64),ticketHash:'d'.repeat(64),start,end:start+1700,acceptNew:false};
  const plan={worker,policy,generation:0};
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(`
    CREATE TABLE central_notice_settings(id INTEGER PRIMARY KEY, enabled INTEGER, generation INTEGER);
    INSERT INTO central_notice_settings VALUES(1,0,0);
    CREATE TRIGGER central_notice_epoch_on_gate_change AFTER UPDATE OF enabled ON central_notice_settings
      WHEN OLD.enabled IS NOT NEW.enabled BEGIN UPDATE central_notice_settings SET generation=OLD.generation+1 WHERE id=NEW.id; END;
    CREATE TABLE users(id INTEGER PRIMARY KEY,active INTEGER,role TEXT);
    INSERT INTO users VALUES(1,1,'super_admin'),(2,1,'user');
    CREATE TABLE organizations(central_prepared_at TEXT,central_notice_cutoff_at TEXT);
    CREATE TABLE organization_management_operations(id TEXT,actor_id INTEGER,idempotency_key TEXT,kind TEXT);
    CREATE TABLE organization_management_operation_items(operation_id TEXT,state TEXT,lease_token TEXT,lease_until TEXT);
    CREATE TABLE ticket_commands(actor_user_id INTEGER,idempotency_key TEXT);
    CREATE TABLE ticket_command_outbox(status TEXT,notification_token TEXT);
  `);
  const env={GITHUB_ACTIONS:'true',GITHUB_REPOSITORY:'matheusapc22/maono_kepler_v1',GITHUB_REF:'refs/heads/main',
    GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_ACTOR:'matheusapc22',GITHUB_RUN_ATTEMPT:'1',GITHUB_JOB:'central-350',
    SUITE:'central-350-pilot',MODE:'run',CONFIRMATION:'RUN_PRODUCTION_ACCEPTANCE',
    MAONO_350_WORKER_TOKEN:'worker',MAONO_350_D1_READ_TOKEN:'reader',MAONO_350_D1_CONTROL_TOKEN:'control'};
  const state={deployment:{id:id(1),versions:[{version_id:id(2),percentage:100}]},schedule:[],writes:[],deliveries:[1,0],primary:true};
  const active=()=>state.deployment.versions[0].version_id===worker.onVersion;
  class Socket extends EventTarget {
    constructor(){super();state.socket=this;queueMicrotask(()=>this.dispatchEvent(new Event('open')));}
    send(){}
    async dispose(){state.disposed=true;return {closed:true};}
  }
  const sleep=async n=>{
    clock+=n;
    if(!state.schedule.length || state.noReceipt)return;
    clock+=59000;
    const on=active(), delivered=on?state.deliveries.shift()??0:0;
    const versionId=on?worker.onVersion:worker.offVersion;
    const receipt={event:'central.337.scheduled',versionId,enabled:on,scheduledTime:clock,claimed:delivered,
      ...(on?{delivered,lostLease:0,suppressed:0,failed:0,retried:0}:{}),...state.override};
    const trace={scriptName:'maono-ticket-notifications',outcome:'ok',exceptions:[],scriptVersion:{id:versionId},
      event:{cron,scheduledTime:clock},logs:[{message:[JSON.stringify(receipt)]}]};
    state.socket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(trace)}));
  };
  const json=result=>Response.json({success:true,result});
  const fetchImpl=async(url,req)=>{
    const path=new URL(url).pathname.split('/workers/scripts/maono-ticket-notifications').pop();
    const body=req.body&&JSON.parse(req.body);
    const auth=req.headers.Authorization;
    if(path.endsWith('/query')) {
      const sql=body.sql, changed=sql.startsWith('UPDATE');
      assert.equal(auth,changed?'Bearer control':'Bearer reader');
      const stmt=db.prepare(sql);
      if(changed)state.writes.push(sql);
      const changes=changed?stmt.run(...body.params).changes:0;
      if(changed && state.lost){state.lost=false;throw Error('lost acknowledgement');}
      return json([{success:true,results:changed?[]:stmt.all(),meta:{served_by_primary:state.primary,changed_db:changes>0,changes,rows_written:changes*2}}]);
    }
    if(path.endsWith('/'+PRODUCTION_D1_ID))return json({uuid:PRODUCTION_D1_ID,name:'maono_maps'});
    assert.equal(auth,'Bearer worker');
    if(req.method && req.method!=='GET')state.writes.push(path);
    if(path.startsWith('/versions/')) {
      const version=path.split('/').pop(),on=version===worker.onVersion;
      const vars={MAONO_RUNTIME_ENV:'production',MAONO_TICKET_SELECTIVE_ACCESS_ENABLED:'true',
        MAONO_TICKET_NOTIFICATIONS_ENABLED:'false',MAONO_TICKET_NOTIFICATION_EPOCH_FENCE_ENABLED:'true',
        MAONO_TICKET_NOTIFICATION_CONSUMER_ENABLED:String(on),...(on?{MAONO_CENTRAL_337_PILOT_JSON:JSON.stringify(policy)}:{}),...state.extras};
      const bindings=[{name:'DB',type:'d1',id:PRODUCTION_D1_ID},{name:'CF_VERSION_METADATA',type:'version_metadata'},
        ...Object.entries(vars).map(([name,text])=>({type:'plain_text',name,text}))];
      return json({id:version,resources:{script:{handlers:['scheduled'],etag:on?worker.onEtag:worker.offEtag},
        script_runtime:{compatibility_date:'2026-09-27'},bindings}});
    }
    if(path==='/deployments'){
      if(body)state.deployment={...body,id:id(100+state.writes.length)};
      return json(body?state.deployment:{deployments:[state.deployment]});
    }
    if(path==='/subdomain')return json({enabled:false,previews_enabled:false});
    if(path==='/schedules'){if(body)state.schedule=body;return json({schedules:state.schedule});}
    if(path==='/tails')return json({id:id(18),expires_at:new Date(clock+3600000).toISOString(),url:'wss://tail.developers.workers.dev/test'});
    if(path==='/tails/'+id(18))return json(null);
    assert.equal(path,'');
    const form=new FormData();
    form.set('script',new Blob([state.wrongCode?'wrong':script]),'script.js');
    return new Response(form,{headers:{etag:'"'+(active()?worker.onEtag:worker.offEtag)+'"'}});
  };
  const make=(fields={})=>createCentral350Control(plan,{...env,...fields},{now:()=>clock,WebSocketImpl:Socket,fetchImpl,sleep});
  const closure=()=>make({MODE:'closure',CONFIRMATION:'RESTORE_PRODUCTION_ACCEPTANCE_SAFE_STATE'});
  return {state,make,closure,db,delay:n=>{clock+=n;},control:make()};
}

test('preflight is read-only and protected credentials cannot be substituted',async t=>{
  const {make,state}=lab(t);
  const inspect=make({MODE:'preflight',CONFIRMATION:'PREPARE_PRODUCTION_ACCEPTANCE',MAONO_350_D1_CONTROL_TOKEN:undefined});
  assert.equal((await inspect.preflight()).generation,0);
  await assert.rejects(inspect.arm(),{code:'CENTRAL_350_MODE'});
  assert.throws(()=>inspect.close(),{code:'CENTRAL_350_MODE'});
  for(const fields of [{GITHUB_JOB:'other'},{GITHUB_RUN_ATTEMPT:'2'},{GITHUB_REF:'refs/heads/product'},{MAONO_350_D1_CONTROL_TOKEN:'reader'}])
    assert.throws(()=>make(fields));
  state.wrongCode=true;await assert.rejects(inspect.preflight(),{code:'CENTRAL_350_CODE'});
  state.wrongCode=false;state.extras={MAONO_TICKET_NOTIFICATION_ACCEPTANCE_JSON:'legacy'};
  await assert.rejects(inspect.preflight(),{code:'CENTRAL_350_BINDINGS'});
  state.extras={};state.primary=false;await assert.rejects(inspect.preflight(),{code:'CENTRAL_350_PRIMARY'});
  assert.deepEqual(state.writes,[]);
});

test('OFF receipt renewed after Pages, real SQLite CAS and two scheduled ON receipts 1 then 0',async t=>{
  const {control,state,delay,closure}=lab(t);
  const first=await control.arm();
  assert.deepEqual(await control.open(),{enabled:1,generation:1});
  delay(130000);
  const {freshOff}=await control.enable();
  assert.ok(freshOff.scheduledTime>first.scheduledTime);
  assert.deepEqual((await control.observe()).map(r=>r.delivered),[1,0]);
  const last=await control.close();
  assert.equal(last.versionId,id(2));assert.equal(last.generation,2);assert.equal(last.enabled,0);
  assert.deepEqual(state.schedule,[]);assert.ok(state.disposed);
  assert.equal(state.writes.filter(v=>v.startsWith('UPDATE')).length,2);
  const count=state.writes.length;
  assert.deepEqual(await closure().close(),last);
  assert.equal(state.writes.length,count);
});

test('the atomic opening rejects overlapping registrations or a changed generation',async t=>{
  for(const sql of ["INSERT INTO organizations VALUES('prepared',NULL)","INSERT INTO organization_management_operations VALUES('new',1,'key','create')",
    "UPDATE central_notice_settings SET generation=4","INSERT INTO ticket_command_outbox VALUES('processing',NULL)"]) {
    const {control,db}=lab(t);await control.arm();db.exec(sql);
    await assert.rejects(control.open(),{code:'CENTRAL_350_CAS'});
    assert.equal(db.prepare('SELECT enabled FROM central_notice_settings').get().enabled,0);
    if(sql.startsWith('UPDATE'))await assert.rejects(control.close());else await control.close();
  }
});

test('uncertain CAS is not replayed and fresh closure can close an owned window',async t=>{
  const {control,closure,state}=lab(t);
  assert.equal((await closure().close()).phase,'initial');assert.deepEqual(state.writes,[]);
  await control.arm();state.lost=true;await assert.rejects(control.open());
  await assert.rejects(control.open());
  const end=await closure().close();
  assert.equal(end.generation,2);assert.equal(end.enabled,0);
  await control.close();
  assert.equal(state.writes.filter(v=>v.startsWith('UPDATE')).length,2);
});

test('foreign cron or deployment blocks closure without mutations',async t=>{
  const {state,closure}=lab(t);
  state.schedule=[{cron}];
  await assert.rejects(closure().close(),{code:'CENTRAL_350_OWNERSHIP'});
  state.schedule=[];state.deployment.id=id(15);
  await assert.rejects(closure().close(),{code:'CENTRAL_350_OWNERSHIP'});
  assert.deepEqual(state.writes,[]);
});

test('invalid OFF, silence, and duplicate ON deliveries fail closed',async t=>{
  for (const change of [{override:{claimed:1}},{noReceipt:true},{deliveries:[1,1]}]) {
    const {state,control}=lab(t);Object.assign(state,change);
    if(change.deliveries){
      await control.arm();await control.open();await control.enable();await assert.rejects(control.observe());
    } else await assert.rejects(control.arm());
    const end=await control.close();assert.equal(end.enabled,0);assert.equal(end.scheduled,false);
  }
});
