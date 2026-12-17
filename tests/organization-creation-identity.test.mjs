import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {persistenceFixture, deferred} from './helpers/project-persistence-fixture.mjs';
import {canonicalOrganizationName, organizationIdentity} from '../functions/_lib/organization-identity.js';
import {createOrganizationLifecycle, updateOrganizationLifecycle} from '../functions/_lib/organization-lifecycle.js';
import {onRequest} from '../functions/api/admin/organization-management/[[path]].js';
import {auditOrganizationIdentities} from '../scripts/migrations/preflight-organization-identity.mjs';
import {createInput, requestHash} from '../functions/_lib/organization-management-contract.js';
import {executeTicketCreate, getTicketCommandCapability} from '../functions/_lib/ticket-commands.js';
import {consumeTicketNotifications,listTicketNotifications} from '../functions/_lib/ticket-notifications.js';

function fixture(t,hooks={}) {
  const f=persistenceFixture(t,hooks);
  f.env.ORGANIZATION_MANAGEMENT_V1='true';f.db.exec("UPDATE users SET role='super_admin' WHERE id=1");
  f.call=async(path,body,key)=>{
    const response=await onRequest({env:f.env,request:new Request(`https://local.invalid/api/admin/organization-management${path}`,{
      method:body===undefined?'GET':'POST',headers:{...f.headers(),Origin:'https://local.invalid','Content-Type':'application/json','X-Maono-Management':'1',...(key?{'Idempotency-Key':key}:{})},body:body===undefined?undefined:JSON.stringify(body),
    })});return {status:response.status,...await response.json()};
  };
  f.start=(name,key=crypto.randomUUID())=>f.call('/operations',{kind:'create',items:[{name,ownerEmail:'other@offline.invalid',plan:'free'}]},key);
  f.step=op=>f.call(`/operations/${op.id}/step`,{retry:true});return f;
}
test('canonical names retain accents, fold Unicode/case and whitespace without truncation',()=>{
  assert.equal(canonicalOrganizationName('  MÁÕNO\t  Gestão  '),canonicalOrganizationName('máõno gestão'));
  assert.equal(canonicalOrganizationName('Cafe\u0301'),canonicalOrganizationName('CAFÉ'));
  assert.notEqual(canonicalOrganizationName('Café'),canonicalOrganizationName('Cafe'));
  assert.notEqual(canonicalOrganizationName('x'.repeat(100)+'a'),canonicalOrganizationName('x'.repeat(100)+'b'));
});
test('read-only migration preflight reports Unicode names, numeric suffixes and paths without rewriting data',()=>{
  const rows=[{id:1,name:' Cafe\u0301  Azul ',slug:'a-123456789',dropbox_root_path:'/projects/a'},
    {id:2,name:'CAFÉ AZUL',slug:'b-123456789',dropbox_root_path:'/PROJECTS/A'}];
  const before=JSON.stringify(rows),report=auditOrganizationIdentities(rows);
  assert.equal(report.ok,false);assert.deepEqual(report.conflicts.map(c=>c.kind),['name','suffix','path']);
  assert.equal(JSON.stringify(rows),before);assert.equal(JSON.stringify(report).includes('CAFÉ'),false);
});
test('migration preflight rejects missing paths, malformed rows and duplicate inventory IDs',()=>{
  const row={id:1,name:'Synthetic',slug:'synthetic',dropbox_root_path:'/projects/synthetic'};
  assert.deepEqual(auditOrganizationIdentities([row]),{ok:true,organizations:1,conflicts:[]});
  assert.deepEqual(auditOrganizationIdentities([]),{ok:true,organizations:0,conflicts:[]});
  for(const input of [null,{},'inventory',42])assert.throws(()=>auditOrganizationIdentities(input),/Invalid organization inventory/);
  const invalid=[null,[],42,Object.create(row),{id:1,name:'Synthetic',slug:'synthetic'}];
  for(const key of ['id','name','slug','dropbox_root_path']){
    const missing={...row};delete missing[key];invalid.push(missing);
    for(const value of [undefined,null,{},[]])invalid.push({...row,[key]:value});
  }
  for(const id of [0,-1,1.5,'1',NaN,Number.MAX_SAFE_INTEGER+1])invalid.push({...row,id});
  for(const key of ['name','slug','dropbox_root_path'])for(const value of ['', '   ',42])invalid.push({...row,[key]:value});
  for(const invalidRow of invalid)assert.throws(()=>auditOrganizationIdentities([invalidRow]),/Invalid organization inventory/);
  assert.throws(()=>auditOrganizationIdentities([row,{...row,name:'Another',slug:'another',dropbox_root_path:'/projects/another'}]),/Invalid organization inventory/);
  assert.equal(row.dropbox_root_path,'/projects/synthetic');
});
test('crypto identity has exactly nine digits, bounded normalized base and safe fallback',()=>{
  const rng={getRandomValues:array=>{array[0]=42;return array;}};
  for(const name of [' Máõno -- Gestão / ação ', 'Á'.repeat(160), '🌍🧭']){
    const identity=organizationIdentity(name,rng);
    assert.match(identity.slug,/^[a-z0-9]+(?:-[a-z0-9]+)*-000000042$/);assert.ok(identity.slug.length<=64);
  }
  assert.equal(organizationIdentity('🌍',rng).slug,'organizacao-000000042');
});
test('numeric collisions across different bases retry atomically and exhaustion leaves no operation',async t=>{
  const f=fixture(t);f.db.exec("INSERT INTO organizations(name,slug,dropbox_root_path) VALUES('Legacy','legacy-000000042','/projects/legacy-000000042')");
  let draws=0,forced=false;t.mock.method(crypto,'getRandomValues',a=>{a[0]=forced||++draws===1?42:43;return a;});
  const op=await f.start('Different base');assert.equal(op.status,200,JSON.stringify(op));
  assert.equal(f.db.prepare('SELECT suffix FROM organization_creation_identities').get().suffix,'000000043');assert.equal(draws,2);
  const before=f.db.prepare('SELECT COUNT(*) n FROM organization_management_operations').get().n;
  forced=true;
  const denied=await f.start('Another base');assert.equal(denied.error.code,'ORGANIZATION_IDENTITY_EXHAUSTED');
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM organization_management_operations').get().n,before);
});
test('same idempotency key concurrently reserves one operation and identity and survives lost response',async t=>{
  const f=fixture(t),key=crypto.randomUUID();
  const [a,b]=await Promise.all([f.start('Repeated',key),f.start('Repeated',key)]);assert.equal(a.id,b.id);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM organization_creation_identities').get().n,1);
  const recovered=await f.call(`/operations/by-key?key=${key}`);assert.equal(recovered.operation.id,a.id);
  const [first,second]=await Promise.all([f.step(a),f.step(b)]);assert.ok([first,second].some(r=>r.items[0].state==='succeeded'));
  const again=await f.start('Repeated',key);assert.equal(again.id,a.id);
  const row=f.db.prepare("SELECT * FROM organizations WHERE name='Repeated'").get();assert.match(row.slug,/-\d{9}$/);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM organizations WHERE name='Repeated'").get().n,1);
  const detail=await f.call(`/organizations/${row.id}`);assert.equal(detail.creationConfirmed,true);assert.equal(detail.creationOperationId,a.id);
});
test('new individual requests resolve identity on the server even for an old client supplying a slug',async t=>{
  const f=fixture(t);
  const op=await f.call('/operations',{kind:'create',items:[{name:'Automatic',slug:'manual-value',ownerEmail:'other@offline.invalid',plan:'free'}]},crypto.randomUUID());
  const out=await f.step(op);assert.equal(out.items[0].state,'succeeded');
  assert.match(f.db.prepare('SELECT slug FROM organizations WHERE id=?').get(out.items[0].result.id).slug,/^automatic-\d{9}$/);
});
test('an already persisted explicit-slug operation replays its old hash and identity',async t=>{
  const f=fixture(t),id=crypto.randomUUID(),key=crypto.randomUUID();
  const input=createInput({name:'Legacy operation',slug:'legacy-fixed',ownerEmail:'other@offline.invalid',plan:'free'});
  const hash=await requestHash({kind:'create',items:[input]});
  f.db.prepare("INSERT INTO organization_management_operations(id,actor_id,idempotency_key,payload_hash,kind,payload_json) VALUES(?,1,?,?,'create',?)").run(id,key,hash,JSON.stringify([input]));
  f.db.prepare('INSERT INTO organization_management_operation_items(operation_id,item_index) VALUES(?,0)').run(id);
  const replay=await f.call('/operations',{kind:'create',items:[input]},key);assert.equal(replay.id,id);
  const out=await f.step(replay);assert.equal(out.items[0].state,'succeeded');
  assert.equal(f.db.prepare('SELECT slug FROM organizations WHERE id=?').get(out.items[0].result.id).slug,'legacy-fixed');
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM organization_creation_identities').get().n,0);
});
test('reservation checks the complete technical path and concurrent suffix claims',async t=>{
  const f=fixture(t);let draws=0;
  f.db.exec("INSERT INTO organizations(name,slug,dropbox_root_path) VALUES('Existing path','legacy-path','/projects/new-000000042')");
  t.mock.method(crypto,'getRandomValues',array=>{array[0]=++draws<=2?42:42+draws;return array;});
  const [a,b]=await Promise.all([f.start('New'),f.start('Different')]);assert.ok(a.id,JSON.stringify(a));assert.ok(b.id,JSON.stringify(b));
  const rows=f.db.prepare('SELECT suffix,path FROM organization_creation_identities').all();
  assert.equal(new Set(rows.map(row=>row.suffix)).size,2);assert.equal(rows.some(row=>row.path==='/projects/new-000000042'),false);
});
test('final confirmation requires the configured owner and plan, not just succeeded item',async t=>{
  const f=fixture(t),op=await f.start('Confirmed');const out=await f.step(op),id=out.items[0].result.id;
  assert.equal((await f.call(`/organizations/${id}`)).creationConfirmed,true);
  f.db.prepare("UPDATE organizations SET plan='pro' WHERE id=?").run(id);
  assert.equal((await f.call(`/organizations/${id}`)).creationConfirmed,false);
  f.db.prepare("UPDATE organizations SET plan='free',management_owner_id=NULL WHERE id=?").run(id);
  assert.equal((await f.call(`/organizations/${id}`)).creationConfirmed,false);
});
test('concurrent canonical names reach the unique constraint after both prevalidations',{timeout:10000},async t=>{
  const barrier=deferred();let reads=0;
  const f=fixture(t);
  const original=f.env.DB.prepare.bind(f.env.DB);
  f.env.DB.prepare=sql=>{
    const statement=original(sql);
    if(sql==='SELECT id,name FROM organizations'){
      const all=statement.all.bind(statement);
      statement.all=async()=>{const rows=await all();if(++reads===2)barrier.resolve();await barrier.promise;return rows;};
    }return statement;
  };
  const [a,b]=await Promise.all([f.start('  Empresa  Á '),f.start('empresa á')]);
  assert.ok(a.id,JSON.stringify(a));assert.ok(b.id,JSON.stringify(b));
  const results=await Promise.all([f.step(a),f.step(b)]);
  assert.equal(results.filter(r=>r.items[0].state==='succeeded').length,1,JSON.stringify(results));
  assert.equal(results.filter(r=>r.items[0].code==='ORGANIZATION_NAME_EXISTS').length,1);
});
test('paused historical names and legacy creation/rename cannot bypass canonical checks',async t=>{
  const f=fixture(t);f.db.exec("UPDATE organizations SET name=' Café  Azul ',active=0 WHERE id=1");
  const available=await f.call('/name-availability?name='+encodeURIComponent('CAFÉ azul'));assert.equal(available.available,false);
  await assert.rejects(createOrganizationLifecycle(f.env,{name:'cafe\u0301 azul',slug:'another',active:false}),{code:'ORGANIZATION_NAME_EXISTS'});
  await assert.rejects(updateOrganizationLifecycle(f.env,2,{name:'CAFÉ AZUL'}),{code:'ORGANIZATION_NAME_EXISTS'});
  const imported=await f.call('/import/validate',{csv:'nome,slug,descricao,plano,responsavel_email\nCAFÉ AZUL,csv-name,,free,other@offline.invalid'});assert.equal(imported.status,410);assert.equal(imported.error.code,'ORGANIZATION_IMPORT_RETIRED');
});
test('exact active owner lookup is not truncated by partial matches and ineligible owner is rechecked',async t=>{
  const f=fixture(t);
  for(let i=0;i<22;i++)f.db.prepare('INSERT INTO users(email,name,role,password_hash) VALUES(?,?,?,?)').run(`a${i}-other@offline.invalid`,'Other candidate','client','not-a-login');
  const found=await f.call('/candidates?q=other%40offline.invalid&exact=1');assert.deepEqual(found.users.map(u=>u.id),[2]);
  const op=await f.start('Eligibility');f.db.exec('UPDATE users SET active=0 WHERE id=2');
  const out=await f.step(op);assert.equal(out.items[0].code,'ORGANIZATION_OWNER_INELIGIBLE');
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM organizations WHERE name='Eligibility'").get().n,0);
});
test('owner deactivation during configuration preserves a recoverable original operation',async t=>{
  let once=true;
  const f=fixture(t,{beforeBatch:({db,statements})=>{
    if(once&&statements.some(statement=>statement.sql.includes('INSERT INTO organization_users'))){once=false;db.exec('UPDATE users SET active=0 WHERE id=2');}
  }});
  const op=await f.start('Configuration race');let out=await f.step(op);
  assert.equal(out.items[0].state,'partial');assert.equal(out.items[0].code,'ORGANIZATION_OWNER_INELIGIBLE');assert.equal(out.items[0].retryable,true);
  const id=out.items[0].result.id;out=await f.step(op);assert.equal(out.items[0].state,'partial');assert.equal(out.items[0].result.id,id);
  f.db.exec('UPDATE users SET active=1 WHERE id=2');out=await f.step(op);assert.equal(out.items[0].state,'succeeded');assert.equal(out.items[0].result.id,id);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM organizations WHERE name='Configuration race'").get().n,1);
});
test('reserved suffix is protected from explicit import/legacy identities',async t=>{
  const f=fixture(t),op=await f.start('Reserved');assert.ok(op.id);
  const {suffix}=f.db.prepare('SELECT suffix FROM organization_creation_identities').get();
  await assert.rejects(createOrganizationLifecycle(f.env,{name:'Other',slug:`other-${suffix}`,active:false}),/ORGANIZATION_IDENTITY_COLLISION/);
});
test('migration fails on historical duplicate suffixes without changing old identities',()=>{
  const db=new DatabaseSync(':memory:');try{
    const schema=readFileSync(new URL('../schema.sql',import.meta.url),'utf8').split('-- Organization creation identity (migration 0043)')[0];db.exec(schema);
    db.exec("INSERT INTO organizations(name,slug,dropbox_root_path) VALUES('A','a-123456789','/projects/a-123456789'),('B','b-123456789','/projects/b-123456789')");
    db.exec('BEGIN');assert.throws(()=>db.exec(readFileSync(new URL('../migrations/0043_organization_creation_identity.sql',import.meta.url),'utf8')),/UNIQUE/);db.exec('ROLLBACK');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM organizations').get().n,2);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM pragma_table_info('organizations') WHERE name='canonical_name'").get().n,0);
  }finally{db.close();}
});

