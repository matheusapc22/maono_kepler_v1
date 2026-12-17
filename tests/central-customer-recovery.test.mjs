import {runLocalPair} from './helpers/central-337-pilot.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {persistenceFixture} from './helpers/project-persistence-fixture.mjs';
import {onRequest as manage} from '../functions/api/admin/organization-management/[[path]].js';
import {onRequest as recover} from '../functions/api/admin/audit/[eventId]/retry.js';
import {getAuditRecoveryActions} from '../functions/_lib/organization-audit-recovery.js';
import {DELETION_CONFIRMATION,startDeletion,stepDeletion} from '../functions/_lib/organization-permanent-deletion.js';

const origin = 'https://local.invalid';
const actor = {id:1,role:'super_admin'};
const preparation = 'central_prepared_at', cutoff = 'central_notice_cutoff_at';

async function fixture(t, {hooks={},customer=true,control=false,onboarding=true,notices=true,open=true}={}) {
  const {db,env,headers} = persistenceFixture(t,hooks);
  db.exec("PRAGMA foreign_keys=ON; UPDATE users SET role='super_admin' WHERE id=1");
  if (control) db.exec("INSERT INTO organizations(id,name,slug,dropbox_root_path) VALUES(8,'Offline 8','offline-8','/offline/8')");
  Object.assign(env, {
    ADMIN_AUDIT_OPERATIONS_V1:'true', ORGANIZATION_MANAGEMENT_V1:'true', ORGANIZATION_PERMANENT_DELETE_V1:'true',
    MAONO_TICKET_ONBOARDING_ENABLED:String(onboarding), MAONO_TICKET_COMMANDS_ENABLED:'true',
    MAONO_TICKET_TRIAGE_ENABLED:'true', MAONO_TICKET_NOTIFICATION_EPOCH_FENCE_ENABLED:String(notices),
    MAONO_TICKET_NOTIFICATION_AUTO_ACTIVATE_ENABLED:String(notices), MAONO_RUNTIME_ENV:'local'
  });
  if (onboarding) {
    const candidates=['central_n1_organization_preparation'];
    if (notices) candidates.push('central_n2_notification_epoch','central_n2_recipient_preferences');
    for (const name of candidates) db.exec(readFileSync(new URL('../scripts/migrations/candidates/'+name+'.sql',import.meta.url),'utf8'));
    if (notices && open) db.exec('UPDATE central_notice_settings SET enabled=1 WHERE id=1');
  }
  async function call(path,body,status=200,eventId) {
    const request=new Request(origin+'/api/admin/'+(eventId?'audit/'+eventId+'/retry':'organization-management'+path),{
      method:body?'POST':'GET',body:JSON.stringify(body),headers:{...headers(),Origin:origin,
        'Content-Type':'application/json','X-Maono-Management':'1','Idempotency-Key':crypto.randomUUID()}
    });
    const response=await (eventId?recover:manage)({env,request,params:{eventId}});
    const result=await response.json();
    assert.equal(response.status,status,result.error?.code);
    return result;
  }
  const {id}=await call('/operations',{kind:'create',items:[{name:'Offline customer',ownerEmail:'other@offline.invalid',
    ...(customer?{centralCustomer:true}:{})}]});
  const path='/operations/'+id;
  const org=()=>db.prepare('SELECT * FROM organizations WHERE management_create_key=?').get(id+':0');
  const frames=()=>db.prepare('SELECT * FROM audit_operation_frames WHERE operation_id=? ORDER BY id').all(id);
  const frame=frames()[0];
  const actions=async()=> (await getAuditRecoveryActions(env,actor,frame)).filter(a=>a.enabled).map(a=>a.kind);
  const audit=(action,status=200,requestKey=crypto.randomUUID())=>call('',{action,expectedVersion:org().management_version,requestKey},status,'frame:'+frame.id);
  const step=async(retry=false,status=200)=>(await call(path+'/step',{retry},status)).items?.[0];
  const consult=(status=200)=>call(path+'/consult',{},status);
  const preview=()=>call('/organizations/'+org().id+'/deletion-preview');
  const checkUnresolved=async()=>{
    assert.equal(db.prepare('SELECT count(*) n FROM organization_operation_reconciliations WHERE operation_id=?').get(id).n,0);
    assert.ok(!frames().some(row=>row.event_type==='reconciled'));
    const info=await preview();
    assert.equal(info.eligible,false);
    assert.ok(info.blockers.some(b=>b.code==='UNRESOLVED_OPERATION' && b.operationId===id));
  };
  const checkCompleted=item=>{
    assert.equal(item.state,'succeeded');
    assert.equal(item.attempts,2);
    assert.equal(item.result.id,org().id);
    assert.ok(org()[preparation]);
    if (notices && open) assert.ok(org()[cutoff]);
    assert.equal(db.prepare("SELECT count(*) n FROM organizations WHERE name='Offline customer'").get().n,1);
    assert.equal(db.prepare('SELECT count(*) n FROM ticket_notifications').get().n,0);
    assert.equal(frames().filter(row=>row.source==='organization_operation' && row.event_type==='attempt_finished' && row.outcome==='succeeded').length,1);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  };
  return {id,db,env,org,step,call,consult,preview,frames,actions,audit,checkUnresolved,checkCompleted};
}

