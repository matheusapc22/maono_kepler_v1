import { historicalExecutionSchema } from './helpers/deletion-historical-execution.mjs';
import test from 'node:test';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {persistenceFixture} from './helpers/project-persistence-fixture.mjs';
import {onRequest} from '../functions/api/admin/organization-management/[[path]].js';
import {onRequest as legacy} from '../functions/api/admin/organizations/[id].js';
const phrase='EXCLUIR PERMANENTEMENTE';
function fixture(t,options={}) {
  let exists=true,removeCount=0,fail=options.fail||false,changed=false;
  const f=persistenceFixture(t,{...options.hooks,beforeProvider:async call=>{
    const {op,args}=call;
    if(op==='get_metadata'&&args.path.startsWith('/organizations/'))return options.legacy?Response.json({'.tag':'folder',id:'id:legacy',path_lower:args.path}):Response.json({error_summary:'path/not_found/...'}, {status:409});
    if(options.provider)return options.provider(call);
    if(op==='get_metadata')return exists?Response.json({'.tag':'folder',id:changed?'id:replacement':'id:delete-qa',path_lower:'/projects/delete-qa'}):Response.json({error_summary:'path/not_found/...'}, {status:409});
    if(op==='list_folder')return Response.json({entries:options.entries||[],has_more:false});
    if(op==='delete_v2'){removeCount++;assert.equal(args.path,'id:delete-qa');if(fail)return Response.json({error_summary:'permission_denied'}, {status:403});exists=false;return Response.json({metadata:{'.tag':'folder',id:'id:delete-qa'}});}
    throw new Error('Unexpected provider '+op);
  }});
  f.env.ORGANIZATION_MANAGEMENT_V1='true';f.env.ORGANIZATION_PERMANENT_DELETE_V1='true';
  f.db.exec(`UPDATE users SET role='super_admin' WHERE id=1;
    INSERT INTO organizations(id,name,slug,dropbox_root_path,active,storage_status,updated_at) VALUES(3,'Delete QA','delete-qa','/projects/delete-qa',0,'DISABLED','2020-01-01 00:00:00');
    INSERT INTO organization_users(organization_id,user_id,access_level) VALUES(3,1,'owner');
    UPDATE organizations SET management_owner_id=1 WHERE id=3;
    UPDATE organizations SET updated_at='2020-01-01 00:00:00' WHERE id=3;`);
  f.version=()=>f.db.prepare('SELECT management_version v FROM organizations WHERE id=3').get().v;
  f.call=async(path,body,headers={},user=1)=>{const response=await onRequest({env:f.env,request:new Request('https://local.invalid/api/admin/organization-management'+path,{method:body===undefined?'GET':'POST',headers:{...f.headers(user),Origin:'https://local.invalid','Content-Type':'application/json','X-Maono-Management':'1',...headers},body:body===undefined?undefined:JSON.stringify(body)})});return {status:response.status,data:await response.json()};};
  f.start=async(key=crypto.randomUUID())=>{const r=await f.call('/organizations/3/permanent-delete',{version:f.version(),confirmation:phrase},{'Idempotency-Key':key});assert.equal(r.status,200,JSON.stringify(r.data));f.db.prepare("UPDATE organization_deletions SET not_before='2020-01-01T00:00:00Z' WHERE id=?").run(r.data.deletion.id);return r.data.deletion;};
  f.step=async d=>(await f.call(`/deletions/${d.id}/step`,{})).data.deletion;
  f.removeCount=()=>removeCount;f.setFail=x=>fail=x;f.changeFolder=()=>changed=true;
  return f;
}
test('empty organization: real HTTP, session, ACL, SQL and Dropbox adapter delete by immutable ID; audit and global users survive',async t=>{
  const f=fixture(t);const p=await f.call('/organizations/3/deletion-preview');assert.equal(p.status,200);assert.equal(p.data.eligible,true,JSON.stringify(p.data));
  const d=await f.start();assert.equal(d.state,'pending');assert.equal(f.removeCount(),0);
  assert.equal((await f.step(d)).state,'completed');assert.equal(f.removeCount(),1);
  assert.equal(f.db.prepare('SELECT * FROM organizations WHERE id=3').get(),undefined);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM users').get().n,2);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM organizations').get().n,2);
  assert.ok(f.db.prepare('SELECT COUNT(*) n FROM organization_deleted_management_events WHERE organization_id=3').get().n>0);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM organization_deletion_audit').get().n,3);
  assert.equal((await f.step(d)).state,'completed');assert.equal(f.removeCount(),1);
  assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);assert.equal(f.db.prepare('PRAGMA quick_check').get().quick_check,'ok');
});
test('confirmation must match literally, metadata version must match, and cross-origin/non-super-admin fail before provider',async t=>{
  const f=fixture(t);
  for(const confirmation of ['',phrase+' ',phrase.toLowerCase(),' '+phrase]){const r=await f.call('/organizations/3/permanent-delete',{version:f.version(),confirmation},{'Idempotency-Key':crypto.randomUUID()});assert.equal(r.status,400);}
  assert.equal((await f.call('/organizations/3/permanent-delete',{version:999,confirmation:phrase},{'Idempotency-Key':crypto.randomUUID()})).status,412);
  assert.equal((await f.call('/organizations/3/permanent-delete',{version:f.version(),confirmation:phrase},{Origin:'https://evil.invalid','Idempotency-Key':crypto.randomUUID()})).status,403);
  assert.equal((await f.call('/organizations/3/deletion-preview',undefined,{},2)).status,403);
  assert.equal(f.removeCount(),0);
});
test('flag disabled and missing migration fail closed',async t=>{
  const f=fixture(t);f.env.ORGANIZATION_PERMANENT_DELETE_V1='false';assert.equal((await f.call('/organizations/3/deletion-preview')).status,503);
  f.env.ORGANIZATION_PERMANENT_DELETE_V1='true';f.db.exec('DROP TABLE organization_deleted_management_events');assert.equal((await f.call('/organizations/3/deletion-preview')).status,503);assert.equal(f.removeCount(),0);
});
test('paused drain required and active organization blocked',async t=>{
  const f=fixture(t);f.db.exec("UPDATE organizations SET active=1,updated_at=CURRENT_TIMESTAMP WHERE id=3");
  const p=(await f.call('/organizations/3/deletion-preview')).data;assert.ok(p.blockers.some(x=>x.code==='PAUSE_REQUIRED'));assert.ok(p.blockers.some(x=>x.code==='STORAGE_DRAIN_REQUIRED'));
});
test('inactive business data blocks and is never cascaded',async t=>{
  const f=fixture(t);f.db.exec("INSERT INTO projects(id,organization_id,name,slug,active,dropbox_root_path) VALUES(90,3,'Dormant','dormant',0,'/projects/delete-qa/dormant')");
  assert.equal((await f.call('/organizations/3/deletion-preview')).data.eligible,false);assert.equal(f.removeCount(),0);
});
for(const ddl of ["CREATE TABLE unknown_data(id INTEGER PRIMARY KEY,organization_id INTEGER)","CREATE TABLE custom_tenant(id INTEGER PRIMARY KEY,tenant_id INTEGER REFERENCES organizations(id) ON DELETE CASCADE)"])
test('unknown dependency fails closed: '+ddl,async t=>{const f=fixture(t);f.db.exec(ddl);const p=(await f.call('/organizations/3/deletion-preview')).data;assert.ok(p.blockers.some(x=>x.code==='UNGUARDED_DEPENDENCY'));});
test('exclusive canonical path required',async t=>{
  const f=fixture(t);f.db.exec("UPDATE organizations SET dropbox_root_path='/projects' WHERE id=3");assert.equal((await f.call('/organizations/3/deletion-preview')).data.eligible,false);
  f.db.exec("UPDATE organizations SET dropbox_root_path='/projects/delete-qa' WHERE id=3; UPDATE organizations SET dropbox_root_path='/projects/delete-qa/child' WHERE id=2;");assert.equal((await f.call('/organizations/3/deletion-preview')).data.eligible,false);
});
test('claim blocks concurrent updates, new business rows, path overlaps and replay after completion',async t=>{
  const f=fixture(t),d=await f.start();
  assert.throws(()=>f.db.exec('UPDATE organizations SET active=1 WHERE id=3'),/ORGANIZATION_DELETION_LOCKED/);
  assert.throws(()=>f.db.exec("INSERT INTO projects(id,organization_id,name,slug) VALUES(91,3,'Race','race')"),/ORGANIZATION_DELETION_LOCKED/);
  assert.throws(()=>f.db.exec("UPDATE organizations SET dropbox_root_path='/projects/delete-qa/nested' WHERE id=2"),/ORGANIZATION_DELETION_LOCKED/);
  assert.equal((await f.step(d)).state,'completed');
  assert.throws(()=>f.db.exec("INSERT INTO organizations(name,slug,dropbox_root_path) VALUES('Replay','delete-qa','/projects/delete-qa')"),/ORGANIZATION_DELETION_LOCKED/);
});
test('provider failure is retained as pending with sanitized audit and explicit retry; replaced folder cannot be deleted',async t=>{
  const f=fixture(t,{fail:true}),d=await f.start();const first=await f.step(d);assert.equal(first.state,'pending');assert.equal(first.errorCode,'ORGANIZATION_DELETE_PROVIDER_FAILED');assert.ok(f.db.prepare('SELECT 1 FROM organizations WHERE id=3').get());
  f.setFail(false);f.changeFolder();const next=await f.step(d);assert.equal(next.state,'pending');assert.equal(next.errorCode,'ORGANIZATION_DELETE_FOLDER_CHANGED');assert.equal(f.removeCount(),1);
});
test('unindexed files in provider block deletion',async t=>{const f=fixture(t,{entries:[{'.tag':'file',path_lower:'/projects/delete-qa/unknown.txt'}]}),d=await f.start();assert.equal((await f.step(d)).errorCode,'ORGANIZATION_DELETE_STORAGE_NOT_EMPTY');assert.equal(f.removeCount(),0);});
test('lost D1 finalization retries from storage checkpoint without deleting twice',async t=>{
  let once=true;
  const f=fixture(t,{hooks:{beforeBatch:({statements})=>{if(once&&statements.some(s=>s.sql.startsWith('INSERT INTO organization_deleted_management_events'))){once=false;throw new Error('Injected D1 interruption');}}}}),d=await f.start();
  assert.equal((await f.step(d)).state,'storage_deleted');assert.equal(f.removeCount(),1);assert.ok(f.db.prepare('SELECT 1 FROM organizations WHERE id=3').get());
  assert.equal((await f.step(d)).state,'completed');assert.equal(f.removeCount(),1);
});
test('idempotency survives lost start response, conflicting key rejected and other actors cannot read operation',async t=>{
  const f=fixture(t),key=crypto.randomUUID(),version=f.version(),d=await f.start(key);
  const again=await f.call('/organizations/3/permanent-delete',{version,confirmation:phrase},{'Idempotency-Key':key});assert.equal(again.data.deletion.id,d.id);
  assert.equal((await f.call('/deletions/by-key?key='+key)).data.deletion.id,d.id);
  assert.equal((await f.call('/organizations/2/permanent-delete',{version,confirmation:phrase},{'Idempotency-Key':key})).status,409);
  f.db.exec("UPDATE users SET role='super_admin' WHERE id=2");assert.equal((await f.call(`/deletions/${d.id}`,undefined,{},2)).status,404);
});
test('import APIs and pending import steps retired while stored history remains readable',async t=>{
  const f=fixture(t);assert.equal((await f.call('/import/validate',{csv:'anything'})).status,410);
  assert.equal((await f.call('/operations',{kind:'import',items:[]},{'Idempotency-Key':crypto.randomUUID()})).status,410);
  f.db.exec(`INSERT INTO organization_management_operations(id,actor_id,idempotency_key,payload_hash,kind,payload_json) VALUES('historic',1,'historic-import-key','hash','import','[]');`);
  assert.equal((await f.call('/operations/historic')).status,200);assert.equal((await f.call('/operations/historic/step',{})).status,410);assert.equal(f.removeCount(),0);
});
test('legacy DELETE cannot bypass exact confirmation/new lifecycle',async t=>{
  const f=fixture(t);const r=await legacy({env:f.env,params:{id:'3'},request:new Request('https://local.invalid/api/admin/organizations/3?dropbox=true',{method:'DELETE',headers:f.headers()})});assert.equal(r.status,410);assert.ok(f.db.prepare('SELECT 1 FROM organizations WHERE id=3').get());assert.equal(f.removeCount(),0);
});
test('migration and canonical bootstrap match with foreign keys enabled',()=>{
  const source=readFileSync(new URL('../schema.sql',import.meta.url),'utf8'),db=new DatabaseSync(':memory:');
  try{db.exec(source.split('-- Organization permanent deletion (migration 0044)')[0]);db.exec(readFileSync(new URL('../migrations/0044_organization_permanent_deletion.sql',import.meta.url),'utf8'));assert.equal(db.prepare('PRAGMA quick_check').get().quick_check,'ok');assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);}finally{db.close();}
});