test('N1 baseline: a READY managed organization resumes without a new created event', async t => {
  const f = fixture(t);
  const operation = await f.start('N1 synthetic recovery');
  const result = await f.step(operation);
  assert.equal(result.items[0].state, 'succeeded');
  const id = result.items[0].result.id;
  const row = f.db.prepare('SELECT * FROM organizations WHERE id=?').get(id);
  assert.equal(row.storage_status, 'READY');
  assert.ok(row.management_create_key);
  const outboxCount = () => f.db.prepare('SELECT count(*) AS n FROM ticket_command_outbox').get().n;
  const before = outboxCount();
  const management = {
    creationKey: row.management_create_key,
    actorId: row.management_actor_id,
    requestId: row.management_request_id,
    reason: row.management_reason,
  };
  const body = { name: row.name, slug: row.slug, dropboxRootPath: row.dropbox_root_path };
  let created = 0;
  const opts = {
    management,
    observe: async (_, event) => { if (event.type === 'created') created++; },
    ensureStorage: async () => assert.fail('READY storage must not be provisioned again'),
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    const replay = await createOrganizationLifecycle(f.env, body, opts);
    assert.equal(replay.organization.id, id);
    assert.equal(replay.resumed, true);
  }
  assert.equal(created, 0);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM organizations WHERE name=?').get(row.name).n, 1);
  assert.equal(outboxCount(), before);
});

