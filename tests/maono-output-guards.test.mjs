import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {blockedNativeAction,blockedOutputModal,blocksIncompleteOutput,protectedDataset,IBGE_ID} from "../src/pages/Kepler/components/maono-map-shell/ibge-id.ts";
import {protectSectorSelection} from "../src/pages/Kepler/components/maono-layer-panel/sector-copy.ts";
import {buildFilteredDatasetCsv} from "../src/pages/Kepler/engine-adapter/dataset-csv-serializer.ts";

const {wrapTo,copyTableColumn,showDatasetTable,toggleModal,exportFileToCloud}=createRequire(import.meta.url)("@kepler.gl/actions");
const local={id:"points",fields:[{name:"nome"},{name:"valor"}],allData:[["A",3],["=valor",5],["C",6]],filteredIndex:[1]};
const remote={id:IBGE_ID,fields:[{name:"cd_setor"}],metadata:{maonoLab:{nativeDatasetId:IBGE_ID,analysis:{dataset:"setores"}}},
  allData:[["280670105000129"]]};
const active={points:local,[IBGE_ID]:remote};
const root=datasets=>({demo:{keplerGl:{map:{visState:{datasets}}}}});
const saved=()=>({labTilesPanel:{version:1}});
const empty=()=>undefined;
function blocked(action,datasets=active,source=empty) {
  const plain=blockedNativeAction(action,datasets,source);
  const forwarded=blockedNativeAction(wrapTo("map",action),datasets,source);
  assert.equal(plain,forwarded);
  return plain;
}
test("CSV recusa o identificador antes de ler linhas, inclusive com referência incompleta",()=>{
  const partial={id:IBGE_ID,get fields(){throw Error("row access");}};
  for(const ds of [remote,partial,null,undefined])
    assert.throws(()=>buildFilteredDatasetCsv(root({[IBGE_ID]:ds}),IBGE_ID),/setores do IBGE/);
  assert.throws(()=>buildFilteredDatasetCsv(root({other:{...remote,id:"other"}}),"other"),/setores do IBGE/);
});
test("CSV local filtrado mantém as células e só as colunas locais no projeto misto",()=>{
  const mixed=buildFilteredDatasetCsv(root(active),local.id,"Tabela local");
  assert.deepEqual(mixed,buildFilteredDatasetCsv(root({points:local}),local.id,"Tabela local"));
  assert.equal(mixed.content,"\uFEFFnome,valor\r\n'=valor,5");
  assert.equal(mixed.filename,"Tabela-local-filtrado.csv");
  assert.equal(mixed.rowCount,1);
});
test("reconhece a fonte por identidade e marcador, nunca pelo rótulo ou nome da coluna",()=>{
  assert.ok(!protectedDataset("map",{metadata:{},label:IBGE_ID,fields:remote.fields}));
  assert.ok(protectedDataset("point",{metadata:{maonoLab:null}}));
  assert.ok(protectedDataset(IBGE_ID,undefined));
  assert.ok(protectedDataset("different",remote));
  assert.ok(blocksIncompleteOutput(new Map([[IBGE_ID,null]])));
  assert.ok(!blocksIncompleteOutput({points:local}));
});
for (const modal of ["exportMap","exportData","exportImage","saveMap","overwriteMap","shareMap"]) {
  test(modal+" permanece disponível no mapa local e é barrado antes e depois do reducer em mapas com a base",()=>{
    const action=toggleModal(modal);
    assert.equal(blocked(action,{points:local}),false);
    assert.equal(blocked(action,{points:local},saved),true);
    for(const datasets of [active,{[IBGE_ID]:{}},{copy:{...remote,id:"copy"}},new Map([[IBGE_ID,remote]])]){
      assert.ok(blocked(action,datasets));
      assert.ok(blockedOutputModal(modal,datasets,empty));
    }
  });
}
test("ações nativas do provedor, imagem e arquivo não iniciam uma saída territorial",()=>{
  for(const a of [exportFileToCloud({}),...["START_EXPORTING_IMAGE","SET_EXPORT_IMAGE_DATA_URI","SET_EXPORT_DATA"].map(type=>({type:"@@kepler.gl/"+type}))]){
    assert.ok(blocked(a));
    assert.ok(blocked(a,{},saved));
    assert.ok(!blocked(a,{points:local}));
  }
});
test("a cópia de coluna e a abertura de tabela são avaliadas por conjunto",()=>{
  for(const action of [id=>copyTableColumn(id,"cd_setor"),showDatasetTable]) {
    assert.ok(blocked(action(IBGE_ID)));
    assert.ok(blocked(action("other"),{other:{...remote,id:"other"}}));
    assert.ok(!blocked(action("points"),active,saved));
  }
  for(const action of [toggleModal(null),toggleModal("addData"),{type:"@@kepler.gl/UPDATE_MAP"},{type:"@@kepler.gl/CLEANUP_EXPORT_IMAGE"}])
    assert.equal(blockedNativeAction(action,active,()=>{throw Error("consulta inesperada");}),false);
});
function selection() {
  const doc=new EventTarget();
  const table={ownerDocument:doc};
  let ranges=[],count=0;
  doc.getSelection=()=>({rangeCount:ranges.length,getRangeAt:i=>ranges[i]});
  const release=protectSectorSelection(table,()=>{count++});
  const emit=(type,sources=[],inside=false)=>{
    ranges=sources.map(([collapsed,target])=>({collapsed,intersectsNode:node=>target && node===table}));
    const event=new Event(type,{cancelable:true});
    event.composedPath=()=>inside?[table,doc]:[doc];
    doc.dispatchEvent(event);
    return event.defaultPrevented;
  };
  return {emit,release,count:()=>count};
}
for(const type of ["copy","cut","dragstart"])test(type+" bloqueia inclusive seleção iniciada fora da tabela e remove listeners ao fechar",()=>{
  const {emit,release,count}=selection();
  assert.ok(emit(type,[],true));
  assert.ok(emit(type,[[false,false],[false,true]]));
  assert.ok(!emit(type,[[false,false],[true,true]]));
  assert.ok(!emit(type));
  assert.equal(count(),2);
  release();
  assert.ok(!emit(type,[[false,true]],true));
  assert.equal(count(),2);
});
test("a barreira antecede o primeiro reducer do Maps com efeitos de saída",()=>{
  const src=readFileSync(new URL("../src/pages/Kepler/reducers/index.ts",import.meta.url),"utf8");
  assert.match(src,/const composedReducer =[\s\S]+?if \(state && blockedNativeAction\([\s\S]+?return state;[\s\S]+?const next = updater \? updater\(state!, action\) : demoReducer\(state, action\)/);
});

test("a ficha do setor e a tabela são protegidas independentemente no mesmo documento",()=>{
  const doc=new EventTarget(),table={ownerDocument:doc},sector={ownerDocument:doc},point={ownerDocument:doc};
  let source,notices=[];
  doc.getSelection=()=>({rangeCount:1,getRangeAt:()=>({collapsed:false,intersectsNode:n=>n===source})});
  const releaseTable=protectSectorSelection(table,()=>notices.push("table"));
  const releaseSector=protectSectorSelection(sector,()=>notices.push("sector"));
  function copy(from){
    source=from;
    return doc.dispatchEvent(new Event("copy",{cancelable:true}));
  }
  assert.equal(copy(point),true);
  assert.equal(copy(sector),false);
  assert.equal(copy(table),false);
  releaseTable();
  assert.equal(copy(table),true);
  assert.equal(copy(sector),false);
  assert.equal(copy(point),true);
  releaseSector();
  assert.equal(copy(sector),true);
  assert.equal(copy(point),true);
  assert.deepEqual(notices,["sector","table","sector"]);
  const src=readFileSync(new URL("../src/pages/Kepler/factories/maono-map-popover.tsx",import.meta.url),"utf8");
  assert.match(src,/dataId === IBGE_ID/);
  assert.match(src,/if \(!restricted \|\| !node\) return;[\s\S]*?protectSectorSelection\(node,/);
});