test('durable post-claim drain performs no provider calls until deadline',async t=>{
  const f=fixture(t),version=f.version();const started=await f.call('/organizations/3/permanent-delete',{version,confirmation:phrase},{'Idempotency-Key':crypto.randomUUID()});
  assert.equal(started.status,200);const d=started.data.deletion;
  assert.ok(Date.parse(d.notBefore)>Date.now());const result=await f.step(d);
  assert.equal(result.state,'pending');assert.equal(result.errorCode,'ORGANIZATION_DELETE_DRAINING');assert.equal(f.calls.length,0);
});
test('missing original path does not certify deletion of a moved pinned folder',async t=>{
  let moved=false;
  const missing=()=>Response.json({error_summary:'path/not_found/...'}, {status:409});
  const f=fixture(t,{provider:({op,args})=>{
    if(op==='get_metadata')return moved&&args.path==='/projects/delete-qa'?missing():Response.json({'.tag':'folder',id:'id:delete-qa',path_lower:moved?'/outside/moved':'/projects/delete-qa'});
    if(op==='list_folder')return Response.json({entries:[],has_more:false});
    if(op==='delete_v2')return Response.json({error_summary:'permission_denied'},{status:403});
    throw new Error('Unexpected '+op);
  }}),d=await f.start();
  assert.equal((await f.step(d)).state,'pending');moved=true;
  const retry=await f.step(d);assert.equal(retry.state,'pending');assert.equal(retry.errorCode,'ORGANIZATION_DELETE_STORAGE_UNVERIFIED');assert.ok(f.db.prepare('SELECT 1 FROM organizations WHERE id=3').get());
});
test('storage checkpoint retry rechecks replacement root before D1 finalization',async t=>{
  let once=true,exists=true,replaced=false;
  const missing=()=>Response.json({error_summary:'path/not_found/...'}, {status:409});
  const f=fixture(t,{hooks:{beforeBatch:({statements})=>{if(once&&statements.some(s=>s.sql.startsWith('INSERT INTO organization_deleted_management_events'))){once=false;throw new Error('D1 interruption');}}},provider:({op,args})=>{
    if(op==='get_metadata')return (exists||(replaced&&args.path==='/projects/delete-qa'))?Response.json({'.tag':'folder',id:replaced?'id:replacement':'id:delete-qa',path_lower:'/projects/delete-qa'}):missing();
    if(op==='list_folder')return Response.json({entries:[],has_more:false});
    if(op==='delete_v2'){exists=false;return Response.json({metadata:{'.tag':'folder'}});}
    throw new Error('Unexpected '+op);
  }}),d=await f.start();
  assert.equal((await f.step(d)).state,'storage_deleted');replaced=true;
  const retry=await f.step(d);assert.equal(retry.state,'storage_deleted');assert.equal(retry.errorCode,'ORGANIZATION_DELETE_STORAGE_UNVERIFIED');assert.ok(f.db.prepare('SELECT 1 FROM organizations WHERE id=3').get());
});
test('Super Admin revocation after inventory is rechecked before provider removal',async t=>{
  let f,removes=0;
  f=fixture(t,{provider:({op,db})=>{
    if(op==='get_metadata')return Response.json({'.tag':'folder',id:'id:delete-qa',path_lower:'/projects/delete-qa'});
    if(op==='list_folder'){db.exec("UPDATE users SET role='client' WHERE id=1");return Response.json({entries:[],has_more:false});}
    if(op==='delete_v2'){removes++;throw new Error('Must not delete');}
  }});
  const d=await f.start();await f.call(`/deletions/${d.id}/step`,{});assert.equal(removes,0);assert.ok(f.db.prepare('SELECT 1 FROM organizations WHERE id=3').get());
});