test('N1a persists an explicit create-only client intent with the authenticated actor, without notices',async t=>{
  const f=fixture(t);
  const key=crypto.randomUUID();
  const input={name:'N1 synthetic customer',ownerEmail:'other@offline.invalid',plan:'free',centralCustomer:true};
  const run=()=>f.call('/operations',{kind:'create',items:[input]},key);
  const before=f.db.prepare('SELECT count(*) n FROM ticket_command_outbox').get().n;
  const initial=await run();assert.equal(initial.status,200,JSON.stringify(initial.error));
  const record=f.db.prepare('SELECT actor_id,payload_json FROM organization_management_operations WHERE id=?').get(initial.id);
  assert.equal(record.actor_id,1);
  assert.equal(JSON.parse(record.payload_json)[0].centralCustomer,true);
  const result=await f.step(initial);
  assert.equal(result.items[0].state,'succeeded');
  const id=result.items[0].result.id;
  assert.equal((await run()).id,initial.id);
  assert.equal((await run()).id,initial.id);
  assert.equal(f.db.prepare('SELECT count(*) n FROM organizations WHERE name=?').get(input.name).n,1);
  assert.equal(f.db.prepare('SELECT count(*) n FROM ticket_command_outbox').get().n,before);
  assert.equal(f.db.prepare('SELECT count(*) n FROM ticket_notifications WHERE organization_id=?').get(id).n,0);
  const changed=await f.call('/operations',{kind:'create',items:[{...input,centralCustomer:false}]},key);
  assert.equal(changed.status,409);
  assert.equal(changed.error.code,'ORGANIZATION_IDEMPOTENCY_CONFLICT');
});

