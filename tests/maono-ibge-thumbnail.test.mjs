import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {persistenceFixture} from './helpers/project-persistence-fixture.mjs';
import {seedLegacy,request,parse,update,assertReopened,config} from './helpers/durable-project-http.mjs';
import {png} from './helpers/project-preview-fixture.mjs';
import {reconcilePreviewOperations} from '../functions/_lib/project-preview-operations.js';
import {previewSha256} from '../functions/_lib/project-preview-png.js';
import {onRequest as thumbnail} from '../functions/api/projects/[slug]/thumbnail/index.js';
import {onRequest as status} from '../functions/api/projects/[slug]/thumbnail/status.js';

const read=path=>readFileSync(new URL(path,import.meta.url),'utf8');
const example=JSON.parse(read('./fixtures/maps/maono-ibge-52.json'));
const grant={organizationId:1,projectId:1,dataset:"setores",revision:"ibge2022-59b893faf81e3951"};
const revoke="UPDATE user_permissions SET active=0 WHERE user_id=1 AND permission='organization.projects.geojson.view'";

async function setup(t,hooks={}){
  const f=persistenceFixture(t,hooks);
  if (!f.db.prepare("SELECT name FROM sqlite_master WHERE name='project_preview_operations'").get())
    f.db.exec(read('../migrations/0040_project_preview_operations.sql'));
  await seedLegacy(f);
  f.db.exec("UPDATE users SET role='editor' WHERE id=1; UPDATE user_projects SET access_level='editor' WHERE user_id=1; UPDATE organization_users SET access_level='editor' WHERE user_id=1; INSERT INTO user_permissions(user_id,permission,organization_id) VALUES (1,'organization.projects.geojson.view',1)");
  Object.assign(f.env,{LAB_TILES_ENABLED:'true',LAB_TILES_SAVE_ENABLED:'true',MAONO_RUNTIME_ENV:'local',LAB_TILES_DATASETS_JSON:JSON.stringify([grant]),
    PROJECT_PREVIEW_OPERATIONS_V1:'true',PROJECT_PREVIEW_PROCESSOR_ENABLED:'true'});
  const saved=await update(f,example,{input:{labTilesVersion:1},operationId:'maono-save-thumb-0001'});
  assert.equal(saved.data.operation.state,'PUBLISHED');
  f.bytes=png();
  f.manifest={operationId:'preview-operation-0001',saveOperationId:saved.data.operation.receipt.operationId,
    organizationId:'1',projectId:'1',revision:1,configChecksum:saved.data.operation.receipt.checksum,
    editorSessionId:'editor-session-0001',editGeneration:1,rendererVersion:'maono-ibge-v1',
    imageChecksum:await previewSha256(f.bytes),sizeBytes:f.bytes.length,captureMethod:'maono-ibge+tiles-v1'};
  return f;
}
function call(f,method='GET',q='',body,headers={}) {
  const route=q.startsWith('/status')?status:thumbnail;
  return route({env:f.env,params:{slug:'map'},request:request(f,'/api/projects/map/thumbnail'+q,{method,
    body:body instanceof Uint8Array?body:JSON.stringify(body),
    headers:{...(body?{'Content-Type':body instanceof Uint8Array?'image/png':'application/json'}:{}),...headers}})});
}
const probe=f=>'/status?ibge=1&v=1&organizationId=1&projectId=1&checksum='+f.manifest.configChecksum;
const uploadQuery=f=>'?operationId='+f.manifest.operationId;
const imageQuery=id=>'?v=1&artifactId='+id;
async function register(f,overrides={}) {
  return parse(await call(f,'POST','',{...f.manifest,...overrides}));
}
async function put(f,bytes=f.bytes) {
  return parse(await call(f,'PUT',uploadQuery(f),bytes));
}

test('IBGE: preflight, envio, recibo e leitura privada da imagem nativa',async t=>{
  const f=await setup(t);
  const ready=await parse(await call(f,'GET',probe(f)));
  assert.equal(ready.status,200,JSON.stringify(ready.data));
  assert.equal(ready.data.ibge,true);
  assert.equal(ready.data.saveOperationId,f.manifest.saveOperationId);
  const registered=await register(f);
  assert.equal(registered.status,201,JSON.stringify(registered.data));
  const published=await put(f);
  assert.equal(published.data.operation?.state,'READY',JSON.stringify(published.data));
  const checked=await parse(await call(f,'GET','/status'+uploadQuery(f)));
  const receipt=checked.data.operation.receipt;
  assert.deepEqual(receipt,published.data.operation.receipt);
  const image=await call(f,'GET',imageQuery(receipt.artifactId));
  assert.equal(image.status,200);
  assert.equal(image.headers.get('Cache-Control'),'private, no-store');
  assert.equal(image.headers.get('Content-Type'),'image/png');
  assert.deepEqual(new Uint8Array(await image.arrayBuffer()),f.bytes);
});