function interrupt(column,when='beforeSql') {
  let once=true;
  return {[when]({sql}) {
    if (once && sql.includes('UPDATE organizations SET '+column+'=')) {
      once=false;
      throw new Error('Offline interruption');
    }
  }};
}

for (const column of [preparation,cutoff]) {
  test('N1/N2 consultation preserves the original retry and deletion veto before '+column,async t=>{
    const f=await fixture(t,{hooks:interrupt(column)});
    const first=await f.step();
    assert.equal(first.state,'partial');
    assert.equal(first.retryable,true);
    assert.equal(f.org()[column],null);
    assert.equal(f.org().storage_status,'READY');
    assert.equal((await f.consult()).reconciled,false);
    assert.ok(f.frames().some(row=>row.event_type==='state_observed'));
    await f.checkUnresolved();
    f.checkCompleted(await f.step(true));
    assert.ok(!(await f.preview()).blockers.some(b=>b.code==='UNRESOLVED_OPERATION'));
  });

  test('N1/N2 audit query after a lost reply preserves '+column+' and allows exactly one resume',async t=>{
    const f=await fixture(t,{hooks:interrupt(column,'afterSql')});
    assert.equal((await f.step()).state,'partial');
    const stamp=f.org()[column];
    assert.ok(stamp);
    assert.equal((await f.audit('query')).reconciled,false);
    assert.ok(f.frames().some(row=>row.event_type==='recovery_inspected' && row.outcome==='unknown'));
    await f.checkUnresolved();
    assert.ok((await f.actions()).includes('resume'));
    const key=crypto.randomUUID();
    for (let i=0;i<2;i++) f.checkCompleted((await f.audit('resume',200,key)).operation.items[0]);
    assert.equal(f.org()[column],stamp);
    assert.equal(f.frames().filter(row=>row.event_type==='recovery_requested').length,1);
  });
}

test('N1/N2 paused customer retains the unresolved operation after the drain interval',async t=>{
  const f=await fixture(t,{hooks:interrupt(cutoff)});
  assert.equal((await f.step()).state,'partial');
  await f.consult();
  const {id}=await f.call('/operations',{kind:'pause',items:[{id:f.org().id,version:f.org().management_version,reason:'Offline pause'}]});
  assert.equal((await f.call('/operations/'+id+'/step',{retry:false})).items[0].state,'succeeded');
  assert.equal(f.org().active,0);
  const now=Date.now;
  t.mock.method(Date,'now',()=>now()+180000);
  assert.ok(!(await f.preview()).blockers.some(b=>b.code==='STORAGE_DRAIN_REQUIRED'));
  await f.checkUnresolved();
  assert.equal(f.db.prepare('SELECT count(*) n FROM organization_deletions').get().n,0);
});

test('N1/N2 a live lease cannot be reclaimed, an expired attempt is inspected and resumed',async t=>{
  let crash=true;
  const f=await fixture(t,{hooks:{...interrupt(cutoff),beforeBatch({statements}) {
    if (crash && statements.some(s=>s.sql.startsWith('UPDATE organization_management_operation_items SET state=?'))) {
      crash=false;
      throw new Error('Offline interruption before finishing the attempt');
    }
  }}});
  await f.step(false,500);
  assert.equal(f.org()[cutoff],null);
  assert.deepEqual(await f.actions(),['follow']);
  assert.equal((await f.consult()).operation.items[0].state,'running');
  await f.audit('resume',409);
  f.db.prepare("UPDATE organization_management_operation_items SET lease_until='2020-01-01' WHERE operation_id=?").run(f.id);
  assert.deepEqual(await f.actions(),['query']);
  const query=await f.audit('query');
  assert.equal(query.reconciled,false);
  assert.equal(query.operation.items[0].state,'running');
  await f.checkUnresolved();
  assert.ok((await f.actions()).includes('resume'));
  f.checkCompleted((await f.audit('resume')).operation.items[0]);
});