test('N1a keeps old request shape and hash when client is absent or unchecked',async t=>{
  const f=fixture(t);
  const original={name:'N1 synthetic unclassified',description:'',plan:'free',ownerEmail:'other@offline.invalid'};
  const key=crypto.randomUUID();
  const initial=await f.call('/operations',{kind:'create',items:[original]},key);
  assert.equal(initial.status,200);
  const record=f.db.prepare('SELECT payload_hash,payload_json FROM organization_management_operations WHERE id=?').get(initial.id);
  assert.equal(record.payload_hash,await requestHash({kind:'create',items:[original]}));
  assert.equal(Object.hasOwn(JSON.parse(record.payload_json)[0],'centralCustomer'),false);
  const replay=await f.call('/operations',{kind:'create',items:[{...original,centralCustomer:false}]},key);
  assert.equal(replay.id,initial.id);
});

test('N1a refuses client marking by an ordinary admin and leaves no operation',async t=>{
  const f=fixture(t);
  f.db.exec("UPDATE users SET role='admin' WHERE id=1");
  const res=await f.call('/operations',{kind:'create',items:[{name:'N1 denied',ownerEmail:'other@offline.invalid',centralCustomer:true}]},crypto.randomUUID());
  assert.equal(res.status,403);
  assert.equal(f.db.prepare('SELECT count(*) n FROM organization_management_operations').get().n,0);
});

test('N1a refuses nonboolean marks and retroactive changes',async t=>{
  const f=fixture(t);
  const attempt= (kind,item)=>f.call('/operations',{kind,items:[item]},crypto.randomUUID());
  const invalid=await attempt('create',{name:'N1 invalid',ownerEmail:'other@offline.invalid',centralCustomer:'true'});
  assert.equal(invalid.status,400);
  const change=await attempt('change',{id:1,version:0,reason:'Synthetic only',centralCustomer:true});
  assert.equal(change.status,400);
  assert.equal(f.db.prepare('SELECT count(*) n FROM organization_management_operations').get().n,0);
});

function enableCentralPreparation(f) {
  f.db.exec(readFileSync(new URL('../scripts/migrations/candidates/central_n1_organization_preparation.sql', import.meta.url),'utf8'));
  Object.assign(f.env, { MAONO_TICKET_ONBOARDING_ENABLED:'true', MAONO_TICKET_COMMANDS_ENABLED:'true', MAONO_TICKET_TRIAGE_ENABLED:'true' });
}
function startCentralCustomer(f,name) {
  return f.call('/operations',{kind:'create',items:[{name,ownerEmail:'other@offline.invalid',centralCustomer:true}]},crypto.randomUUID());
}

test('N1b recovers after READY but before preparation, preserving one record and sending nothing',async t=>{
  let interrupt=true;
  const f=fixture(t,{beforeSql:({sql,db,args})=>{
    if(interrupt&&sql.includes('UPDATE organizations SET central_prepared_at=')){
      interrupt=false;
      assert.equal(db.prepare('SELECT storage_status FROM organizations WHERE id=?').get(args[1]).storage_status,'READY');
      throw new Error('controlled local interruption before marker');
    }
  }});
  enableCentralPreparation(f);
  const op=await startCentralCustomer(f,'N1b synthetic retry');
  const first=await f.step(op);
  assert.equal(first.items[0].state,'partial');
  assert.equal(first.items[0].retryable,true);
  const id=first.items[0].result.id;
  const marker=()=>f.db.prepare('SELECT central_prepared_at FROM organizations WHERE id=?').get(id)?.central_prepared_at;
  assert.equal(marker(),null);
  const second=await f.step(op);
  assert.equal(second.items[0].state,'succeeded',JSON.stringify(second.items[0]));
  assert.equal(second.items[0].result.id,id);
  assert.equal(second.items[0].result.centralPrepared,true);
  const prepared=marker();assert.ok(Number.isFinite(Date.parse(prepared)));
  const third=await f.step(op);
  assert.equal(third.items[0].result.id,id);
  assert.deepEqual(marker(),prepared);
  for(const table of ['ticket_commands','ticket_command_outbox','ticket_notifications']){
    assert.equal(f.db.prepare(`SELECT count(*) n FROM ${table} WHERE organization_id=?`).get(id).n,0);
  }
});