test('unindexed legacy organization storage blocks instead of deleting an unapproved second root',async t=>{
  const f=fixture(t,{legacy:true}),d=await f.start();const r=await f.step(d);
  assert.equal(r.state,'pending');assert.equal(r.errorCode,'ORGANIZATION_DELETE_LEGACY_STORAGE');assert.equal(f.removeCount(),0);assert.ok(f.db.prepare('SELECT 1 FROM organizations WHERE id=3').get());
});

test('real routes stay below Free D1 invocation budget with bounded read batches and unchanged safeguards',async t=>{
  const f=fixture(t),original=f.env.DB;let calls=0,batchSizes=[];
  f.env.DB={...original,prepare(sql){const result=original.prepare(sql);for(const method of ['first','all','run']){const execute=result[method];result[method]=function(...args){calls++;return execute.apply(this,args);};}return result;},batch(statements){calls++;batchSizes.push(statements.length);return original.batch(statements);}};
  async function measured(label,run){calls=0;batchSizes=[];const value=await run();assert.ok(calls<50,`${label}: ${calls} D1 calls exceed Free invocation budget`);assert.ok(batchSizes.every(size=>size<=64),`${label}: oversized batch`);t.diagnostic(`${label}: ${calls} D1 calls; batches ${batchSizes.join(',')}`);return value;}
  const tables=f.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row=>row.name);
  assert.equal(tables.filter(name=>name!=='project_trash_events').length,111);
  assert.equal(tables.filter(name=>name==='project_trash_events').length,1);
  const p=await measured('preview',()=>f.call('/organizations/3/deletion-preview'));assert.equal(p.data.eligible,true);
  const d=await measured('start',()=>f.start());
  assert.equal((await measured('step with real Dropbox adapter',()=>f.step(d))).state,'completed');
  assert.equal((await measured('status',()=>f.call(`/deletions/${d.id}`))).status,200);
});
test('failed or incomplete batched introspection stops before claiming or provider access',async t=>{
  for(const mode of ['throw','missing-result','empty-columns']){
    const f=fixture(t),original=f.env.DB.batch.bind(f.env.DB);
    f.env.DB.batch=async statements=>{
      if(statements[0]?.sql.startsWith('PRAGMA table_info')){
        if(mode==='throw')throw new Error('Synthetic read failure');
        const results=await original(statements);if(mode==='missing-result')return results.slice(1);results[0]={results:[]};return results;
      }
      return original(statements);
    };
    const p=await f.call('/organizations/3/deletion-preview');assert.ok(p.status>=500,mode);assert.equal(f.removeCount(),0);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM organization_deletions').get().n,0);
  }
});
for(const name of ['d1_business','_cf_business','acfXbusiness','d1Xbusiness','sqliteXbusiness'])
test('prefixed business dependency cannot bypass deletion: '+name,async t=>{
 const f=fixture(t);f.db.exec(`CREATE TABLE ${name}(id INTEGER PRIMARY KEY,organization_id INTEGER REFERENCES organizations(id) ON DELETE CASCADE); INSERT INTO ${name}(id,organization_id) VALUES(1,3);`);
 const response=await f.call('/organizations/3/deletion-preview'),p=response.data;
 if(name.startsWith('_cf_'))assert.equal(response.status,503);else {assert.equal(p.eligible,false);assert.ok(p.blockers.some(x=>x.code==='UNGUARDED_DEPENDENCY'));}assert.equal(f.removeCount(),0);
});

