import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {persistenceFixture} from './helpers/project-persistence-fixture.mjs';
import {seedLegacy,register,upload,status,readyForRetry,config} from './helpers/durable-project-http.mjs';
import {resolveMapConfigRepository} from '../functions/_lib/map-config-repository-factory.js';
import {registerPreviewOperation} from '../functions/_lib/project-preview-operations.js';
import {processProjectSaveOperation} from '../functions/_lib/project-save-operations.js';
import {StreamingMapConfigValidator} from '../functions/_lib/project-config-stream-validator.js';

const read=path=>readFileSync(new URL(path,import.meta.url),'utf8');
const example=JSON.parse(read('./fixtures/maps/maono-ibge-52.json'));
const working=()=>structuredClone(example);
const grant={organizationId:1,projectId:1,dataset:"setores",revision:"ibge2022-59b893faf81e3951"};
const evidence={grants:[],published:[],cases:[]};
const sha=b=>createHash("sha256").update(b).digest("hex");
const revoke="UPDATE user_permissions SET active=0 WHERE user_id=1 AND permission='organization.projects.geojson.view'";
const row=(f,id)=>f.db.prepare("SELECT * FROM project_save_operations WHERE operation_id=?").get(id);
const options=(id,expected=0)=>({kind:'update',expected,input:{labTilesVersion:1},operationId:'maono-check-'+id});
async function setup(t,hooks={}){
  const f=persistenceFixture(t,hooks);
  await seedLegacy(f);
  f.db.exec("UPDATE users SET role='editor' WHERE id=1; UPDATE user_projects SET access_level='editor' WHERE user_id=1; UPDATE organization_users SET access_level='editor' WHERE user_id=1; INSERT INTO user_permissions(user_id,permission,organization_id) VALUES (1,'organization.projects.geojson.view',1)");
  Object.assign(f.env,{LAB_TILES_ENABLED:'true',LAB_TILES_SAVE_ENABLED:'true',MAONO_RUNTIME_ENV:'local',LAB_TILES_DATASETS_JSON:JSON.stringify([grant])});
  return f;
}
async function prepare(f,map,id,expected=0){
  const reg=await register(f,map,options(id,expected));
  assert.equal(reg.status,201,JSON.stringify(reg.data.error));
  return reg;
}
async function active(f){
  const p=f.project();
  return (await resolveMapConfigRepository(f.env).getRevision({project:p,revision:p.config_revision,storageRef:p.config_storage_ref})).bytes;
}
async function verify(f,reg,r,label){
  const body=r.data.operation;
  assert.equal(body?.state,'PUBLISHED',JSON.stringify(r.data.error??body?.errorCode));
  const receipt=body.receipt;
  assert.equal(receipt.operationId,reg.input.operationId);
  assert.equal(receipt.baseRevision,reg.input.expectedConfigRevision);
  assert.equal(receipt.publishedRevision,receipt.baseRevision+1);
  assert.equal(receipt.sizeBytes,reg.bytes.byteLength);
  assert.equal(receipt.checksum,reg.input.contentHash);
  assert.equal(f.project().config_revision,receipt.publishedRevision);
  assert.equal(f.ledger(1,receipt.publishedRevision).status,'READY');
  const bytes=await active(f);
  assert.equal(Buffer.compare(reg.bytes,bytes),0);
  const queried=await status(f,receipt.operationId);
  assert.deepEqual(queried.data.operation.receipt,receipt);
  evidence.published.push({label,receipt,sha256:sha(bytes),segmented:f.project().config_storage_ref.includes('/parts-v1/')});
  return receipt;
}
function noPublish(f,n=0){
  assert.equal(f.project().config_revision,n);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM project_config_revisions WHERE published_at IS NOT NULL").get().n,n);
}
test('direto, nova tentativa, leitura do recibo e operação imutável',async t=>{
  const f=await setup(t), reg=await prepare(f,example,'direto');
  const result=await upload(f,reg,{chunkSize:1});
  const receipt=await verify(f,reg,result,'Direto');
  const repeated=await prepare(f,example,'direto');
  assert.deepEqual(repeated.data.operation.receipt,receipt);
  assert.deepEqual((await upload(f,reg)).data.operation.receipt,receipt);
  const other=working();other.info.title="Outra";
  assert.equal((await register(f,other,options('direto'))).status,409);
  assert.equal((await register(f,other,options('antigo'))).status,409);
  noPublish(f,1);
  evidence.cases.push('mesmo recibo sem revisão duplicada');
});
test('base sozinha sem tabela local e camada escondida',async t=>{
  const f=await setup(t),map=working();
  const vis=map.config.config.visState;
  map.datasets=[];vis.layers=[];vis.filters=[];
  vis.interactionConfig.tooltip.fieldsToShow={};
  map.maono.labTilesPresentation.index=0;
  map.maono.labTilesPresentation.layer.config.isVisible=false;
  const reg=await prepare(f,map,'sem-local');
  await verify(f,reg,await upload(f,reg),'Somente IBGE');
});
test('armazenamento segmentado, CSV acima de 8 MiB e cortes UTF-8',async t=>{
  const f=await setup(t),map=working();
  f.env.PROJECT_CONFIG_PARTS_V1='true';
  const data=map.datasets[0].data;
  const sample=structuredClone(data.allData[0]);
  const i=sample.findIndex(x=>typeof x==='string');
  assert.ok(i>=0);
  const text='Maõno '.repeat(150);
  for(let j=0;j<8200;j++){const entry=[...sample];entry[i]=text+j;data.allData.push(entry);}
  const reg=await prepare(f,map,'partes');
  assert.ok(reg.bytes.length>8*1024*1024);
  const result=await upload(f,reg,{chunkSize:32771});
  await verify(f,reg,result,'Envio em partes');
  assert.match(f.project().config_storage_ref,/\/parts-v1\//);
});
test('upload interrompido antes do recibo retoma o mesmo identificador',async t=>{
  const f=await setup(t),reg=await prepare(f,example,'interrompido');
  const interrupted=await upload(f,reg,{chunkSize:41,abortAfter:2});
  assert.notEqual(interrupted.status,200);noPublish(f);
  readyForRetry(f);
  const retry=await prepare(f,example,'interrompido');
  const recovered=await upload(f,retry);
  await verify(f,retry,recovered,'Retomada');
});
test('duas propostas concorrentes para a mesma revisão têm só um vencedor',async t=>{
  const f=await setup(t),other=working();
  other.maono.labTilesPresentation.layer.config.visConfig.opacity=0.4;
  const [a,b]=await Promise.all([prepare(f,example,'edicao-a'),prepare(f,other,'edicao-b')]);
  f.env.PROJECT_DURABLE_SAVE_INLINE_ENABLED='false';
  const uploaded=await Promise.all([upload(f,a),upload(f,b)]);
  for(const item of uploaded)assert.equal(item.data.operation.state,'PAYLOAD_STORED');
  const results=await Promise.all([a,b].map(r=>processProjectSaveOperation(f.env,{operation:row(f,r.input.operationId)})));
  assert.deepEqual(results.map(v=>v.state).sort(),['CONFLICT','PUBLISHED']);
  const winner=[a,b][results.findIndex(v=>v.state==='PUBLISHED')];
  await verify(f,winner,await status(f,winner.input.operationId),'Concorrência');
  noPublish(f,1);
  evidence.cases.push('duas propostas, uma confirmação e um conflito');
});
test('recusa de gravação concorrente depois de registrar e antes do upload',async t=>{
  const f=await setup(t);
  const other=await prepare(f,example,'segundo');
  const reg=await prepare(f,example,'primeiro');
  assert.equal((await upload(f,reg)).data.operation.state,'PUBLISHED');
  assert.equal((await upload(f,other)).data.operation.state,'CONFLICT');
  noPublish(f,1);
});
test('acesso revogado depois de armazenar preserva versão e recibo anteriores',async t=>{
  const f=await setup(t),base=await prepare(f,example,'boa');
  const receipt=(await upload(f,base)).data.operation.receipt;
  f.env.PROJECT_DURABLE_SAVE_INLINE_ENABLED='false';
  const map=working();map.maono.labTilesPresentation.layer.config.isVisible=false;
  const reg=await prepare(f,map,'revogada',1);
  assert.equal((await upload(f,reg)).data.operation.state,'PAYLOAD_STORED');
  f.db.exec(revoke);
  const op=await processProjectSaveOperation(f.env,{operation:row(f,reg.input.operationId)});
  assert.equal(op.state,'FAILED_FINAL');assert.equal(op.receipt_json,null);
  noPublish(f,1);
  assert.deepEqual((await status(f,base.input.operationId)).data.operation.receipt,receipt);
  assert.equal(Buffer.compare(await active(f),base.bytes),0);
  evidence.cases.push('revogação após envio preservou a revisão anterior');
});
test('revogação no início da transação impede troca da revisão',async t=>{
  let lost=false;
  const f=await setup(t,{beforeBatch({db,statements}){
    if(!lost&&statements.some(s=>s.sql.includes('UPDATE projects SET config_revision'))){
      db.exec(revoke);lost=true;
    }
  }});
  const reg=await prepare(f,example,'ultimo-instante');
  await upload(f,reg);
  assert.ok(lost);noPublish(f);
  assert.equal(row(f,reg.input.operationId).receipt_json,null);
});
test('revogação entre manifesto e upload',async t=>{
  const f=await setup(t),reg=await prepare(f,example,'acesso');
  f.db.exec(revoke);assert.equal((await upload(f,reg)).status,403);noPublish(f);
});
for(const [id,mutate] of [
  ['sem-concessao',f=>f.db.exec(revoke)],
  ['outra-organizacao',f=>f.env.LAB_TILES_DATASETS_JSON=JSON.stringify([{...grant,organizationId:2}])],
  ['outro-projeto',f=>f.env.LAB_TILES_DATASETS_JSON=JSON.stringify([{...grant,projectId:2}])],
  ['desligado',f=>f.env.LAB_TILES_SAVE_ENABLED='false'],
  ['fora-do-laboratorio',f=>f.env.MAONO_RUNTIME_ENV='test'],
  ['acesso-expirado',f=>f.db.exec("UPDATE user_permissions SET expires_at='2001-01-01T00:00:00Z' WHERE user_id=1")],
])test('nega o registro · '+id,async t=>{
  const f=await setup(t);mutate(f);
  const r=await register(f,example,options(id));
  assert.equal(r.status,403);noPublish(f);evidence.grants.push({id,status:r.status});
});
test('operação sem referência declarada no manifesto é recusada',async t=>{
  const f=await setup(t),reg=await register(f,example,{...options('omitida'),input:{}});
  const result=await upload(f,reg);
  assert.equal(result.status,422);noPublish(f);
});
test('manifesto de versão desconhecida é recusado antes do envio',async t=>{
  const f=await setup(t);const opt=options('desconhecida');opt.input.labTilesVersion=2;
  assert.equal((await register(f,example,opt)).status,422);noPublish(f);
});
for(const [name,mutate] of [
  ['revisao',m=>m.maono.labTiles.datasets[0].analysis.revision='incompativel'],
  ['sem-base',m=>{delete m.maono}],
  ['duplicacao',m=>m.datasets[0].data.id='ibge-se-01'],
  ['transporte',m=>m.maono.labTiles.datasets[0].analysis.state_id='transitorio'],
  ['painel',m=>m.maono.labTilesPanel={version:9}],
  ['estilo',m=>m.maono.labTilesPresentation.layer.config.visConfig.opacity=5],
  ['indice',m=>m.maono.labTilesPresentation.index=99],
  ['tabela',m=>m.datasets[0].data.metadata={maonoLab:{}}],
])test('rejeita '+name+' no corpo em partes',async t=>{
  const f=await setup(t),map=working();mutate(map);f.env.PROJECT_CONFIG_PARTS_V1='true';
  const reg=await prepare(f,map,name);
  const resp=await upload(f,reg,{chunkSize:7});assert.equal(resp.status,422);
  assert.equal(row(f,reg.input.operationId).state,'FAILED_FINAL');noPublish(f);
});
test('sem miniatura incompleta para revisão IBGE',async t=>{
  const f=await setup(t),reg=await prepare(f,example,'sem-miniatura');
  assert.equal((await upload(f,reg)).data.operation.state,'PUBLISHED');
  if (!f.db.prepare("SELECT name FROM sqlite_master WHERE name='project_preview_operations'").get()) f.db.exec(read('../../migrations/0040_project_preview_operations.sql'));
  Object.assign(f.env,{PROJECT_PREVIEW_OPERATIONS_V1:'true',PROJECT_PREVIEW_PROCESSOR_ENABLED:'true'});
  const manifest={operationId:'preview-operation-0001',saveOperationId:reg.input.operationId,organizationId:'1',projectId:'1',revision:1,
    configChecksum:reg.input.contentHash,editorSessionId:'editor-session-0001',editGeneration:1,rendererVersion:'maono-png-v2',
    imageChecksum:'a'.repeat(64),sizeBytes:100,captureMethod:'canvas'};
  await assert.rejects(registerPreviewOperation(f.env,{actor:{...f.user,role:'editor'},project:f.project(),manifest}),{code:'LAB_PROJECT_PREVIEW_UNAVAILABLE'});
});
test('sem regressão para documentos locais e conteúdo de células',async t=>{
  const f=await setup(t),map=config('nativo');
  f.env.LAB_TILES_ENABLED='false';f.env.LAB_TILES_SAVE_ENABLED='false';
  map.datasets[0].data.allData[0][0]='ibge-se-01';
  const r=await register(f,map,{...options('nativo'),input:{}});
  await verify(f,r,await upload(f,r),'Nativo');
});
test('parser detecta duplicatas e formas escapadas e impõe limite separado para metadados',()=>{
  const json=JSON.stringify(example);
  for(const raw of [json.replace('"maono":{','"maono":{"labTiles":null,'),json.replace('"config":{','"config":{"fragmento":"'+'x'.repeat(22000)+'",')]){
    assert.throws(()=>{const v=new StreamingMapConfigValidator({labTilesVersion:1});v.push(new TextEncoder().encode(raw));v.finish();});
  }
  const escaped=json.replace('"labTiles":','"lab\\u0054iles":');
  assert.throws(()=>new StreamingMapConfigValidator().push(new TextEncoder().encode(escaped)),{status:422});
});
after(()=>{if(process.env.MAONO_SAVE_PROOF)writeFileSync(process.env.MAONO_SAVE_PROOF,JSON.stringify(evidence,null,2)+'\n');});