test('N1b retains the original marker when a successful write loses its response',async t=>{
  let interrupt=true;
  const f=fixture(t,{afterSql:({sql,value})=>{
    if(interrupt&&sql.includes('UPDATE organizations SET central_prepared_at=')&&value?.meta?.changes===1){
      interrupt=false;throw new Error('controlled response loss after marker commit');
    }
  }});
  enableCentralPreparation(f);
  const op=await startCentralCustomer(f,'N1b response loss');
  const first=await f.step(op);
  assert.equal(first.items[0].state,'partial');
  const id=first.items[0].result.id;
  const marker=()=>f.db.prepare('SELECT central_prepared_at FROM organizations WHERE id=?').get(id)?.central_prepared_at;
  const prepared=marker();assert.ok(Number.isFinite(Date.parse(prepared)));
  assert.equal((await f.step(op)).items[0].state,'succeeded');
  assert.deepEqual(marker(),prepared);
});

test('N1b blocks a pause that lands after readiness inspection, before the preparation write',async t=>{
  let paused;
  const f=fixture(t,{beforeSql:({sql,db,args})=>{
    if(!paused&&sql.includes('UPDATE organizations SET central_prepared_at=')){
      const [organizationId]=args;
      paused=db.prepare('UPDATE organizations SET active=0 WHERE id=? AND active=1 RETURNING id').get(organizationId);
    }
  }});
  enableCentralPreparation(f);
  const op=await startCentralCustomer(f,'N1b pause');
  const row=(await f.step(op)).items[0];
  assert.equal(row.state,'partial');
  assert.equal(row.code,'CENTRAL_ONBOARDING_NOT_READY');
  const org=f.db.prepare('SELECT id,active,central_prepared_at FROM organizations WHERE management_create_key=?').get(op.id+':0');
  assert.equal(org.id,row.result.id);
  assert.equal(paused?.id,org.id);
  assert.equal(org.active,0);
  assert.equal(org.central_prepared_at,null);
  t.diagnostic(`organization=${org.id} paused=${paused.id} active=${org.active} prepared=${org.central_prepared_at}`);
});

test('N1b leaves unmarked organizations and reserved control IDs alone',async t=>{
  const f=fixture(t);
  enableCentralPreparation(f);
  const unmarked=await f.start('N1b unmarked');
  const u=(await f.step(unmarked)).items[0];assert.equal(u.state,'succeeded');
  f.db.exec("INSERT INTO organizations(id,name,slug,dropbox_root_path,storage_status) VALUES(8,'Fixture floor','fixture-floor','/projects/fixture-floor','READY')");
  const control=await startCentralCustomer(f,'N1b reserved control');
  const c=(await f.step(control)).items[0];assert.equal(c.state,'succeeded');assert.equal(c.result.id,9);
  for(const id of [1,2,u.result.id,c.result.id]) {
    assert.equal(f.db.prepare('SELECT * FROM ticket_command_backfills WHERE organization_id=?').get(id),undefined);
    assert.equal(f.db.prepare('SELECT count(*) n FROM ticket_notifications WHERE organization_id=?').get(id).n,0);
  }
});

test('N1b leaves no readiness marker when a required ticket trigger is missing',async t=>{
  const f=fixture(t);
  enableCentralPreparation(f);
  f.db.exec('DROP TRIGGER ticket_events_no_update');
  const op=await startCentralCustomer(f,'N1b schema not ready');
  const row=(await f.step(op)).items[0];
  assert.equal(row.state,'partial');
  assert.equal(row.code,'CENTRAL_ONBOARDING_NOT_READY');
  assert.equal(f.db.prepare('SELECT central_prepared_at FROM organizations WHERE id=?').get(row.result.id).central_prepared_at,null);
});

test('N1b does not alter an incompatible existing marker',async t=>{
  let inserted;
  const f=fixture(t,{beforeSql:({sql,db,args})=>{
    if(!inserted&&sql.includes('UPDATE organizations SET central_prepared_at=')){
      const [organizationId]=args;
      inserted=db.prepare(`INSERT INTO ticket_command_backfills
        (organization_id,status,schema_version,source_count,canonical_count,pending_count,skipped_count,last_run_id)
        VALUES (?,'pending',1,8,5,3,0,'older-attempt') RETURNING *`).get(organizationId);
    }
  }});
  enableCentralPreparation(f);
  const op=await startCentralCustomer(f,'N1b existing marker');
  const row=(await f.step(op)).items[0];
  assert.equal(row.state,'partial');
  assert.equal(row.code,'CENTRAL_ONBOARDING_NOT_READY');
  const org=f.db.prepare('SELECT id,central_prepared_at FROM organizations WHERE management_create_key=?').get(op.id+':0');
  assert.equal(org.id,row.result.id);
  assert.equal(org.central_prepared_at,null);
  assert.equal(inserted?.organization_id,org.id);
  const marker=f.db.prepare('SELECT * FROM ticket_command_backfills WHERE organization_id=?').get(org.id);
  assert.deepEqual(marker,inserted);
  assert.equal(marker.status,'pending');
  assert.equal(marker.last_run_id,'older-attempt');
  assert.equal(marker.pending_count,3);
  t.diagnostic(`organization=${org.id} marker=${marker.organization_id} run=${marker.last_run_id} pending=${marker.pending_count} prepared=${org.central_prepared_at}`);
});