for(const name of ['_cf_METADATA','_cf_KV'])test('runtime recognizes exact protected internal without accessing its PRAGMAs: '+name,async t=>{
 const f=fixture(t,{hooks:{beforeSql({sql}){if(/^PRAGMA/i.test(sql)&&sql.includes(name))throw new Error('Protected internal PRAGMA attempted');}}});
 f.db.exec(name==='_cf_METADATA'?'CREATE TABLE _cf_METADATA(key INTEGER PRIMARY KEY,value BLOB)':'CREATE TABLE _cf_KV(key TEXT PRIMARY KEY,value BLOB) WITHOUT ROWID');
 const p=await f.call('/organizations/3/deletion-preview');assert.equal(p.status,200);assert.equal(p.data.eligible,true);
});
for(const ddl of [
 'CREATE TABLE _cf_METADATA(key INTEGER PRIMARY KEY,value BLOB,organization_id INTEGER)',
 'CREATE TABLE _CF_METADATA(key INTEGER PRIMARY KEY,value BLOB)',
 'CREATE TABLE _cf_METADATA(key INTEGER PRIMARY KEY,value BLOB); CREATE TRIGGER attached AFTER INSERT ON _cf_METADATA BEGIN SELECT 1; END',
 'CREATE TABLE _cf_METADATA(key INTEGER PRIMARY KEY,value BLOB); CREATE INDEX attached ON _cf_METADATA(value)',
 'CREATE TABLE _cf_METADATA(key INTEGER PRIMARY KEY,value BLOB); CREATE TABLE attached_child(id INTEGER,internal_key INTEGER REFERENCES _cf_METADATA(key))',
])test('runtime blocks unsafe protected metadata shapes or references: '+ddl,async t=>{
 const f=fixture(t);f.db.exec(ddl);const p=await f.call('/organizations/3/deletion-preview');assert.equal(p.status,503);assert.equal(f.removeCount(),0);
});