test('N1/N2 creation failure after configuration remains retryable only after inspection',async t=>{
  let once=true;
  const f=await fixture(t,{hooks:{beforeSql({db,sql}) {
    if (once && sql==='SELECT * FROM organizations WHERE id=?' &&
      db.prepare("SELECT 1 FROM organization_management_events WHERE action='organization.configured'").get()) {
      once=false;
      throw Object.assign(new Error('Offline transient read error'),{status:503,retryable:true});
    }
  }}});
  const failure=await f.step();
  assert.equal(failure.state,'failed');
  assert.equal(failure.retryable,true);
  assert.deepEqual(await f.actions(),['query']);
  await f.audit('retry',409);
  assert.equal((await f.audit('query')).reconciled,false);
  await f.checkUnresolved();
  assert.ok((await f.actions()).includes('retry'));
  f.checkCompleted((await f.audit('retry')).operation.items[0]);
});

test('N1/N2 a marked operation created before setup metadata cannot be reconciled from current switches',async t=>{
  const f=await fixture(t,{hooks:interrupt(cutoff)});
  assert.equal((await f.step()).state,'partial');
  f.db.prepare("UPDATE organization_management_operations SET payload_json=json_remove(payload_json,'$[0].centralSetup') WHERE id=?").run(f.id);
  f.env.MAONO_TICKET_ONBOARDING_ENABLED='false';
  f.env.MAONO_TICKET_NOTIFICATION_AUTO_ACTIVATE_ENABLED='false';
  assert.equal((await f.consult()).reconciled,false);
  await f.checkUnresolved();
  const blocked=await f.step(true);
  assert.equal(blocked.state,'partial');
  assert.equal(blocked.retryable,false);
  assert.equal(blocked.code,'CENTRAL_ONBOARDING_PLAN_REQUIRED');
  assert.equal((await f.audit('query')).reconciled,false);
  assert.ok(f.frames().some(row=>row.event_type==='recovery_inspected' && row.outcome==='blocked'));
  await f.audit('resume',409);
  await f.checkUnresolved();
});

test('N1 preparation alone can be retried without notification columns',async t=>{
  const f=await fixture(t,{notices:false,hooks:interrupt(preparation)});
  assert.equal((await f.step()).state,'partial');
  assert.equal((await f.consult()).reconciled,false);
  await f.checkUnresolved();
  f.checkCompleted(await f.step(true));
  assert.equal(f.org()[cutoff],undefined);
});

test('N1/N2 a request made with delivery paused resumes only its original preparation after reopening',async t=>{
  const f=await fixture(t,{open:false,hooks:interrupt(preparation)});
  assert.equal((await f.step()).state,'partial');
  f.db.exec('UPDATE central_notice_settings SET enabled=1 WHERE id=1');
  assert.equal((await f.audit('query')).reconciled,false);
  await f.checkUnresolved();
  f.checkCompleted((await f.audit('resume')).operation.items[0]);
  assert.equal(f.org()[cutoff],null);
});

for (const [name,options] of [['unmarked',{customer:false,onboarding:false}],['mark only',{onboarding:false}],['control 9',{control:true}]]) {
  test('N1/N2 configured storage remains sufficient without a Central obligation for '+name,async t=>{
    const f=await fixture(t,options);
    assert.equal((await f.step()).state,'succeeded');
    if (options.control) assert.equal(f.org().id,9);
    assert.ok(!f.org()[preparation] && !f.org()[cutoff]);
    f.db.prepare("UPDATE organization_management_operation_items SET state='partial',retryable=1 WHERE operation_id=?").run(f.id);
    assert.equal((await f.consult()).disposition,'confirmed_effect');
    assert.equal(f.db.prepare('SELECT count(*) n FROM organization_operation_reconciliations WHERE operation_id=?').get(f.id).n,1);
  });
}