test('N1b leaves a nonempty legacy source untouched, even if its ticket is inactive',async t=>{
  let legacyCreated=false;
  const f=fixture(t,{beforeSql:({sql,db,args})=>{
    if(!legacyCreated&&sql.includes('FROM organization_management_events WHERE organization_id=')
      && String(args[1]).endsWith(':configured')){
      legacyCreated=true;
      db.exec('CREATE TABLE tickets (id INTEGER PRIMARY KEY, organization_id INTEGER NOT NULL, active INTEGER)');
      db.prepare('INSERT INTO tickets VALUES(1,?,0)').run(args[0]);
    }
  }});
  enableCentralPreparation(f);
  const op=await startCentralCustomer(f,'N1b legacy source');
  const row=(await f.step(op)).items[0];
  assert.equal(row.state,'partial');
  assert.equal(row.code,'CENTRAL_ONBOARDING_LEGACY_PRESENT');
  assert.equal(f.db.prepare('SELECT central_prepared_at FROM organizations WHERE id=?').get(row.result.id).central_prepared_at,null);
  assert.equal(f.db.prepare('SELECT count(*) n FROM tickets').get().n,1);
});

test('N1b rollout check: preparation leaves the empty organization eligible and preserves linked-data protection',async t=>{
  const f=fixture(t);
  enableCentralPreparation(f);
  f.env.ORGANIZATION_PERMANENT_DELETE_V1='true';
  const op=await startCentralCustomer(f,'N1b deletion review only');
  const row=(await f.step(op)).items[0];
  assert.equal(row.state,'succeeded');
  const id=row.result.id;
  f.db.prepare("UPDATE organizations SET active=0,storage_status='DISABLED',updated_at='2020-01-01 00:00:00' WHERE id=?").run(id);
  assert.ok(f.db.prepare('SELECT central_prepared_at FROM organizations WHERE id=?').get(id).central_prepared_at);
  assert.equal(f.db.prepare('SELECT * FROM ticket_command_backfills WHERE organization_id=?').get(id),undefined);
  const empty=await f.call(`/organizations/${id}/deletion-preview`);
  assert.equal(empty.status,200);
  assert.equal(empty.eligible,true,JSON.stringify(empty.blockers));
  f.db.prepare("INSERT INTO projects(organization_id,name,slug,active,dropbox_root_path) VALUES(?,'Linked fixture','linked-fixture',0,'/projects/linked-fixture')").run(id);
  const linked=await f.call(`/organizations/${id}/deletion-preview`);
  assert.equal(linked.status,200);
  assert.equal(linked.eligible,false);
  assert.ok(linked.blockers.some(blocker=>blocker.code==='LINKED_DATA'));
  f.db.prepare("DELETE FROM projects WHERE organization_id=?").run(id); // switch synthetic blocker type only
  f.db.prepare("INSERT INTO organization_tickets(organization_id,subject,description,created_by) VALUES(?,'Synthetic ticket','Synthetic',1)").run(id);
  const afterTicket=(await f.call(`/organizations/${id}/deletion-preview`));
  assert.ok(afterTicket.blockers.some(blocker=>blocker.code==='LINKED_DATA'));
  assert.equal(f.db.prepare('SELECT count(*) n FROM organization_tickets WHERE organization_id=?').get(id).n,1);
  assert.ok(f.db.prepare('SELECT id FROM organizations WHERE id=?').get(id));
});

test('N1b capability requires original classification provenance and a valid readiness timestamp',async t=>{
  const f=fixture(t);
  enableCentralPreparation(f);
  const op=await startCentralCustomer(f,'N1b verified provenance');
  const made=(await f.step(op)).items[0];
  const id=made.result.id;
  assert.equal(await getTicketCommandCapability(f.env,id),true);
  const unmarked=(await f.step(await f.start('N1b unmarked with timestamp'))).items[0].result.id;
  // Fixture-only corruption: prove a timestamp is not accepted as proof of classification.
  f.db.prepare("UPDATE organizations SET central_prepared_at=CURRENT_TIMESTAMP WHERE id=?").run(unmarked);
  assert.equal(await getTicketCommandCapability(f.env,unmarked),false);
  f.db.prepare("UPDATE organizations SET central_prepared_at='invalid fixture date' WHERE id=?").run(id);
  assert.equal(await getTicketCommandCapability(f.env,id),false);
});
test('N1b missing schema is recoverable without a duplicate or any automatic notice',async t=>{
  const f=fixture(t);
  Object.assign(f.env,{MAONO_TICKET_ONBOARDING_ENABLED:'true',MAONO_TICKET_COMMANDS_ENABLED:'true',MAONO_TICKET_TRIAGE_ENABLED:'true'});
  const op=await startCentralCustomer(f,'N1b schema wait');
  const first=(await f.step(op)).items[0];
  assert.equal(first.state,'partial');
  assert.equal(first.code,'CENTRAL_ONBOARDING_SCHEMA_REQUIRED');
  assert.equal(await getTicketCommandCapability(f.env,first.result.id),false);
  enableCentralPreparation(f);
  const second=(await f.step(op)).items[0];
  assert.equal(second.state,'succeeded');
  assert.equal(second.result.id,first.result.id);
  assert.equal(f.db.prepare('SELECT count(*) n FROM ticket_notifications WHERE organization_id=?').get(first.result.id).n,0);
});


