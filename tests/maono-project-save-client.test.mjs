import {test} from "node:test";
import assert from "node:assert/strict";
import {snapshot, scope, memoryStore, receipt, response, status, published} from "./helpers/durable-save-browser-fixtures.mjs";
import {validateLocalSnapshot, snapshotMatchesProject} from "../src/pages/Kepler/durable-save-store.ts";
import {confirmationMatchesEditor, canAdvanceOwnSaveBase, executePreparedProjectUpdate, hashSavePayload} from "../src/pages/Kepler/durable-save-controller.ts";
import {labSaveEnabled, compatibleSave} from "../src/pages/Kepler/components/maono-map-shell/project-save-client.ts";
import {composeProject, blocksProjectSave} from "../src/pages/Kepler/components/maono-map-shell/project-composition.ts";
import {confirmedProject} from "../src/pages/Kepler/components/maono-map-shell/project-selection.ts";
import {IBGE_ID as id} from "../src/pages/Kepler/components/maono-map-shell/ibge-id.ts";
import {IBGE_REVISION as revision} from "../src/pages/Kepler/components/maono-map-shell/maono-catalog.ts";
import {sectorRule} from "../src/pages/Kepler/components/maono-map-shell/sector-filters.ts";
import {createSaveEditGeneration} from "../src/pages/Kepler/save-edit-generation.ts";

const session = "editor-one";
const identity = {...scope,projectKey:"project:"+scope.projectId};
const meta = {dataset:"setores",revision,fields:[{name:"populacao", min:0,max:1624}],
  regions:[],categories:{situacao:["Urbana","Rural","Sem informação"]}};
const analysis = {dataset:"setores",revision,mode:"territory",filters:{populacao:{min:500,max:600}}};
function selected(inactive="Rural"){
  return confirmedProject({metadata:meta,rules:[
    sectorRule(meta,"populacao",[500,600]),sectorRule(meta,"situacao",[inactive],false),
  ],area:{mode:"territory"}},"active",analysis);
}
const map = {visState:{
  datasets:{[id]:{id,metadata:{maonoLab:{nativeDatasetId:id,mount:"active",count:239,generation:11,
    analysis:{dataset:"setores",revision,mode:"territory"}}}}},
  layers:[{id:"layer",type:"vectorTile",config:{dataId:id,isVisible:true,visConfig:{opacity:0.6}}}],
  layerOrder:["layer"],splitMaps:[],interactionConfig:{tooltip:{fieldsToShow:{[id]:[{name:"cd_setor"}]}}},
},mapState:{latitude:-10.9,longitude:-37.1,zoom:10}};
function composition(){
  return composeProject(map,selected(),undefined,({visState:{datasets,...visState},mapState})=>({
    version:"v1",datasets:Object.values(datasets),config:{version:"v1",config:{visState,mapState}},
  }));
}
const prepare=(config=composition())=>snapshot({config,scope:identity,editGeneration:0});
const missing=()=>response({ok:false},404);