test('N1/N2 changed creation intent before the receipt aborts reconciliation atomically',async t=>{
  let armed=false;
  const f=await fixture(t,{customer:false,hooks:{beforeBatch({db,statements}) {
    if (armed && statements.some(s=>s.sql.startsWith('INSERT INTO organization_operation_reconciliations'))) {
      armed=false;
      db.prepare("UPDATE organization_management_operations SET payload_json=json_set(payload_json,'$[0].centralCustomer',json('true')) WHERE id=?").run(f.id);
    }
  }}});
  assert.equal((await f.step()).state,'succeeded');
  f.db.prepare("UPDATE organization_management_operation_items SET state='partial',retryable=1 WHERE operation_id=?").run(f.id);
  armed=true;
  await f.consult(500);
  assert.equal(armed,false);
  await f.checkUnresolved();
});

for (const column of [preparation,cutoff]) {
  test('N1/N2 retry while paused preserves the same operation after reactivation before '+column,async t=>{
    const f=await fixture(t,{hooks:interrupt(column)});
    const first=await f.step();
    assert.equal(first.state,'partial');
    const change=async kind=>{
      const {id}=await f.call('/operations',{kind,items:[{id:f.org().id,version:f.org().management_version,reason:'Offline '+kind}]});
      assert.equal((await f.call('/operations/'+id+'/step',{retry:false})).items[0].state,'succeeded');
    };
    await change('pause');
    const paused=await f.step(true);
    assert.equal(paused.state,'partial');
    assert.equal(paused.code,'ORGANIZATION_PAUSED');
    assert.equal(f.org().active,0);
    assert.equal(f.org()[column],null);
    await f.checkUnresolved();
    await change('resume');
    const resumed=await f.step(true);
    assert.equal(resumed.state,'succeeded');
    assert.equal(paused.retryable,true);
    assert.equal(resumed.attempts,3);
    assert.equal(resumed.result.id,first.result.id);
    assert.ok(f.org()[preparation]);
    assert.ok(f.org()[cutoff]);
    assert.equal(f.db.prepare('SELECT count(*) n FROM ticket_notifications').get().n,0);
  });
}