test('N2b new-customer management setup delivers and shows one in-app notice with no organization list',async t=>{
  const f=fixture(t);
  enableCentralPreparation(f);
  f.db.exec(readFileSync(new URL('../scripts/migrations/candidates/central_n2_notification_epoch.sql',import.meta.url),'utf8'));
  f.db.exec(readFileSync(new URL('../scripts/migrations/candidates/central_n2_recipient_preferences.sql',import.meta.url),'utf8'));
  Object.assign(f.env,{MAONO_TICKET_NOTIFICATION_EPOCH_FENCE_ENABLED:'true',MAONO_TICKET_NOTIFICATION_AUTO_ACTIVATE_ENABLED:'true',
    MAONO_TICKET_NOTIFICATION_CONSUMER_ENABLED:'true',MAONO_TICKET_NOTIFICATIONS_ENABLED:'true',MAONO_TICKET_SELECTIVE_ACCESS_ENABLED:'true',MAONO_RUNTIME_ENV:'local'});
  const off=await startCentralCustomer(f,'N2b gate off');
  const offRow=(await f.step(off)).items[0];
  assert.equal(offRow.state,'succeeded');
  assert.equal(offRow.result.centralPrepared,true);
  assert.equal(f.db.prepare('SELECT central_notice_cutoff_at FROM organizations WHERE id=?').get(offRow.result.id).central_notice_cutoff_at,null);
  f.db.exec('UPDATE central_notice_settings SET enabled=1 WHERE id=1');
  const op=await startCentralCustomer(f,'N2b new customer');
  const completed=(await f.step(op)).items[0];
  assert.equal(completed.state,'succeeded',JSON.stringify(completed));
  const id=completed.result.id;
  assert.equal(completed.result.centralNoticesActivated,true);
  const cutoff=f.db.prepare('SELECT central_notice_cutoff_at AS cutoff FROM organizations WHERE id=?').get(id).cutoff;
  assert.ok(cutoff);
  assert.equal((await f.step(op)).items[0].result.id,id);
  assert.equal(f.db.prepare('SELECT central_notice_cutoff_at AS cutoff FROM organizations WHERE id=?').get(id).cutoff,cutoff);
  f.db.prepare("INSERT INTO organization_users(organization_id,user_id,access_level) VALUES(?,1,'owner')").run(id);
  const author={id:1,role:'super_admin',activeOrganizationId:id};
  const recipient={id:2,role:'client',activeOrganizationId:id};
  const request=new Request('https://local.invalid/ticket',{method:'POST',headers:{'Idempotency-Key':'n2b-e2e-fixture','Content-Type':'application/json'}});
  const out=await executeTicketCreate(f.env,id,author,{subject:'New fixture ticket',description:'Test',category:'support',priority:'normal',
    assignedTo:2,demandNature:'question_request',expectedResult:'Testing',context:'Fixture',impact:'team',urgency:'soon',priorityReason:'',triageAnswers:{},triageFormVersion:1},request);
  assert.equal((await consumeTicketNotifications(f.env)).delivered,1);
  const inbox=await listTicketNotifications(f.env,id,recipient);
  assert.equal(inbox.unread,1);
  assert.deepEqual(inbox.items.map(item=>item.ticketId),[out.ticket.id]);
  assert.equal((await consumeTicketNotifications(f.env)).delivered,0);
  assert.equal(await listTicketNotifications(f.env,offRow.result.id,recipient).then(result=>result.enabled),false);
});

function configureCustomerNotices(f, open = true) {
  enableCentralPreparation(f);
  for (const file of ['central_n2_notification_epoch','central_n2_recipient_preferences']) {
    f.db.exec(readFileSync(new URL('../scripts/migrations/candidates/' + file + '.sql',import.meta.url),'utf8'));
  }
  Object.assign(f.env,{MAONO_TICKET_NOTIFICATION_EPOCH_FENCE_ENABLED:'true', MAONO_TICKET_NOTIFICATION_AUTO_ACTIVATE_ENABLED:'true'});
  if (open) f.db.exec('UPDATE central_notice_settings SET enabled=1 WHERE id=1');
}

test('N1 reservation rejects client-supplied setup and never upgrades a mark-only request on replay',async t=>{
  const f=fixture(t);
  const key=crypto.randomUUID();
  const item={name:'Customer intent only',ownerEmail:'other@offline.invalid',centralCustomer:true};
  const create=payload=>f.call('/operations',{kind:'create',items:[payload]},key);
  assert.equal((await create({...item,centralSetup:'activate'})).status,400);
  const op=await create(item);
  configureCustomerNotices(f);
  assert.equal((await create(item)).id,op.id);
  const done=(await f.step(op)).items[0];
  assert.equal(done.state,'succeeded');
  const row=f.db.prepare('SELECT central_prepared_at,central_notice_cutoff_at FROM organizations WHERE id=?').get(done.result.id);
  assert.deepEqual(Object.values(row),[null,null]);
});

test('N2 reservation made while delivery is paused never starts notices on later execution',async t=>{
  const f=fixture(t);
  configureCustomerNotices(f,false);
  const op=await startCentralCustomer(f,'Paused at request');
  f.db.exec('UPDATE central_notice_settings SET enabled=1 WHERE id=1');
  const done=(await f.step(op)).items[0];
  assert.equal(done.state,'succeeded');
  assert.equal(done.result.centralPrepared,true);
  assert.equal(f.db.prepare('SELECT central_notice_cutoff_at FROM organizations WHERE id=?').get(done.result.id).central_notice_cutoff_at,null);
});