test('IBGE: escopo, revisão, checksum, vínculo de salvamento e renderizador são obrigatórios',async t=>{
  const f=await setup(t);
  assert.equal((await call(f,'GET',probe(f)+'&saveOperationId='+f.manifest.saveOperationId)).status,200);
  for(const q of [probe(f)+'&saveOperationId=preview-operation-0001',probe(f)+'&v=1',probe(f).replace('projectId=1','projectId=2'),
      probe(f).replace('organizationId=1','organizationId=2'),probe(f).replace('v=1','v=2'),probe(f).replace('checksum=','checksum=0')])
    assert.equal((await call(f,'GET',q)).status,409,q);
  for(const input of [{organizationId:'2'},{projectId:'2'},{revision:2},{configChecksum:'f'.repeat(64)},
      {saveOperationId:'maono-save-thumb-0002'},{rendererVersion:'maono-png-v2',captureMethod:'canvas'}])
    assert.equal((await register(f,input)).status,409,JSON.stringify(input));
  assert.equal((await register(f,{captureMethod:'canvas'})).status,403);
  assert.equal(f.project().preview_operation_id,null);
  for(const changes of [{LAB_TILES_SAVE_ENABLED:'false'},{LAB_TILES_ENABLED:'false'},
      {LAB_TILES_DATASETS_JSON:'[]'},{MAONO_RUNTIME_ENV:'production'}]) {
    const backup=f.env;
    f.env={...backup,...changes};
    assert.ok([403,409].includes((await call(f,'GET',probe(f))).status));
    assert.equal((await register(f)).status,403);
    f.env=backup;
  }
});

test('IBGE: falha de PNG e nova tentativa independente preservam mapa, recibo e revisão',async t=>{
  const f=await setup(t);
  const previous=f.ledger();
  const save=()=>f.db.prepare('SELECT * FROM project_save_operations').all();
  const before=save();
  assert.equal((await register(f)).status,201);
  const bad=f.bytes.slice();bad[0]=0;
  const failed=await put(f,bad);
  assert.equal(failed.status,422,JSON.stringify(failed.data));
  assert.equal(f.project().preview_status,'FAILED');
  assert.equal(f.project().preview_artifact_id,null);
  assert.equal((await call(f)).status,404);
  f.manifest.operationId='preview-operation-0002';
  const retry=await register(f);
  assert.equal(retry.status,201);
  const complete=await put(f);
  assert.equal(complete.data.operation.state,'READY');
  const repeated=await put(f);
  assert.deepEqual(repeated.data.operation.receipt,complete.data.operation.receipt);
  assert.deepEqual(save(),before);
  assert.deepEqual(f.ledger(),previous);
  await assertReopened(f,example,1);
});

test('IBGE: revogação durante a verificação do provedor impede a publicação',async t=>{
  let armed=false;
  const f=await setup(t,{afterProvider({op,db}) {
    if(armed&&op==='download'){armed=false;db.exec(revoke);}
  }});
  assert.equal((await register(f)).status,201);
  armed=true;
  const failed=await put(f);
  assert.equal(armed,false);
  assert.equal(failed.status,409,JSON.stringify(failed.data));
  assert.equal(failed.data.operation?.state,'FAILED_FINAL');
  assert.equal(f.project().preview_artifact_id,null);
  assert.equal(f.project().config_revision,1);
  assert.equal((await register(f)).status,403);
  assert.equal((await put(f)).status,403);
});

test('IBGE: sessão e acesso à base continuam obrigatórios durante a leitura e com ETag',async t=>{
  let armed=false;
  const f=await setup(t,{afterProvider({op,db}){
    if(armed&&op==='download'){armed=false;db.exec(revoke);}
  }});
  await register(f);
  const ready=(await put(f)).data.operation;
  const q=imageQuery(ready.artifactId);
  const image=await call(f,'GET',q);
  const match={'If-None-Match':image.headers.get('ETag')};
  assert.equal((await call(f,'GET',q,undefined,match)).status,304);
  assert.equal((await call(f,'GET',q,undefined,{Cookie:null})).status,401);
  armed=true;
  const denied=await call(f,'GET',q,undefined,match);
  assert.equal(denied.status,403);
  assert.equal(armed,false);
  const before=f.calls.length;
  for(const path of [q,'','/status',probe(f),'/status'+uploadQuery(f)])
    assert.equal((await call(f,'GET',path)).status,403,path);
  assert.equal(f.calls.length,before);
  assert.equal((await put(f)).status,403);
});

