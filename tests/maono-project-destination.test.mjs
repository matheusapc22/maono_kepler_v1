import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {persistenceFixture} from './helpers/project-persistence-fixture.mjs';
import {seedLegacy,register,upload,request,config,status} from './helpers/durable-project-http.mjs';
import {onRequest} from '../functions/api/projects/[slug]/config-stream.js';
import {resolveMapConfigRepository} from '../functions/_lib/map-config-repository-factory.js';
import {readPublishedProjectConfig} from '../functions/_lib/project-config-service.js';
import {transferLabRevision} from '../functions/_lib/lab-tiles-transfer.js';

const example=JSON.parse(readFileSync(new URL('./fixtures/maps/maono-ibge-52.json',import.meta.url)));
const evidence={negativas:[]};
const base={organizationId:1,projectId:1,slug:'map',revision:1};
const copy={organizationId:1,projectId:2,slug:'destino',revision:0};
const other={organizationId:2,projectId:3,slug:'outra',revision:0};
const grant=({organizationId,projectId})=>({organizationId,projectId,dataset:'setores',revision:'ibge2022-59b893faf81e3951'});
const allow=(f,endpoints)=>f.env.LAB_TILES_DATASETS_JSON=JSON.stringify(endpoints.map(grant));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const binding=r=>({organizationId:r.organizationId,projectId:r.projectId,revision:r.publishedRevision,
  checksum:r.checksum,bytes:r.sizeBytes});
const active=async(f,id=1)=>{
  const project=f.project(id);
  const stored=await resolveMapConfigRepository(f.env).getRevision({
    project,revision:project.config_revision,storageRef:project.config_storage_ref});
  return Buffer.from(stored.bytes);
};
async function setup(t,legacy=config("local"),hooks={}){
  const f=persistenceFixture(t,hooks);
  await seedLegacy(f,legacy);
  f.db.exec(`
    INSERT INTO projects(id,name,slug,organization_id,dropbox_root_path,lifecycle_state,active)
      VALUES(2,'Destino','destino',1,'/offline/a/destino',NULL,1),
            (3,'Outra','outra',2,'/offline/b/outra',NULL,1);
    INSERT INTO user_projects(user_id,project_id,access_level) VALUES(1,2,'editor'),(2,3,'editor');
    UPDATE users SET role='editor';
    UPDATE user_projects SET access_level='editor';
    UPDATE organization_users SET access_level='editor';
    INSERT INTO user_permissions(user_id,permission,organization_id)
      VALUES (1,'organization.projects.geojson.view',1),(2,'organization.projects.geojson.view',2);
  `);
  for (const path of ['/offline/a/destino','/offline/b/outra'])
    await f.store(path+'/config.kepler.json',new TextEncoder().encode(JSON.stringify(config('antes'))));
  Object.assign(f.env,{LAB_TILES_ENABLED:'true',LAB_TILES_SAVE_ENABLED:'true',MAONO_RUNTIME_ENV:'local'});
  allow(f,[base,copy,other]);
  return f;
}
const operation=(id,expected=0,input={labTilesVersion:1})=>({kind:'update',expected,input,operationId:'maono-destino-'+id});
async function publish(f,doc=example,id='primeira',expected=0,input){
  const reg=await register(f,doc,operation(id,expected,input));
  assert.equal(reg.status,201,JSON.stringify(reg.data));
  const saved=await upload(f,reg);
  assert.equal(saved.data.operation?.state,'PUBLISHED',JSON.stringify(saved.data));
  assert.equal(Buffer.compare(await active(f),reg.bytes),0);
  return {...binding(saved.data.operation.receipt),sha256:sha(reg.bytes)};
}
const transfer=(f,source=base,target=copy,id='copiar',userId=1)=>
  transferLabRevision(f.env,request(f,'/operacao',{userId,method:'POST'}),{
    source,target,operationId:'maono-reproduzir-'+id});