for (const pause of ['onboarding','activation','global']) {
  test('N2 interrupted setup cannot report success with a missing cutoff on retry: '+pause,async t=>{
    let once=true;
    const f=fixture(t,{beforeSql({sql}){
      if (once && sql.includes('UPDATE organizations SET central_notice_cutoff_at=')) {
        once=false;
        throw new Error('synthetic interruption');
      }
    }});
    configureCustomerNotices(f);
    const op=await startCentralCustomer(f,'Interrupted '+pause);
    const first=(await f.step(op)).items[0];
    assert.equal(first.state,'partial');
    assert.equal(once,false);
    const read=()=>f.db.prepare('SELECT central_notice_cutoff_at,central_prepared_at FROM organizations WHERE id=?').get(first.result.id);
    const original=read().central_prepared_at;
    const flag=pause==='onboarding'?'MAONO_TICKET_ONBOARDING_ENABLED':'MAONO_TICKET_NOTIFICATION_AUTO_ACTIVATE_ENABLED';
    if (pause==='global') f.db.exec('UPDATE central_notice_settings SET enabled=0 WHERE id=1');
    else f.env[flag]='false';
    const held=(await f.step(op)).items[0];
    assert.equal(held.state,'partial');
    assert.equal(held.retryable,true);
    assert.equal(read().central_notice_cutoff_at,null);
    if (pause==='global') f.db.exec('UPDATE central_notice_settings SET enabled=1 WHERE id=1');
    else f.env[flag]='true';
    const completed=(await f.step(op)).items[0];
    assert.equal(completed.state,'succeeded');
    assert.equal(completed.result.id,first.result.id);
    assert.equal(completed.result.centralNoticesActivated,true);
    assert.equal(read().central_prepared_at,original);
    assert.ok(read().central_notice_cutoff_at);
    assert.equal(f.db.prepare('SELECT COUNT(*) n FROM ticket_notifications').get().n,0);
  });
}

test('N2 lost cutoff confirmation preserves the first cutoff and a single creation',async t=>{
  let once=true;
  const f=fixture(t,{afterSql({sql,value}){
    if (once && sql.includes('UPDATE organizations SET central_notice_cutoff_at=') && value?.meta?.changes===1) {
      once=false;
      throw new Error('synthetic response lost after commit');
    }
  }});
  configureCustomerNotices(f);
  const op=await startCentralCustomer(f,'Lost response');
  const first=(await f.step(op)).items[0];
  assert.equal(first.state,'partial');
  const read=()=>f.db.prepare('SELECT central_notice_cutoff_at FROM organizations WHERE id=?').get(first.result.id).central_notice_cutoff_at;
  const cutoff=read();
  assert.ok(cutoff);
  assert.doesNotMatch(first.error,/Nenhum aviso foi ativado/);
  const done=(await f.step(op)).items[0];
  assert.equal(done.state,'succeeded');
  assert.equal(done.result.id,first.result.id);
  assert.equal(read(),cutoff);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM organizations WHERE name='Lost response'").get().n,1);
});

test('N2 an unknown global setting cannot authorize a new cutoff or allocate a second identity',async t=>{
  const f=fixture(t);
  configureCustomerNotices(f);
  const key=crypto.randomUUID();
  const create=()=>f.call('/operations',{kind:'create',items:[{name:'Unavailable setting',ownerEmail:'other@offline.invalid',centralCustomer:true}]},key);
  f.db.exec('DELETE FROM central_notice_settings');
  assert.equal((await create()).status,503);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM organization_management_operations').get().n,0);
  f.db.exec('INSERT INTO central_notice_settings(id,enabled) VALUES(1,1)');
  const op=await create();
  assert.equal(op.status,200);
  f.db.exec('DELETE FROM central_notice_settings');
  assert.equal((await create()).id,op.id);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM organization_creation_identities').get().n,1);
});

test('N2 an interrupted activation remains pending if the gate closes during the cutoff write',async t=>{
  let close=true;
  const f=fixture(t,{beforeSql({sql,db}){
    if (close && sql.includes('UPDATE organizations SET central_notice_cutoff_at=')) {
      close=false;
      db.exec('UPDATE central_notice_settings SET enabled=0 WHERE id=1');
    }
  }});
  configureCustomerNotices(f);
  const op=await startCentralCustomer(f,'Closing during activation');
  const partial=(await f.step(op)).items[0];
  assert.equal(partial.state,'partial');
  assert.equal(partial.code,'CENTRAL_NOTIFICATION_ACTIVATION_PENDING');
  assert.equal(f.db.prepare('SELECT central_notice_cutoff_at FROM organizations WHERE id=?').get(partial.result.id).central_notice_cutoff_at,null);
  f.db.exec('UPDATE central_notice_settings SET enabled=1 WHERE id=1');
  const resumed=(await f.step(op)).items[0];
  assert.equal(resumed.state,'succeeded');
  assert.equal(resumed.result.centralNoticesActivated,true);
  assert.equal(resumed.result.id,partial.result.id);
});

test('N1 reservation without preparation cannot gain capability from an inconsistent timestamp',async t=>{
  const f=fixture(t);
  const op=await startCentralCustomer(f,'No preparation requested');
  const done=(await f.step(op)).items[0];
  assert.equal(done.state,'succeeded');
  enableCentralPreparation(f);
  f.db.prepare("UPDATE organizations SET central_prepared_at=CURRENT_TIMESTAMP WHERE id=?").run(done.result.id);
  assert.equal(await getTicketCommandCapability(f.env,done.result.id),false);
});

test('N1 unknown plan is rejected before organization creation or storage writes',async t=>{
  const f=fixture(t);
  configureCustomerNotices(f);
  const op=await startCentralCustomer(f,'Legacy reservation');
  f.db.prepare("UPDATE organization_management_operations SET payload_json=json_remove(payload_json,'$[0].centralSetup') WHERE id=?").run(op.id);
  const calls=f.calls.length;
  const item=(await f.step(op)).items[0];
  assert.equal(item.state,'failed');
  assert.equal(item.code,'CENTRAL_ONBOARDING_PLAN_REQUIRED');
  assert.equal(item.retryable,false);
  assert.equal((await f.step(op)).items[0].attempts,1);
  assert.equal(f.calls.length,calls);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM organizations WHERE management_create_key=?').get(op.id+':0').n,0);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM organization_creation_identities WHERE operation_id=?').get(op.id).n,1);
});
