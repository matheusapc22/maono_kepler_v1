import {test} from "node:test";
import assert from "node:assert/strict";
import {composeProject, blocksProjectSave} from "../src/pages/Kepler/components/maono-map-shell/project-composition.ts";
import {restoreProjectPresentation} from "../src/pages/Kepler/components/maono-map-shell/project-presentation.ts";
import {decodeReference, referenceKey} from "../src/pages/Kepler/components/maono-map-shell/project-reference.ts";
import {IBGE_ID as id} from "../src/pages/Kepler/components/maono-map-shell/ibge-id.ts";
import {IBGE_REVISION as revision} from "../src/pages/Kepler/components/maono-map-shell/maono-catalog.ts";
import {sectorRule} from "../src/pages/Kepler/components/maono-map-shell/sector-filters.ts";
import {hashKeplerRevision as hash} from "../src/pages/Kepler/engine-adapter/serialization.ts";
import {createSaveEditGeneration} from "../src/pages/Kepler/save-edit-generation.ts";
import {getMaonoConfigForSave, loadPointClusterState, updatePointClusterLayerPolicy} from "../src/pages/Kepler/clustering/point-cluster-store.ts";

const metadata = { dataset:"setores", revision, fields:Object.entries({
  populacao:"pessoas", domicilios:"domicílios", area_km2:"km²", densidade:"pessoas/km²",
}).map(([name,unit])=>({name,unit,type:"number",min:0,max:1624})),
  regions:[{code:"2800308",name:"Aracaju"},{code:"2806701",name:"São Cristóvão"}],
  categories:{situacao:["Urbana","Rural","Sem informação"]} };