const deletionMigrationSource=readFileSync(new URL('../migrations/0044_organization_permanent_deletion.sql',import.meta.url),'utf8').replace(/\r\n/g,'\n');
const deletionUpdateGuards=[...deletionMigrationSource.matchAll(/CREATE TRIGGER (org_delete_guard_(\w+)_update) BEFORE UPDATE ON "\2"\nWHEN EXISTS\(SELECT 1 FROM organization_deletions WHERE ([^\n]+)\)\nBEGIN SELECT RAISE\(ABORT,'ORGANIZATION_DELETION_LOCKED'\); END;/g)];
test('all 62 UPDATE guards and bootstrap copies have exact OLD/NEW scope; INSERT and special guard set retained',()=>{
  assert.equal(deletionUpdateGuards.length,62);
  const bootstrap=readFileSync(new URL('../schema.sql',import.meta.url),'utf8').replace(/\r\n/g,'\n');
  for(const [sql,name,,condition] of deletionUpdateGuards){
    assert.equal(condition,'organization_id=OLD.organization_id OR organization_id=NEW.organization_id',name);
    assert.equal(bootstrap.split(sql).length-1,1,name);
  }
  assert.equal([...deletionMigrationSource.matchAll(/CREATE TRIGGER org_delete_guard_\w+_insert BEFORE INSERT ON "\w+"\nWHEN EXISTS\(SELECT 1 FROM organization_deletions WHERE organization_id=NEW.organization_id\)/g)].length,62);
  // Fixed base-97236515 definitions: OLD/NEW correction must not alter special semantics.
  const specialDefinitions={"org_delete_no_recreate":"c3c761b4b7d7552c41b6b5a9c2528189a6c34d388ab66e0725f37bf2e4decb0c","org_delete_no_update":"bda174b762ffba79c229a5f853130498bb5b39644e9fa0e5270c7628ca208230","org_delete_finalize_only":"2bb1ce013bee9e41dd458a1e8e6df04d77c365bc3ea1e06932252239b8bf9db1"};
  for(const [name,hash] of Object.entries(specialDefinitions)){
    const definitions=[...deletionMigrationSource.matchAll(new RegExp('CREATE TRIGGER '+name+'\\b[\\s\\S]*?END;','g'))];
    assert.equal(definitions.length,1,name);assert.equal(createHash('sha256').update(definitions[0][0]).digest('hex'),hash,name);
  }
  const migrationDb=new DatabaseSync(':memory:'),bootstrapDb=new DatabaseSync(':memory:');
  try{
    migrationDb.exec(bootstrap.split('-- Organization permanent deletion (migration 0044)')[0]);migrationDb.exec(deletionMigrationSource);bootstrapDb.exec(bootstrap);
    const query="SELECT name,sql FROM sqlite_schema WHERE type='trigger' AND name GLOB 'org_delete_*' ORDER BY name";
    const actual=migrationDb.prepare(query).all();assert.equal(actual.length,127);
    const bootstrapGuards=bootstrapDb.prepare(query).all();
    const originalNames=new Set(actual.map(row=>row.name));
    assert.deepEqual(actual,bootstrapGuards.filter(row=>originalNames.has(row.name)));
    assert.deepEqual(bootstrapGuards.filter(row=>!originalNames.has(row.name)).map(row=>row.name),[
      'org_delete_guard_project_trash_events_insert','org_delete_guard_project_trash_events_update',
      'org_delete_guard_roadmap_governance_insert','org_delete_guard_roadmap_governance_update',
    ]);
    assert.deepEqual(actual.filter(x=>!x.name.startsWith('org_delete_guard_')).map(x=>x.name),['org_delete_finalize_only','org_delete_no_recreate','org_delete_no_update']);
  }finally{migrationDb.close();bootstrapDb.close();}
});
for(const [sql,name,table] of deletionUpdateGuards)test('OLD/NEW movement matrix: '+table,()=>{
  // Exercise the exact production trigger independently of unrelated table constraints.
  const db=new DatabaseSync(':memory:');
  try{
    db.exec(`CREATE TABLE organization_deletions(organization_id INTEGER); CREATE TABLE "${table}"(id INTEGER PRIMARY KEY,organization_id INTEGER,payload TEXT); INSERT INTO organization_deletions VALUES(3); ${sql}`);
    for(const [oldOrg,newOrg,blocked] of [[3,4,true],[4,3,true],[3,3,true],[3,null,true],[null,3,true],[4,5,false],[4,4,false],[null,4,false],[4,null,false],[null,null,false]]){
      db.exec(`DELETE FROM "${table}"`);db.prepare(`INSERT INTO "${table}" VALUES(1,?,'before')`).run(oldOrg);
      const update=()=>db.prepare(`UPDATE "${table}" SET organization_id=?,payload='after' WHERE id=1`).run(newOrg);
      if(blocked){assert.throws(update,/ORGANIZATION_DELETION_LOCKED/,`${name}: ${oldOrg} -> ${newOrg}`);assert.deepEqual({...db.prepare(`SELECT organization_id,payload FROM "${table}"`).get()},{organization_id:oldOrg,payload:'before'});}
      else {update();assert.equal(db.prepare(`SELECT organization_id FROM "${table}"`).get().organization_id,newOrg);}
    }
  }finally{db.close();}
});
test('frozen deletion claim blocks membership and nullable permission escape; cleanup, archive and session detach still complete',async t=>{
  const f=fixture(t);
  f.db.exec("INSERT INTO user_permissions(user_id,permission,organization_id) VALUES(1,'projects.view',3),(1,'projects.edit',NULL); UPDATE sessions SET active_organization_id=3 WHERE user_id=2;");
  const d=await f.start();
  for(const sql of [
    'UPDATE organization_users SET organization_id=2 WHERE organization_id=3 AND user_id=1',
    "UPDATE organization_users SET access_level='member' WHERE organization_id=3 AND user_id=1",
    "UPDATE user_permissions SET organization_id=NULL WHERE permission='projects.view' AND organization_id=3",
    "UPDATE user_permissions SET organization_id=2 WHERE permission='projects.view' AND organization_id=3",
    "UPDATE user_permissions SET organization_id=3 WHERE permission='projects.edit' AND organization_id IS NULL",
  ])assert.throws(()=>f.db.exec(sql),/ORGANIZATION_DELETION_LOCKED/);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM organization_users WHERE organization_id=3').get().n,1);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM user_permissions WHERE organization_id=3").get().n,1);
  assert.equal(f.removeCount(),0);assert.equal((await f.step(d)).state,'completed');
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM organization_users WHERE organization_id=3').get().n,0);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM user_permissions WHERE organization_id=3').get().n,0);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM user_permissions WHERE permission='projects.edit' AND organization_id IS NULL").get().n,1);
  assert.equal(f.db.prepare('SELECT active_organization_id FROM sessions WHERE user_id=2').get().active_organization_id,null);
  assert.ok(f.db.prepare('SELECT COUNT(*) n FROM organization_deleted_management_events WHERE organization_id=3').get().n>0);
  assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
  assert.equal((await f.step(d)).state,'completed');assert.equal(f.removeCount(),1);
});