test('IBGE: uma revisão nova invalida a imagem anterior e o envio atrasado mesmo com checksum idêntico',async t=>{
  const f=await setup(t);
  await register(f);
  const first=(await put(f)).data.operation;
  f.manifest.operationId='preview-operation-0002';
  assert.equal((await register(f)).status,201);
  const newer=await update(f,example,{input:{labTilesVersion:1},operationId:'maono-save-thumb-0002'});
  const receipt=newer.data.operation.receipt;
  assert.equal(receipt.publishedRevision,2);
  assert.equal(receipt.checksum,f.manifest.configChecksum);
  assert.equal((await call(f,'GET',probe(f))).status,409);
  assert.equal((await call(f,'GET','/status'+uploadQuery(f))).status,409);
  assert.equal((await put(f)).status,409);
  assert.equal((await call(f,'GET',imageQuery(first.artifactId))).status,409);
  const latest=await parse(await call(f,'GET',probe(f).replace('v=1','v=2')));
  assert.equal(latest.data.saveOperationId,receipt.operationId);
  assert.equal(latest.data.artifactId,null);
  assert.equal(latest.data.thumbnailRevision,null);
  Object.assign(f.manifest,{operationId:'preview-operation-0003',revision:2,saveOperationId:receipt.operationId});
  assert.equal((await register(f)).status,201);
  assert.equal((await put(f)).data.operation.state,'READY');
  assert.equal((await call(f,'GET',imageQuery(first.artifactId))).status,409);
  assert.equal((await call(f,'GET','?v=2')).status,200);
  assert.equal(f.project().preview_revision,2);
});

test('IBGE: processamento assíncrono revalida a revisão e o acesso antes de publicar',async t=>{
  for(const cause of ['revision','permission']) await t.test(cause,async t=>{
    const f=await setup(t);
    f.env.PROJECT_PREVIEW_PROCESSOR_ENABLED='false';
    assert.equal((await register(f)).status,201);
    const pending=await put(f);
    assert.equal(pending.status,202);
    assert.equal(pending.data.operation.state,'PAYLOAD_STORED');
    if(cause==='revision')
      await update(f,example,{input:{labTilesVersion:1},operationId:'maono-save-thumb-0002'});
    else f.db.exec(revoke);
    f.env.PROJECT_PREVIEW_PROCESSOR_ENABLED='true';
    const reconciled=await reconcilePreviewOperations(f.env);
    assert.equal(reconciled.ready,0);
    assert.equal(f.project().preview_artifact_id,null);
    assert.equal(f.db.prepare('SELECT state FROM project_preview_operations').get().state,
      cause==='revision'?'SUPERSEDED':'FAILED_FINAL');
    assert.equal(f.project().config_revision,cause==='revision'?2:1);
  });
});

test('IBGE: o artefato fica inacessível após remoção explícita e a miniatura nativa continua funcionando',async t=>{
  const f=await setup(t);
  await register(f);
  const old=(await put(f)).data.operation;
  const saved=await update(f,config('points'),{input:{labTilesRemoved:true},operationId:'maono-save-thumb-0002'});
  const receipt=saved.data.operation.receipt;
  assert.equal(receipt.publishedRevision,2);
  assert.equal((await call(f,'GET',imageQuery(old.artifactId))).status,409);
  assert.equal((await call(f,'GET','/status'+uploadQuery(f))).status,409);
  Object.assign(f.manifest,{operationId:'preview-operation-0002',revision:2,configChecksum:receipt.checksum,saveOperationId:receipt.operationId});
  assert.equal((await register(f)).status,409);
  f.db.exec(revoke);
  Object.assign(f.env,{LAB_TILES_ENABLED:'false',LAB_TILES_SAVE_ENABLED:'false'});
  Object.assign(f.manifest,{rendererVersion:'maono-png-v2',captureMethod:'canvas'});
  assert.equal((await register(f)).status,201);
  assert.equal((await put(f)).data.operation.state,'READY');
  const image=await call(f,'GET','?v=2');
  assert.equal(image.status,200);
  assert.equal(image.headers.get('Cache-Control'),'private, no-cache');
  assert.equal((await call(f,'GET',imageQuery(old.artifactId))).status,409);
});

test('IBGE: permissão expirada, outra organização e armazenamento divergente não entregam a imagem',async t=>{
  const f=await setup(t);
  await register(f);
  const q=imageQuery((await put(f)).data.operation.artifactId);
  const before=f.calls.length;
  assert.ok([403,404].includes((await call(f,'GET',q,undefined,f.headers(2))).status));
  f.db.exec("UPDATE user_permissions SET expires_at='2020-01-01T00:00:00Z' WHERE permission='organization.projects.geojson.view'");
  assert.equal((await call(f,'GET',q)).status,403);
  f.db.exec("UPDATE user_permissions SET expires_at=NULL;UPDATE projects SET config_storage_ref='/offline/mismatch' WHERE id=1");
  assert.equal((await call(f,'GET',q)).status,409);
  assert.equal((await call(f,'GET',probe(f))).status,409);
  assert.equal(f.calls.length,before);
});