async function checkRead(f,target,doc,op){
  assert.equal(op.state,'PUBLISHED',op.errorCode);
  const expected={organizationId:target.organizationId,projectId:target.projectId,revision:target.revision+1};
  assert.equal(op.receipt.baseRevision,target.revision);
  const endpoint='/api/projects/'+target.slug+'/config-stream';
  const res=await onRequest({env:f.env,params:{slug:target.slug},request:request(f,endpoint)});
  assert.equal(res.status,200);
  const receipt=JSON.parse(res.headers.get('x-maono-lab-receipt'));
  const bytes=await active(f,target.projectId);
  const saved={...binding(op.receipt),sha256:sha(bytes)};
  assert.deepEqual(receipt,{...expected,version:1,checksum:saved.checksum,sizeBytes:bytes.length});
  assert.equal(Buffer.compare(Buffer.from(await res.arrayBuffer()),bytes),0);
  assert.equal(bytes.toString(),JSON.stringify(doc));
  assert.deepEqual((await status(f,op.receipt.operationId,{slug:target.slug})).data.operation.receipt,op.receipt);
  return saved;
}
test('cópia para projeto autorizado gera recibo próprio e preserva o arquivo original',async t=>{
  const f=await setup(t);
  const origem=await publish(f),before=f.project(),ledger=f.ledger();
  const op=await transfer(f);
  const destino=await checkRead(f,copy,example,op);
  assert.equal(origem.sha256,destino.sha256);
  assert.notEqual(f.project(2).config_storage_ref,before.config_storage_ref);
  assert.deepEqual(f.project(),before);
  assert.deepEqual(f.ledger(),ledger);
  assert.deepEqual((await transfer(f)).receipt,op.receipt);
  assert.equal(f.project(2).config_revision,1);
  evidence.copia={origem,destino};
});
test('restaurar revisão anterior acrescenta uma revisão e conserva as duas anteriores',async t=>{
  const f=await setup(t);
  const origem=await publish(f);
  const edit=structuredClone(example);
  edit.maono.labTilesPresentation.layer.config.isVisible=false;
  const later=await publish(f,edit,'segunda',1);
  assert.notEqual(later.sha256,origem.sha256);
  const prior=[f.ledger(1,1),f.ledger(1,2)];
  const target={...base,revision:2};
  const destino=await checkRead(f,target,example,await transfer(f,base,target,'restaurar'));
  assert.equal(destino.revision,3);
  assert.equal(destino.sha256,origem.sha256);
  assert.deepEqual([f.ledger(1,1),f.ledger(1,2)],prior);
  for(const row of prior){
    const data=await resolveMapConfigRepository(f.env).getRevision({project:f.project(),revision:row.revision,storageRef:row.storage_ref});
    assert.equal(sha(data.bytes),row.revision===1?origem.sha256:later.sha256);
  }
  evidence.restauracao={origem,destino};
  evidence.historicoPreservado=true;
});