// Durable continuation uses the same real D1/Dropbox path as manual recovery.
const {runScheduledOrganizationDeletion}=await import('../workers/organization-deletion.js');
test('automatic enrollment is atomic, old requests are never adopted, flags stop worker',async t=>{
  const f=fixture(t),d=await f.start();
  f.env.ORGANIZATION_DELETE_AUTOMATIC_ENABLED='true';
  assert.equal((await runScheduledOrganizationDeletion(f.env)).checked,0);
  assert.equal(f.removeCount(),0);
  assert.equal((await f.call(`/deletions/${d.id}`)).data.deletion.automatic,false);
  f.env.ORGANIZATION_DELETE_AUTOMATIC_ENABLED='false';
  assert.equal((await runScheduledOrganizationDeletion(f.env)).executed,false);
});
test('confirmed request completes in scheduled worker without any browser step',async t=>{
  const f=fixture(t);f.env.ORGANIZATION_DELETE_AUTOMATIC_ENABLED='true';
  const d=await f.start();assert.equal(d.automatic,true);
  const result=await runScheduledOrganizationDeletion(f.env);
  assert.equal(result.results[0].state,'completed');assert.equal(f.removeCount(),1);
  assert.equal((await runScheduledOrganizationDeletion(f.env)).checked,0);
});
test('scheduled worker respects drain and active lease',async t=>{
  const f=fixture(t);f.env.ORGANIZATION_DELETE_AUTOMATIC_ENABLED='true';const d=await f.start();
  f.db.prepare("UPDATE organization_deletions SET not_before='2999-01-01T00:00:00Z' WHERE id=?").run(d.id);
  assert.equal((await runScheduledOrganizationDeletion(f.env)).checked,0);
  f.db.prepare("UPDATE organization_deletions SET not_before='2020-01-01T00:00:00Z',lease_token='other',lease_until='2999-01-01T00:00:00Z' WHERE id=?").run(d.id);
  assert.equal((await runScheduledOrganizationDeletion(f.env)).checked,0);assert.equal(f.removeCount(),0);
});
test('revoked author blocks automatic execution without provider delete',async t=>{
  const f=fixture(t);f.env.ORGANIZATION_DELETE_AUTOMATIC_ENABLED='true';const d=await f.start();
  f.db.exec("UPDATE users SET active=0 WHERE id=1");
  const result=await runScheduledOrganizationDeletion(f.env);
  assert.equal(result.results[0].errorCode,'ORGANIZATION_DELETE_ACTOR_REVOKED');
  assert.equal((await runScheduledOrganizationDeletion(f.env)).checked,0);assert.equal(f.removeCount(),0);
  assert.equal(f.db.prepare('SELECT state FROM organization_deletions WHERE id=?').get(d.id).state,'pending');
});
test('provider retry is delayed, bounded, and reported as blocked at budget exhaustion',async t=>{
  const f=fixture(t,{fail:true});f.env.ORGANIZATION_DELETE_AUTOMATIC_ENABLED='true';const d=await f.start();
  await runScheduledOrganizationDeletion(f.env);
  assert.equal((await runScheduledOrganizationDeletion(f.env)).checked,0);
  for(let i=0;i<2;i++){
    f.db.exec("UPDATE organization_deletions SET updated_at='2020-01-01 00:00:00'");
    assert.equal((await runScheduledOrganizationDeletion(f.env)).checked,1);
  }
  assert.equal((await runScheduledOrganizationDeletion(f.env)).checked,0);
  assert.equal((await f.call(`/deletions/${d.id}`)).data.deletion.automaticBlocked,true);
  assert.equal(f.removeCount(),3);
});
test('nonempty or replaced Dropbox folder halts automatic continuation',async t=>{
  const f=fixture(t,{entries:[{'.tag':'file',name:'real.txt'}]});f.env.ORGANIZATION_DELETE_AUTOMATIC_ENABLED='true';const d=await f.start();
  await runScheduledOrganizationDeletion(f.env);
  assert.equal(f.removeCount(),0);assert.equal((await runScheduledOrganizationDeletion(f.env)).checked,0);
  assert.equal((await f.call(`/deletions/${d.id}`)).data.deletion.automaticBlocked,true);
});
test('overlapping scheduled ticks share core lease and delete Dropbox once',async t=>{
  const f=fixture(t);f.env.ORGANIZATION_DELETE_AUTOMATIC_ENABLED='true';await f.start();
  await Promise.all([runScheduledOrganizationDeletion(f.env),runScheduledOrganizationDeletion(f.env)]);
  assert.equal(f.removeCount(),1);assert.equal((await runScheduledOrganizationDeletion(f.env)).checked,0);
});
test('role revocation during worker step is rechecked before storage removal',async t=>{
  const f=fixture(t);f.env.ORGANIZATION_DELETE_AUTOMATIC_ENABLED='true';await f.start();
  const {authorizeDeletionActor}=await import('../workers/organization-deletion.js');let calls=0;
  await runScheduledOrganizationDeletion(f.env,{authorize:async(env,id,org)=>{
    calls++;if(calls===3)f.db.exec("UPDATE users SET role='user' WHERE id=1");
    return authorizeDeletionActor(env,id,org);
  }});
  assert.equal(f.removeCount(),0);assert.equal((await runScheduledOrganizationDeletion(f.env)).checked,0);
});
test('automatic enrollment marker survives idempotent confirmation and reports pause honestly',async t=>{
  const f=fixture(t);f.env.ORGANIZATION_DELETE_AUTOMATIC_ENABLED='true';const key=crypto.randomUUID(),version=f.version();const d=await f.start(key);
  f.env.ORGANIZATION_DELETE_AUTOMATIC_ENABLED='false';
  const again=await f.call('/organizations/3/permanent-delete',{version,confirmation:phrase},{'Idempotency-Key':key});
  assert.equal(again.data.deletion.id,d.id);assert.equal(again.data.deletion.automatic,true);assert.equal(again.data.deletion.automaticPaused,true);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM organization_deletion_audit WHERE event_type='automatic_requested'").get().n,1);
});
test('concurrent automatic attempts cannot bypass backoff after provider failure',async t=>{
  const f=fixture(t,{fail:true});f.env.ORGANIZATION_DELETE_AUTOMATIC_ENABLED='true';await f.start();
  await Promise.all([runScheduledOrganizationDeletion(f.env),runScheduledOrganizationDeletion(f.env)]);
  assert.equal(f.removeCount(),1);
  assert.equal(f.db.prepare('SELECT attempts FROM organization_deletions').get().attempts,1);
});
test('expired lease after inventory/authorization cannot remove Dropbox folder',async t=>{
  const f=fixture(t);f.env.ORGANIZATION_DELETE_AUTOMATIC_ENABLED='true';await f.start();
  const {authorizeDeletionActor}=await import('../workers/organization-deletion.js');let calls=0;
  await runScheduledOrganizationDeletion(f.env,{authorize:async(env,id,org)=>{
    calls++;if(calls===3)f.db.exec("UPDATE organization_deletions SET lease_until='2020-01-01T00:00:00Z'");
    return authorizeDeletionActor(env,id,org);
  }});
  assert.equal(f.removeCount(),0);
  assert.equal(f.db.prepare('SELECT error_code FROM organization_deletions').get().error_code,'ORGANIZATION_DELETE_LEASE_LOST');
});
test('replacement lease after pin fences old worker before external removal',async t=>{
  const f=fixture(t);f.env.ORGANIZATION_DELETE_AUTOMATIC_ENABLED='true';await f.start();
  const {authorizeDeletionActor}=await import('../workers/organization-deletion.js');let calls=0;
  await runScheduledOrganizationDeletion(f.env,{authorize:async(env,id,org)=>{
    calls++;if(calls===3)f.db.exec("UPDATE organization_deletions SET lease_token='new-worker',lease_until='2999-01-01T00:00:00Z'");
    return authorizeDeletionActor(env,id,org);
  }});
  assert.equal(f.removeCount(),0);assert.equal(f.db.prepare('SELECT lease_token FROM organization_deletions').get().lease_token,'new-worker');
});
test('revoked author with expired crashed lease is blocked rather than polled forever',async t=>{
  const f=fixture(t);f.env.ORGANIZATION_DELETE_AUTOMATIC_ENABLED='true';await f.start();
  f.db.exec("UPDATE organization_deletions SET lease_token='crashed',lease_until='2020-01-01T00:00:00Z'; UPDATE users SET active=0 WHERE id=1");
  await runScheduledOrganizationDeletion(f.env);
  assert.equal((await runScheduledOrganizationDeletion(f.env)).checked,0);
  assert.equal(f.db.prepare('SELECT error_code FROM organization_deletions').get().error_code,'ORGANIZATION_DELETE_ACTOR_REVOKED');
  assert.equal(f.removeCount(),0);
});
test('last automatic attempt remains observable while its lease is active',async t=>{
  const f=fixture(t);f.env.ORGANIZATION_DELETE_AUTOMATIC_ENABLED='true';const d=await f.start();
  f.db.exec("UPDATE organization_deletions SET attempts=3,lease_token='last-attempt',lease_until='2999-01-01T00:00:00Z'");
  assert.equal((await f.call(`/deletions/${d.id}`)).data.deletion.automaticBlocked,false);
  f.db.exec("UPDATE organization_deletions SET lease_until='2020-01-01T00:00:00Z'");
  assert.equal((await f.call(`/deletions/${d.id}`)).data.deletion.automaticBlocked,true);
  f.db.exec("UPDATE organization_deletions SET state='completed'");
  assert.equal((await f.call(`/deletions/${d.id}`)).data.deletion.automaticBlocked,false);
});