// A receipt issued by an earlier process may certify storage only. It is
// append-only, even when that process finalized an expired attempt as succeeded.
async function pausedCreation(t,options={}) {
  const f=await fixture(t,options);
  assert.equal((await f.step()).state,'succeeded');
  const {id}=await f.call('/operations',{kind:'pause',items:[{id:f.org().id,version:f.org().management_version,reason:'Offline review'}]});
  assert.equal((await f.call('/operations/'+id+'/step',{retry:false})).items[0].state,'succeeded');
  f.db.prepare("UPDATE organizations SET updated_at='2020-01-01 00:00:00' WHERE id=?").run(f.org().id);
  assert.equal((await f.preview()).eligible,true);
  return f;
}
function storageReceipt(f,state,removePlan) {
  if(removePlan) f.db.prepare("UPDATE organization_management_operations SET payload_json=json_remove(payload_json,'$[0].centralSetup') WHERE id=?").run(f.id);
  f.db.prepare("UPDATE organization_management_operation_items SET state=?,result_json=NULL WHERE operation_id=?").run(state,f.id);
  f.db.prepare(`INSERT INTO organization_operation_reconciliations(operation_id,item_index,observed_attempts,
    organization_id,observed_version,actor_id,disposition,evidence_json) VALUES(?,0,1,?,?,1,'confirmed_effect','{}')`)
    .run(f.id,f.org().id,f.org().management_version);
}
for(const state of ['partial','succeeded']) for(const legacy of [true,false]) {
  test('Central deletion rejects storage-only receipt for '+state+(legacy?' without plan':' with plan'),async t=>{
    const f=await pausedCreation(t);
    f.db.prepare('UPDATE organizations SET central_notice_cutoff_at=NULL WHERE id=?').run(f.org().id);
    storageReceipt(f,state,legacy);
    const receipts=()=>f.db.prepare('SELECT * FROM organization_operation_reconciliations').all();
    const saved=receipts();
    for (const audit of [true,false]) {
      f.env.ADMIN_AUDIT_OPERATIONS_V1=String(audit);
      const p=await f.preview();
      assert.equal(p.eligible,false);
      assert.ok(p.blockers.some(b=>b.code==='UNRESOLVED_OPERATION'));
      await assert.rejects(startDeletion(f.env,actor,f.org().id,crypto.randomUUID(),
        {version:p.version,confirmation:DELETION_CONFIRMATION}),{code:'ORGANIZATION_DELETE_BLOCKED'});
    }
    assert.deepEqual(receipts(),saved);
    assert.equal(f.db.prepare('SELECT count(*) n FROM organization_deletions').get().n,0);
  });
}
for (const [name,options] of [['ordinary',{customer:false}],['control',{control:true}],['mark',{onboarding:false}]]) {
  test('Central deletion keeps valid storage-only reconciliation for '+name,async t=>{
    const f=await pausedCreation(t,options);
    storageReceipt(f,'partial',name!=='mark');
    assert.equal((await f.preview()).eligible,true);
  });
}
test('Central deletion rejects missing preparation proof in a completed prepare-only plan',async t=>{
  const f=await pausedCreation(t,{notices:false});
  f.db.prepare("UPDATE organization_management_operation_items SET result_json='{}' WHERE operation_id=?").run(f.id);
  assert.equal((await f.preview()).eligible,false);
});
test('Central deletion checks the same creation result again at atomic claim',async t=>{
  let armed=false, f;
  f=await pausedCreation(t,{hooks:{beforeBatch({statements}){
    if(armed&&statements.some(s=>s.sql.startsWith('INSERT INTO organization_deletions('))){
      armed=false;
      f.db.prepare("UPDATE organization_management_operation_items SET result_json=json_remove(result_json,'$.centralNoticesActivated') WHERE operation_id=?").run(f.id);
    }
  }}});
  armed=true;
  await assert.rejects(startDeletion(f.env,actor,f.org().id,crypto.randomUUID(),
    {version:f.org().management_version,confirmation:DELETION_CONFIRMATION}),/CHECK constraint/);
  assert.equal(armed,false);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM organization_deletions').get().n,0);
});
test('Central deletion worker stops an earlier claim before storage if setup proof is absent',async t=>{
  const f=await pausedCreation(t);
  const {deletion}=await startDeletion(f.env,actor,f.org().id,crypto.randomUUID(),
    {version:f.org().management_version,confirmation:DELETION_CONFIRMATION});
  storageReceipt(f,'succeeded',true);
  f.db.prepare("UPDATE organization_deletions SET not_before='2020-01-01' WHERE id=?").run(deletion.id);
  let calls=0;
  const touched=async()=>{calls++;throw new Error('Unexpected storage call');};
  const result=await stepDeletion(f.env,actor,deletion.id,{deletionStorage:{metadata:touched,metadataLegacy:touched,metadataId:touched}});
  assert.equal(calls,0);
  assert.equal(result.deletion.errorCode,'ORGANIZATION_DELETE_BLOCKED');
  assert.ok(f.org());
});
for(const drift of ['none','before removal','before finalization']) {
  test('Central deletion rechecks terminal proof at the storage and SQL boundaries: '+drift,async t=>{
    let armed=false,removed=0,changed=0,authorizations=0,f;
    const invalidate=()=>{
      changed++;
      f.db.prepare("UPDATE organization_management_operation_items SET result_json=json_set(result_json,'$.id',-1) WHERE operation_id=?").run(f.id);
    };
    f=await pausedCreation(t,{hooks:{beforeBatch({statements}){
      if(armed&&statements.some(s=>s.sql.startsWith('INSERT INTO organization_deleted_management_events '))){
        armed=false;
        invalidate();
      }
    }}});
    const {deletion}=await startDeletion(f.env,actor,f.org().id,crypto.randomUUID(),
      {version:f.org().management_version,confirmation:DELETION_CONFIRMATION});
    f.db.prepare("UPDATE organization_deletions SET not_before='2020-01-01' WHERE id=?").run(deletion.id);
    armed=drift==='before finalization';
    const absent=async()=>null;
    const deletionStorage={metadataLegacy:absent,metadataId:absent,metadata:async()=>removed?null:{
        '.tag':'folder',id:'id:fixture',path_lower:f.org().dropbox_root_path.toLowerCase()},
      list:async()=>({has_more:false,entries:[]}),remove:async()=>{removed++;}};
    const result=await stepDeletion(f.env,actor,deletion.id,{deletionStorage,
      authorizeOrganization:async()=>{if(++authorizations===2&&drift==='before removal')invalidate();}});
    assert.equal(changed,drift==='none'?0:1);
    assert.equal(removed,drift==='before removal'?0:1);
    assert.equal(result.deletion.state,drift==='none'?'completed':drift==='before removal'?'pending':'storage_deleted');
    assert.equal(Boolean(f.org()),drift!=='none');
    if(drift!=='none')assert.equal(f.db.prepare('SELECT count(*) n FROM organization_deleted_management_events').get().n,0);
    assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
  });
}