for (const [caso,change,expected] of [
  ['destino sem catálogo',f=>{allow(f,[base]);return {};},403],
  ['origem sem catálogo',f=>{allow(f,[copy]);return {};},403],
  ['outra organização',()=>({target:other}),403],
  ['sessão da outra organização',()=>({target:other,user:2}),403],
  ['identidade de projeto divergente',()=>({target:{...copy,projectId:1}}),403],
  ['revisão inexistente',()=>({source:{...base,revision:2}}),409],
  ['revisão esperada do destino incorreta',()=>({target:{...copy,revision:5}}),409],
  ['sessão expirada',f=>{f.db.exec("UPDATE sessions SET expires_at='2000-01-01T00:00:00Z' WHERE user_id=1");return {};},401],
  ['perda de acesso ao projeto',f=>{f.db.exec("DELETE FROM user_projects WHERE project_id=2");return {};},403],
  ['laboratório desativado',f=>{f.env.LAB_TILES_SAVE_ENABLED='false';return {};},403],
])test('nenhuma publicação · '+caso,async t=>{
  const f=await setup(t);
  await publish(f);
  const {source=base,target=copy,user=1}=change(f);
  const previous=[1,2,3].map(id=>f.project(id));
  const count=f.db.prepare('SELECT COUNT(*) AS n FROM project_save_operations').get().n;
  const before=f.calls.length;
  await assert.rejects(transfer(f,source,target,'recusada',user),{status:expected});
  assert.deepEqual([1,2,3].map(id=>f.project(id)),previous);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM project_save_operations').get().n,count);
  if(expected!==409)assert.equal(f.calls.length,before);
  evidence.negativas.push({caso,status:expected});
});
test('projeto legado só com pontos mantém a leitura e o fluxo local',async t=>{
  const doc=config('histórico');
  const f=await setup(t,doc);
  const initial=await readPublishedProjectConfig(f.env,f.project());
  assert.equal(initial.legacy,true);assert.deepEqual(initial.config,doc);
  const edited=config('nova edição');
  await publish(f,edited,'legado',0,{});
  assert.deepEqual((await readPublishedProjectConfig(f.env,f.project())).config,edited);
  const res=await onRequest({env:f.env,params:{slug:'map'},request:request(f,'/api/projects/map/config-stream')});
  assert.equal(res.status,200);
  assert.equal(res.headers.has('x-maono-lab-receipt'),false);
  assert.deepEqual(await res.json(),edited);
  await assert.rejects(transfer(f),{status:409,code:'LAB_PROJECT_RECEIPT_REQUIRED'});
  evidence.projetoLocal=true;
});
test('referência legada sem recibo conserva o arquivo, mesmo se o cliente só reenviar os pontos',async t=>{
  const legacy=structuredClone(example);
  legacy.maono.labTiles.version=0;
  const f=await setup(t,legacy);
  const before=f.project();
  for (const [i,input] of [{},{labTilesRemoved:true},{labTilesVersion:1}].entries()){
    const r=await register(f,i===2?example:config('local'),operation('sem-recibo-'+i,0,input));
    assert.equal(r.status,409);
  }
  assert.deepEqual(f.project(),before);
  assert.deepEqual((await readPublishedProjectConfig(f.env,f.project())).config,legacy);
});
test('remoção explícita e autorizada vale só na transição, sem modificar o histórico',async t=>{
  const f=await setup(t);
  const original=await publish(f);
  const local=config('local');
  const previous=f.ledger();
  for (const [i,input] of [{},{labTilesRemoved:false},{labTilesRemoved:true,labTilesVersion:1}].entries()){
    const r=await register(f,local,operation('sem-autorizacao-'+i,1,input));
    assert.equal(r.status,i===0?409:422);
  }
  assert.equal(f.project().config_revision,1);
  allow(f,[]);
  const removal={labTilesRemoved:true};
  assert.equal((await register(f,local,operation('negada',1,removal))).status,403);
  allow(f,[base,copy]);
  await publish(f,local,'permitida',1,removal);
  assert.equal((await register(f,local,operation('duplicada',2,removal))).status,409);
  await publish(f,config('somente-local'),'local-depois',2,{});
  assert.deepEqual(f.ledger(),previous);
  const back={...base,revision:3};
  const restored=await checkRead(f,back,example,await transfer(f,base,back,'recuperar'));
  assert.equal(restored.sha256,original.sha256);
  evidence.remocaoExplicita=true;
});
test('perda do vínculo entre manifesto e envio não exclui a camada',async t=>{
  const f=await setup(t);
  await publish(f);
  const initial=await active(f);
  const registered=await register(f,config('local'),operation('remocao',1,{labTilesRemoved:true}));
  assert.equal(registered.status,201);
  allow(f,[]);
  assert.equal((await upload(f,registered)).status,403);
  assert.equal(f.project().config_revision,1);
  assert.equal(Buffer.compare(await active(f),initial),0);
});
after(()=>{
  if(process.env.MAONO_DESTINATION_PROOF)
    writeFileSync(process.env.MAONO_DESTINATION_PROOF,JSON.stringify(evidence,null,2)+'\n');
});