test('RF-02 LT-12 • real worker preserves detached synthetic receipts when removing an empty tenant',async t=>{
  // Simulate a future, already-purged project. Load a historical row in a
  // disposable fixture before the immutable guards are installed. Never drop a guard.
  const schema=readFileSync(new URL('../schema.sql',import.meta.url),'utf8');
  const marker='CREATE TRIGGER org_delete_guard_project_trash_events_insert';
  assert.equal(schema.split(marker).length,2);
  const schemaSql=schema.replace(marker,`INSERT INTO project_trash_events
    (project_id,organization_id_snapshot,version,event_type,actor_id,reason_code,command_key,payload_hash)
    VALUES(999,3,1,'TRASHED',987,'USER_REQUEST','synthetic-historical-01','${'a'.repeat(64)}');
    ${marker}`);
  const f=fixture(t,{hooks:{schemaSql}});
  const history=()=>f.db.prepare('SELECT * FROM project_trash_events').all();
  const before=history();
  assert.equal(before.length,1);
  assert.deepEqual(f.db.prepare('SELECT * FROM project_trash').all(),[]);
  assert.equal((await f.call('/organizations/3/deletion-preview')).data.eligible,true);
  f.env.ORGANIZATION_DELETE_AUTOMATIC_ENABLED='true';
  const d=await f.start();
  assert.equal(d.automatic,true);
  const result=await runScheduledOrganizationDeletion(f.env);
  assert.equal(result.results[0].state,'completed');
  assert.equal(f.removeCount(),1);
  assert.equal(f.db.prepare('SELECT id FROM organizations WHERE id=3').get(),undefined);
  assert.deepEqual(history(),before);
  assert.throws(()=>f.db.exec("INSERT INTO projects(id,name,slug,dropbox_root_path) VALUES(999,'Other','other','/other')"),/IDENTITY_LOCKED/);
  assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('RF-02 LT-12 • one live archived project alone prevents a claim and provider deletion',async t=>{
  const f=fixture(t);
  f.db.exec(`UPDATE organizations SET active=1 WHERE id=3;
    INSERT INTO projects(id,organization_id,name,slug,dropbox_root_path) VALUES(991,3,'Atlas','archived-991','/projects/delete-qa/991');
    INSERT INTO project_trash_events(project_id,organization_id_snapshot,version,event_type,actor_id,reason_code,command_key,payload_hash)
    VALUES(991,3,1,'TRASHED',1,'USER_REQUEST','synthetic-archive-01','${'b'.repeat(64)}');
    UPDATE organizations SET active=0,updated_at='2020-01-01 00:00:00' WHERE id=3;
    UPDATE organizations SET updated_at='2020-01-01 00:00:00' WHERE id=3;`);
  const p=await f.call('/organizations/3/deletion-preview');
  assert.equal(p.data.eligible,false);
  assert.deepEqual(p.data.blockers,[{code:'LINKED_DATA',count:1}]);
  f.env.ORGANIZATION_DELETE_AUTOMATIC_ENABLED='true';
  const r=await f.call('/organizations/3/permanent-delete',{version:f.version(),confirmation:phrase},{'Idempotency-Key':crypto.randomUUID()});
  assert.equal(r.status,409);
  assert.equal((await runScheduledOrganizationDeletion(f.env)).checked,0);
  assert.equal(f.removeCount(),0);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM project_trash').get().n,1);
});

test('Roadmap 0047/0048 with project trash: deletion invalidates the grant and retains the journal', async t => {
  const f = fixture(t, { hooks: { schemaSql: historicalExecutionSchema() } });
  const { db } = f;
  for (const name of ['0049_project_trash', '0046_roadmap_governance', '0047_roadmap_strategy', '0048_roadmap_panel']) {
    db.exec(readFileSync(new URL('../migrations/' + name + '.sql', import.meta.url), 'utf8'));
  }
  db.exec(`UPDATE users SET role='admin' WHERE id=2;
    INSERT INTO organization_users(organization_id,user_id,access_level) VALUES(3,2,'viewer');
    INSERT INTO roadmap_panel_events(organization_id,user_id,membership_id,action,actor_id)
      SELECT 3,2,id,'grant',1 FROM organization_users WHERE organization_id=3 AND user_id=2;`);
  assert.equal(db.prepare('SELECT granted FROM roadmap_panel_members WHERE organization_id=3 AND user_id=2').get().granted, 1);
  const preview = await f.call("/organizations/3/deletion-preview");
  assert.equal(preview.data.eligible, true, JSON.stringify(preview.data.blockers));
  const deletion = await f.start();
  assert.equal((await f.step(deletion)).state, 'completed');
  assert.deepEqual(db.prepare('SELECT action FROM roadmap_panel_events WHERE organization_id=3 ORDER BY id').all().map(row => row.action),
    ['grant', 'invalidate']);
  assert.equal(db.prepare('SELECT * FROM roadmap_panel_members WHERE organization_id=3').get(), undefined);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
});