test("salvar o IBGE exige host de laboratório e as duas opções explícitas",()=>{
  for(const host of ["localhost","127.0.0.1","[::1]"]){
    assert.ok(labSaveEnabled(host,"true","true"));
    assert.ok(!labSaveEnabled(host,"true"));
    assert.ok(!labSaveEnabled(host,"false","true"));
  }
  for(const host of ["maono.example","localhost.example","127.0.0.10",""])assert.ok(!labSaveEnabled(host,"true","true"));
});
test("o editor exige desenho confirmado, proprietário e revisão, sem extensão antiga",()=>{
  const current=selected();
  assert.ok(blocksProjectSave(map,current));
  assert.equal(blocksProjectSave(map,current,undefined,true),false);
  for(const status of ["absent","pending","unavailable","removed"])assert.ok(blocksProjectSave(map,{status},undefined,true));
  assert.ok(blocksProjectSave(map,{...current,mount:"different"},undefined,true));
  assert.ok(blocksProjectSave({},current,undefined,true));
  for(const key of ["labTiles","labTilesPanel","labTilesPresentation"])assert.ok(blocksProjectSave(map,current,{[key]:{}},true));
});
test("o manifesto indica o vínculo, sem contar a camada remota como dados locais",async()=>{
  const local=await snapshot();
  assert.equal(Object.hasOwn(local.manifest,"labTilesVersion"),false);
  const item=await prepare();
  assert.equal(item.manifest.labTilesVersion,1);
  assert.equal(item.manifest.datasetCount,0);
  assert.equal(item.headers["X-Maono-Dataset-Count"],"0");
  assert.equal(item.manifest.contentHash,await hashSavePayload(item.serialized.body));
  const body=await item.serialized.body.text();
  assert.doesNotMatch(body,/maonoLab|generation|mount|state_id|tilesetDataUrl|expiresAt|239/);
  assert.deepEqual(JSON.parse(body),composition());
  assert.deepEqual(JSON.parse(body).maono.labTiles.datasets[0].analysis,analysis);
  assert.deepEqual(JSON.parse(body).maono.labTiles.datasets[0].disabled.categories.situacao,["Rural"]);
  assert.equal(JSON.parse(body).maono.labTilesPresentation.layer.id,"layer");
});
test("mapa misto acima de oito MiB mantém o manifesto e o tamanho do corpo exatos",async()=>{
  const config=composition();
  config.datasets.push({data:{id:"csv",allData:[["ç".repeat(4*1024*1024)]]}});
  const item=await prepare(config);
  assert.equal(item.manifest.labTilesVersion,1);
  assert.equal(item.manifest.datasetCount,1);
  assert.equal(item.headers["X-Maono-Large-Config"],"1");
  assert.equal(item.manifest.payloadBytes,new TextEncoder().encode(JSON.stringify(config)).length);
  assert.equal(item.manifest.contentHash,await hashSavePayload(item.serialized.body));
});
test("uma retomada incompatível com o projeto, o editor ou o tipo da operação é bloqueada",async()=>{
  const current=selected(),item=await prepare(),local=await snapshot();
  assert.ok(compatibleSave(item,current,true,session,7));
  assert.ok(!compatibleSave(item,current,true,session,8));
  assert.ok(!compatibleSave(item,current,false,session,7));
  assert.ok(!compatibleSave(local,current,true,session,7));
  assert.ok(compatibleSave(local,{status:"absent"},false,session,7));
  assert.ok(compatibleSave(item,{status:"pending"},true,session,7));
  assert.ok(!compatibleSave(item,{status:"pending"},true,"new",7));
  for(const status of ["absent","removed","unavailable"])assert.ok(!compatibleSave(item,{status},true,session,7));
  assert.ok(!snapshotMatchesProject(item,"22","9","outro","12"));
  assert.ok(!snapshotMatchesProject(item,"22","10","demo","12"));
  for (const change of [s=>s.manifest.labTilesVersion=2,s=>s.manifest.operation="create",
    s=>s.attempt.operation="create",s=>s.creation={}]){
    const other=structuredClone(item);change(other);
    assert.ok(!compatibleSave(other,current,true,session,7));
    assert.throws(()=>validateLocalSnapshot(other));
  }
});
test("perda da resposta do envio consulta o recibo e preserva a edição suspensa feita durante a operação",async()=>{
  const item=await prepare();
  const store=memoryStore();
  const generation=createSaveEditGeneration(map,selected().key);
  const calls=[];
  const result=await executePreparedProjectUpdate({snapshot:item,store,fetchImpl:async (url,init)=>{
    calls.push(init.method);
    if(calls.length===1)return missing();
    if(init.method==="POST"){
      assert.deepEqual(JSON.parse(init.body),item.manifest);
      return status("AWAITING_UPLOAD");
    }
    if(init.method==="PUT"){
      assert.deepEqual(JSON.parse(await init.body.text()),composition());
      generation.observe(map,selected("Urbana").key);
      throw new TypeError("resposta perdida");
    }
    assert.ok(url.endsWith(item.manifest.operationId));
    return published(item);
  }});
  assert.deepEqual(calls,["GET","POST","PUT","GET"]);
  assert.equal(confirmationMatchesEditor(item,session,generation.generation),false);
  assert.equal(confirmationMatchesEditor(item,session,0),true);
  assert.ok(canAdvanceOwnSaveBase(item,session,7,result.data));
  assert.ok(!canAdvanceOwnSaveBase(item,"other",7,result.data));
  const stored=await store.get(item.key);
  assert.equal(stored.serialized.body,null);
  assert.equal(stored.localState,"confirmed");
  assert.equal(stored.manifest.labTilesVersion,1);
});
test("interrupção durável retoma os mesmos bytes sem criar outra operação",async()=>{
  const item=await prepare(),store=memoryStore();
  await assert.rejects(executePreparedProjectUpdate({snapshot:item,store,fetchImpl:async()=>{throw new TypeError("offline")}}));
  const saved=await store.get(item.key);
  assert.equal(saved.localState,"pending");
  assert.deepEqual(saved.manifest,item.manifest);
  const calls=[];
  await executePreparedProjectUpdate({snapshot:saved,store,fetchImpl:async(url,init)=>{
    calls.push(init.method);
    return published(saved);
  }});
  assert.deepEqual(calls,["GET"]);
  assert.equal((await store.get(item.key)).localState,"confirmed");
});
for(const [label,change] of [
  ["revisão inesperada",{publishedRevision:9}],["outro projeto",{projectId:13}],
  ["organização incorreta",{organizationId:10}],["outra operação",{operationId:"other"}],
  ["tamanho divergente",{sizeBytes:1}],["conteúdo divergente",{checksum:"0".repeat(64)}],
])test("recibo com "+label+" preserva a tentativa e seus bytes",async()=>{
  const item=await prepare(),store=memoryStore();
  await assert.rejects(executePreparedProjectUpdate({snapshot:item,store,fetchImpl:async()=>published(item,8,
    {receipt:receipt(item,8,change)})}),{code:"SAVE_RECEIPT_UNVERIFIED"});
  const stored=await store.get(item.key);
  assert.equal(stored.localState,"pending");
  assert.equal(stored.serialized.body.size,item.manifest.payloadBytes);
});
