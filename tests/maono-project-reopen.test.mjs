import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {persistenceFixture} from './helpers/project-persistence-fixture.mjs';
import {seedLegacy,register,upload,request,config} from './helpers/durable-project-http.mjs';
import {onRequest} from '../functions/api/projects/[slug]/config-stream.js';
import {resolveMapConfigRepository} from '../functions/_lib/map-config-repository-factory.js';
import {labReceiptHeaders} from '../functions/_lib/lab-tiles-receipt.js';
import {hashSavePayload} from '../src/pages/Kepler/durable-save-controller.ts';
import {verifyLabDownload,matchesProject} from '../src/pages/Kepler/map-url-loader/project-receipt.ts';
import {loadProjectConfigStream} from '../src/pages/Kepler/map-url-loader/project-config-stream-client.ts';
import {blocksProjectSave,composeProject,ownsStoredTerritory} from '../src/pages/Kepler/components/maono-map-shell/project-composition.ts';
import {getMaonoConfigForSave,loadPointClusterState} from '../src/pages/Kepler/clustering/point-cluster-store.ts';
const example=JSON.parse(readFileSync(new URL('./fixtures/maps/maono-ibge-52.json',import.meta.url)));
const key="X-Maono-Lab-Receipt";
const identity={projectId:1,organizationId:1,revision:1};
const signal=()=>new AbortController().signal;
const selected={status:'ready',savedConfig:example,mount:'fixture',input:{metadata:{revision:example.maono.labTiles.datasets[0].analysis.revision}}};
const native={visState:{datasets:{}}};
const displayed={visState:{datasets:{'ibge-se-01':{metadata:{maonoLab:{mount:'fixture',...example.maono.labTiles.datasets[0]}}}}}};
const doc=structuredClone(example);
const bytes=new TextEncoder().encode(JSON.stringify(doc));
const digest=await hashSavePayload(new Blob([bytes]));
const receipt={...identity,version:1,sizeBytes:bytes.length,checksum:digest};
const expected={projectId:1,revision:1,sizeBytes:bytes.length};
async function fixture(t,parts=false,map=doc){
  const f=persistenceFixture(t);
  await seedLegacy(f);
  f.db.exec("UPDATE users SET role='editor' WHERE id=1; UPDATE user_projects SET access_level='editor' WHERE user_id=1; UPDATE organization_users SET access_level='editor' WHERE user_id=1; INSERT INTO user_permissions(user_id,permission,organization_id) VALUES (1,'organization.projects.geojson.view',1)");
  Object.assign(f.env,{LAB_TILES_ENABLED:'true',LAB_TILES_SAVE_ENABLED:'true',MAONO_RUNTIME_ENV:'local',
    PROJECT_CONFIG_PARTS_V1:String(parts),LAB_TILES_DATASETS_JSON:JSON.stringify([{organizationId:1,projectId:1,dataset:"setores",revision:"ibge2022-59b893faf81e3951"}])});
  const reg=await register(f,map,{kind:'update',expected:0,input:map.maono?.labTiles?{labTilesVersion:1}:{},operationId:'maono-reopen-first'});
  const result=await upload(f,reg);
  assert.equal(result.data.operation?.state,'PUBLISHED');
  return f;
}
function transport(f,options={}){
  return async (path,init)=>{
    if(path==='https://offline.invalid/temporary-config'){
      const project=f.project();
      const stored=await resolveMapConfigRepository(f.env).getRevision({project,revision:1,storageRef:project.config_storage_ref});
      if(options.alter)stored.bytes[11]^=1;
      return new Response(stored.bytes,{headers:{'Content-Type':'application/json'}});
    }
    assert.equal(path,'/api/projects/map/config-stream?delivery=direct');
    const res=await onRequest({env:f.env,params:{slug:'map'},request:request(f,path,{headers:init.headers})});
    if(options.badReceipt)res.headers.set(key,options.badReceipt);
    return res;
  };
}
for(const segmented of [false,true])test('recibo e conteúdo conferem · '+(segmented?'montagem por partes':'entrega direta'),async t=>{
  const f=await fixture(t,segmented);
  assert.equal(f.project().config_storage_ref.includes('/parts-v1/'),segmented);
  const loaded=await loadProjectConfigStream('map',signal(),{fetchImpl:transport(f)});
  assert.deepEqual(loaded.config,doc);assert.deepEqual(loaded.verifiedLab,identity);
  assert.equal(loaded.revision,1);assert.equal(loaded.attemptCount,1);
  assert.equal(loaded.sizeBytes,bytes.length);
});
test('arquivo local sem extensão mantém o protocolo anterior',async t=>{
  const map=config('nativo'), f=await fixture(t,false,map);
  const loaded=await loadProjectConfigStream('map',signal(),{fetchImpl:transport(f)});
  assert.deepEqual(loaded.config,map);assert.ok(!Object.hasOwn(loaded,'verifiedLab'));
});
test('inconsistência entre revisão publicada e recibo de operação bloqueia a entrega',async t=>{
  const f=await fixture(t);
  const project=f.project();
  for(const patch of [{config_checksum:"0".repeat(64)},{config_size_bytes:2},{config_storage_ref:'outro'}])
    await assert.rejects(labReceiptHeaders(f.env,{...project,...patch}),{status:409});
});
for(const [label,option] of [
  ['alteração com mesmo tamanho',{alter:true}],['recibo inválido',{badReceipt:'{'}],
  ['projeto diferente',{badReceipt:JSON.stringify({...receipt,projectId:2})}],
  ['revisão divergente',{badReceipt:JSON.stringify({...receipt,revision:2})}],
])test('interrompe antes de hidratar · '+label,async t=>{
  const f=await fixture(t);
  await assert.rejects(loadProjectConfigStream('map',signal(),{fetchImpl:transport(f,option)}),
    {code:'PROJECT_CONFIG_STORAGE_INTEGRITY_MISMATCH',retryable:false});
});
test('conteúdo em vários blocos, inclusive cortes de caracteres, tem o mesmo recibo',async()=>{
  const raw=JSON.stringify({...doc,localField:'ã'.repeat(2200000)});
  const encoded=new TextEncoder().encode(raw);
  const chunks=[];
  for(let i=0;i<encoded.length;i+=65533)chunks.push(encoded.subarray(i,i+65533));
  const checksum=await hashSavePayload(new Blob([encoded]));
  const verified=await verifyLabDownload(JSON.stringify({...receipt,sizeBytes:encoded.length,checksum}),{...expected,sizeBytes:encoded.length},chunks);
  assert.deepEqual(verified,identity);
});
for(const [key,value] of [['version',2],['organizationId',0],['projectId',null],['revision',0],['checksum','wrong'],['sizeBytes',bytes.length-1]]){
  test('metadado corrompido · '+key,async()=>assert.rejects(verifyLabDownload(JSON.stringify({...receipt,[key]:value}),expected,[bytes])));
}
test('o vínculo exige organização, projeto, endereço e revisão do painel',()=>{
  const project={id:'1',slug:'map',configRevision:1};
  assert.ok(matchesProject(identity,'map','1',project,1));
  for(const args of [['map',2,project,1],['otro',1,project,1],['map',1,{...project,id:2},1],['map',1,project,2],['map',1,{...project,configRevision:3},1]])
    assert.ok(!matchesProject(identity,...args));
});
test('o armazenamento de extensões mantém o vínculo apenas com o objeto autorizado',()=>{
  loadPointClusterState(example.maono);
  const maono=getMaonoConfigForSave();
  try{
    assert.ok(ownsStoredTerritory(maono,selected));
    assert.ok(!blocksProjectSave(displayed,selected,maono,true));
    assert.ok(blocksProjectSave(displayed,selected,maono,false));
    assert.ok(blocksProjectSave(displayed,{...selected,savedConfig:structuredClone(example)},maono,true));
    assert.ok(blocksProjectSave(native,selected,maono,true));
  }finally{loadPointClusterState(undefined)}
});
test('só a remoção explícita vinculada libera a gravação sem a base',()=>{
  const user={...example.maono,other:{ok:true}};
  const removed={status:'removed',savedConfig:example};
  assert.deepEqual(composeProject(native,removed,user,()=>({})),{maono:{other:{ok:true}}});
  assert.ok(!blocksProjectSave(native,removed,user,true));
  for(const state of ['absent','pending','unavailable','removed']){
    assert.throws(()=>composeProject(native,{status:state},user,()=>({})));
    assert.ok(blocksProjectSave(native,{status:state},user,true));
  }
});