const rule=(...args)=>sectorRule(metadata,...args);
function selection(rules=[rule("populacao",[500,600]),rule("situacao",["Rural"],false)]) {
  const input={metadata,rules,area:{mode:"territory"}};
  return {status:"ready",key:referenceKey(input),input,mount:"one"};
}
const local={id:"csv",rows:[[10,20]]};
function runtime(mixed=true) {
  const remote={id,metadata:{maonoLab:{mount:"one",nativeDatasetId:id,count:1363,
    analysis:{dataset:"setores",revision,mode:"territory"},generation:44}}};
  const layers=[
    ...(mixed?[{id:"l",type:"point",config:{dataId:"csv"}}]:[]),
    {id:"r",type:"vectorTile",config:{dataId:id,isVisible:true,visConfig:{opacity:0.7}}},
  ];
  return {visState:{datasets:{[id]:remote,...(mixed?{csv:local}:{})},layers,layerOrder:layers.map(l=>l.id),
    splitMaps:[{layers:{r:true}},{layers:{r:false}}],interactionConfig:{tooltip:{fieldsToShow:{[id]:[{name:"cd_setor"}]}}}},
    mapState:{longitude:-37.1,latitude:-10.9,isSplit:true,zoom:10,pitch:19,bearing:70},
    uiState:{mapControls:{mapLegend:{active:true,settings:{position:"top"}}}}};
}
function serialize({visState:{datasets,...visState},...map}) {
  assert.ok(!datasets[id]);
  return {datasets:Object.values(datasets),config:{version:"v1",config:{visState,...map}}};
}
for(const mixed of [false,true]) test(mixed?"CSV e IBGE recompostos, sem duplicar dados":"IBGE sozinho mantém o enquadramento",()=>{
  const map=runtime(mixed),before=structuredClone(map);
  loadPointClusterState({custom:{x:1}});
  if(mixed)updatePointClusterLayerPolicy("l",{enabled:true},100);
  const ext=getMaonoConfigForSave();
  const result=composeProject(map,selection(),ext,serialize);
  assert.deepEqual(map,before);
  assert.equal(result.datasets.length,Number(mixed));
  if(mixed)assert.equal(result.datasets[0],local);
  assert.deepEqual(result.maono.pointClustering,ext.pointClustering);
  result.maono.custom.x=99;
  assert.deepEqual(getMaonoConfigForSave(),ext);
  assert.equal(ext.custom.x,1);
  const {maono,...base}=JSON.parse(JSON.stringify(result));
  assert.doesNotMatch(JSON.stringify(base),/ibge-se-01|vectorTile/);
  assert.doesNotMatch(JSON.stringify(result),/maonoLab|mount|generation|1363/);
  assert.deepEqual(decodeReference(maono,metadata).rules,selection().input.rules);
  const restored=restoreProjectPresentation(base,maono.labTilesPresentation);
  const {datasets,...visState}=map.visState;
  assert.deepEqual(restored.config.config,{visState,mapState:map.mapState,uiState:map.uiState});
  assert.ok(blocksProjectSave(map,selection(),ext));
  loadPointClusterState(undefined);
});
test("arquivo nativo e remoção explícita preservam o formato anterior",()=>{
  const map={visState:{datasets:{csv:local}}};
  for(const project of [undefined,{status:"absent"},{status:"removed"}]){
    assert.equal(blocksProjectSave(map,project),false);
    assert.deepEqual(composeProject(map,project,undefined,serialize),serialize(map));
  }
});
for(const status of ["pending","unavailable","removed","absent"])test("a tabela remota nunca passa ao serializador com estado "+status,()=>{
  let called=false;
  assert.throws(()=>composeProject(runtime(),{status},undefined,()=>{called=true}));
  assert.equal(called,false);
  if(status==="pending"||status==="unavailable")assert.ok(blocksProjectSave({}, {status}));
});
test("referências sem vínculo e complementos órfãos não podem ser sobrescritos",()=>{
  const map={visState:{datasets:{csv:local}}};
  for(const key of ["labTiles","labTilesPanel","labTilesPresentation"]){
    const ext={[key]:{version:42}};
    assert.ok(blocksProjectSave(map,{status:"removed"},ext));
    assert.throws(()=>composeProject(map,{status:"removed"},ext,serialize));
    assert.throws(()=>composeProject(runtime(),selection(),ext,serialize));
  }
});
test("troca de montagem, corrupção e divergência de revisão interrompem a captura",()=>{
  const map=runtime();
  for(const invalid of [{mount:"other"},{key:"not-current"}])
    assert.throws(()=>composeProject(map,{...selection(),...invalid},undefined,serialize));
  map.visState.datasets[id].metadata.maonoLab.analysis.revision="wrong";
  assert.throws(()=>composeProject(map,selection(),undefined,serialize));
});
test("renovar a consulta mantém os dois indicadores, sem percorrer dados locais",()=>{
  const map=runtime(),key=selection().key;
  map.visState.datasets.csv={id:"csv",get rows(){throw Error("linhas locais acessadas")}};
  const observer=createSaveEditGeneration(map,key),old=hash(map,key);
  const vis=map.visState;
  for(const count of [null,239,null,239]){
    const remote=structuredClone(vis.datasets[id]);
    remote.metadata.maonoLab.count=count;
    remote.metadata.maonoLab.generation++;
    remote.metadata.maonoLab.mount="new";
    vis.datasets={...vis.datasets,[id]:remote};
    vis.layers=[vis.layers[0],structuredClone(vis.layers[1])];
    assert.equal(hash(map,key),old);
    assert.equal(observer.observe(map,key),0);
  }
  vis.datasets={...vis.datasets,csv:{...local,rows:[[30,40]]}};
  assert.equal(observer.observe(map,key),1);
});
for (const [label,first,next] of [
  ["faixa ativa",rule("populacao",[200,300]),rule("populacao",[500,600])],
  ["município suspenso",rule("cd_mun",["2800308"],false),rule("cd_mun",["2806701"],false)],
  ["categoria suspensa",rule("situacao",["Rural"],false),rule("situacao",["Urbana"],false)],
  ["faixa suspensa",rule("domicilios",[0,50],false),rule("domicilios",[5,30],false)],
])test(label+" altera aviso e geração mesmo sem ação Redux",()=>{
  const map=runtime(),a=selection([first]).key,b=selection([next]).key;
  const obs=createSaveEditGeneration(map,a);
  assert.notEqual(hash(map,a),hash(map,b));
  assert.equal(obs.observe(map,b),1);
  assert.equal(obs.observe(map,b),1);
  assert.equal(obs.observe(map,a),2);
});
for(const [label,change] of [
  ["estilo",m=>m.visState.layers[1].config.visConfig.opacity=0.2],
  ["visibilidade",m=>m.visState.layers[1].config.isVisible=false],
  ["ordem",m=>m.visState.layerOrder=["r","l"]],
  ["legenda",m=>m.uiState.mapControls.mapLegend.active=false],
  ["câmera",m=>m.mapState.zoom=12],
  ["tela dividida",m=>m.visState.splitMaps=[{layers:{r:false}},{layers:{r:true}}]],
  ["segunda câmera",m=>m.mapState.splitMapViewports=[{}, {longitude:10}]],
  ["dicas",m=>m.visState.interactionConfig={tooltip:{fieldsToShow:{}}}],
])test(label+" altera os dois indicadores",()=>{
  const map=runtime(),key=selection().key;
  const obs=createSaveEditGeneration(map,key),old=hash(map,key);
  change(map);
  assert.notEqual(hash(map,key),old);
  assert.equal(obs.observe(map,key),1);
});