// Direct SQLite edits deliberately simulate inconsistent evidence. They do
// not assert that a supported writer can produce these states.
for (const [label,sql,options] of [
  ['missing cutoff','UPDATE organizations SET central_notice_cutoff_at=NULL WHERE id=$target'],
  ['missing preparation','UPDATE organizations SET central_prepared_at=NULL WHERE id=$target'],
  ['invalid preparation',"UPDATE organizations SET central_prepared_at='invalid' WHERE id=$target"],
  ['invalid cutoff',"UPDATE organizations SET central_notice_cutoff_at='invalid' WHERE id=$target"],
  ['reversed dates',"UPDATE organizations SET central_notice_cutoff_at='1970-01-01' WHERE id=$target"],
  ['future cutoff',"UPDATE organizations SET central_notice_cutoff_at='2999-01-01' WHERE id=$target"],
  ['missing reserved key','UPDATE organizations SET management_create_key=NULL WHERE id=$target'],
  ['missing item','DELETE FROM organization_management_operation_items WHERE operation_id=$operation'],
  ['non-integer result',"UPDATE organization_management_operation_items SET result_json=json_set(result_json,'$.id',CAST($target AS TEXT)) WHERE operation_id=$operation"],
  ['mark with unexpected preparation',"UPDATE organization_management_operations SET payload_json=json_set(payload_json,'$[0].centralSetup','mark') WHERE id=$operation"],
  ['prepare with unexpected cutoff',"UPDATE organizations SET central_notice_cutoff_at=central_prepared_at WHERE id=$target",{open:false}],
  ['prepare with unexpected activation',"UPDATE organization_management_operation_items SET result_json=json_set(result_json,'$.centralNoticesActivated',json('true')) WHERE operation_id=$operation",{open:false}],
]) {
  test('Central deletion cross-checks evidence: '+label,async t=>{
    const f=await pausedCreation(t,options);
    const {id,management_version:version}=f.org();
    assert.equal(f.db.prepare(sql).run({
      ...(sql.includes('$target')?{$target:id}:{}),
      ...(sql.includes('$operation')?{$operation:f.id}:{})
    }).changes,1);
    for (const audit of [true,false]) {
      f.env.ADMIN_AUDIT_OPERATIONS_V1=String(audit);
      const preview=await f.call('/organizations/'+id+'/deletion-preview');
      assert.equal(preview.eligible,false);
      assert.ok(preview.blockers.some(b=>b.code==='UNRESOLVED_OPERATION'));
      await assert.rejects(startDeletion(f.env,actor,id,crypto.randomUUID(),
        {version,confirmation:DELETION_CONFIRMATION}),{code:'ORGANIZATION_DELETE_BLOCKED'});
    }
    assert.equal(f.db.prepare('SELECT count(*) n FROM organization_deletions').get().n,0);
    assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
  });
}
test('Central deletion cross-checks evidence: cutoff lost after preview',async t=>{
  let armed=false,f;
  f=await pausedCreation(t,{hooks:{beforeBatch({statements}){
    if(armed&&statements.some(s=>s.sql.startsWith('INSERT INTO organization_deletions('))){
      armed=false;
      f.db.prepare('UPDATE organizations SET central_notice_cutoff_at=NULL WHERE id=?').run(f.org().id);
    }
  }}});
  armed=true;
  await assert.rejects(startDeletion(f.env,actor,f.org().id,crypto.randomUUID(),
    {version:f.org().management_version,confirmation:DELETION_CONFIRMATION}),/CHECK constraint/);
  assert.equal(armed,false);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM organization_deletions').get().n,0);
});

test('Central 337 isolated pair: only the post-confirmation opening reaches the assignee', async t => {
  // Simulate the lost reply once, after the cutoff was persisted. The first ticket
  // therefore has a prepared organization and a cutoff but no confirmed customer.
  const f = await fixture(t, {hooks:interrupt(cutoff,'afterSql')});
  await runLocalPair(f, actor);
});
