import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import React from "react";
import renderer from "react-test-renderer";
import ts from "typescript";
import { createKeplerEngineSelector } from "../src/pages/Kepler/engine-adapter/selectors.ts";
import * as bridge from "../src/pages/Kepler/integration/keplerBridge.ts";
import { IBGE_ID } from "../src/pages/Kepler/components/maono-map-shell/ibge-id.ts";

const dir = new URL("../src/pages/Kepler/components/maono-layer-panel/",import.meta.url);
const load = path => import(new URL(path+".ts",dir));
const ctx = React.createContext(null);
const noop = {default:()=>null};
const capabilities = {viewLayers:true, viewFilters:true, editFilters:true, focusMapData:true};
let snapshot;
const deps = {
  react:{...React,useId:()=>"filter-visibility"},
  "../../hooks/useKeplerState":{useKeplerState:()=>snapshot},
  "../../hooks/useKeplerController":{useKeplerController:()=>({})},
  "../../integration/keplerBridge":bridge,
  "../../engine-adapter/dataset-csv-export.ts":{useDatasetCsvExport:()=>()=>{}},
  "../../map-panel/MapPanelContext.ts":{useMapPanel:()=>({context:{capabilities},customMapOverlayEnabled:true})},
  "../maono-map-shell/AddDataDockContext":{AddDataDockContext:ctx},
  "../maono-map-shell/map-shell-events":{notifyMaonoMapPanelTabChanged(){}},
  "../maono-map-shell/ibge-id":await load("../maono-map-shell/ibge-id"),
  "../maono-map-shell/sector-filters":await load("../maono-map-shell/sector-filters"),
  "../maono-map-shell/territory-filters":await load("../maono-map-shell/territory-filters"),
  "./useLayerSidebarAccents":{useLayerSidebarAccents:()=>({sidebarAccents:new Map()})},
  "./filters/filter-utils.ts":await load("filters/filter-utils"),
  "./filters/uf-domains.ts":await load("filters/uf-domains"),
  "./filters/filter-groups.ts":await load("filters/filter-groups"),
  "../../../../components/selection/MaonoSelect":{MaonoSelect:"select"},
  "./SectorAreaEditor":{default:()=>"Recorte dos setores"},
  "./PanelActionMenu.tsx":noop,"./filters/FilterValueEditor.tsx":noop,
  "./LayerPanelIcon":noop,"./LayerPanelIcon.tsx":noop,"./LayerList":noop,"./PanelSaveAction":noop,
};
function component(name) {
  const {outputText}=ts.transpileModule(readFileSync(new URL(name+".tsx",dir),"utf8"),{
    fileName:name+".tsx",compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React},
  });
  const output={};
  compileFunction(outputText,["exports","require","React","window"])(output,key=>deps[key],React,new EventTarget());
  return output;
}
deps["./FilterDetailView.tsx"]=component("FilterDetailView");
deps["./FilterRow.tsx"]=component("FilterRow");
deps["./FilterPanel"]=component("FilterPanel");
const Root=component("MaonoLayerPanel").default;
const text = node => typeof node==="string" ? node : node.children.map(text).join("");
const input = (id, dataId, isVisible) => ({
  id,type:dataId===IBGE_ID?"vectorTile":"point",config:{dataId,label:id,isVisible},
});
const data = (id,field) => ({id,label:id,fields:[{name:field,type:"integer"}]});
const select=createKeplerEngineSelector();
const datasets={[IBGE_ID]:data(IBGE_ID,"domicilios"),csv:data("csv","Inteiro"),other:data("other","Valor")};
const sector=Object.freeze({
  index:-1,id:"pop",dataIds:[IBGE_ID],fieldNames:["populacao"],fieldName:"populacao",
  type:"range",label:"População",enabled:true,value:[300,600],domain:[0,10163],
});
const ready={status:"ready",value:{summary:{count:50,populacao:21234,domicilios:8432},
  analysis:{mode:"territory"},metadata:{bounds:[-46,-22,-45,-21]}}};
const controls={rules:[sector],area:{mode:"territory"},clear(){assert.fail("Não limpar ao ocultar");}};
const geometry={type:"Polygon",coordinates:[[[-46,-22],[-45,-22],[-45,-21],[-46,-22]]]};
const areas=[{mode:"territory"},{mode:"drawn",geometry},{mode:"viewport",geometry}];
const native = (id,dataId,name) => ({id,dataId,name,type:"range",value:[10,20],domain:[0,100],enabled:true});

function assertNoAreaEditor(panel) {
  const commands=/Recorte dos setores|Desenhar área|Área visível|Limpar recorte|Aplicar desenho|Adicionar parte|Todo o território|Segue o mapa/i;
  assert.equal(panel.findAllByType(deps["./SectorAreaEditor"].default).length,0);
  assert.doesNotMatch(text(panel),commands);
  for(const node of panel.findAll(n=>typeof n.type==="string")) {
    assert.doesNotMatch(node.props.className??"",/\bmaono-sector-area\b/);
    assert.doesNotMatch(node.props["aria-label"]??"",commands);
    assert.doesNotMatch(node.props.title??"",commands);
  }
  // The list begins with its own contents. Even an empty wrapper for the
  // previous map editor would leave a gap between the toolbar and filters.
  const section=panel.findByProps({className:"maono-filter-panel"});
  const blocks=section.children.filter(child=>!child.props.hidden && child.props.className!=="maono-sector-notice");
  assert.equal(blocks.length,2);
  assert.match(blocks[0].props.className,/\bmaono-filter-panel__toolbar\b/);
  const list=section.findByProps({className:"maono-filter-list-region"});
  assert.equal(blocks[1],list);
  const parts=list.children.map(child=>child.props.className);
  if(parts[0]==="maono-filter-add-flow") parts.shift();
  assert.equal(parts.length,1);
  assert.ok(["maono-filter-groups","maono-layer-panel__empty"].includes(parts[0]));
}

function mount(t, filters=[native("a","other","Valor"),native("b","csv","Inteiro")]) {
  let ui;
  function update(layers,view=ready,mounted=true,selection={}) {
    const state=select({keplerGl:{map:{visState:{layers,filters,datasets}}}});
    snapshot={...state,viewport:null,layers:state.layers.map(bridge.toMaonoLayerSnapshot),
      filters:state.filters.map(bridge.toMaonoFilterSnapshot)};
    const tree=React.createElement(ctx.Provider,{value:{selection:{mounted,enabled:true,view,
      controls:mounted?controls:null,...selection}}},React.createElement(Root));
    if(ui) ui.update(tree);
    else ui=renderer.create(tree);
  }
  const click = node => node.props.onClick();
  const tab=()=>ui.root.findByProps({id:"maono-filters-tab"});
  update([input("Brasil",IBGE_ID,true),input("Pontos","csv",true),input("Outra","other",false)]);
  click(tab());
  t.after(()=>ui.unmount());
  const panel=()=>ui.root.findByType(deps["./FilterPanel"].default);
  const groups=()=>ui.root.findAllByProps({className:"maono-filter-group__toggle"});
  const body=()=>{
    const current=panel();
    assertNoAreaEditor(current);
    return text(current);
  };
  return {ui,click,update,panel,groups,count:()=>text(tab()),body};
}

const indicators=/IBGE · Censo|50 setores|21\.234 pessoas|8\.432 domicílios|Centralizar setores|Nenhum setor nesta área|Atualizando setores/;

test("IBGE oculto retira ações, regras e opção de criação sem afetar o CSV",t=>{
  const {ui,click,update,panel,groups,count,body}=mount(t);
  assert.equal(count(),"Filtros 2");
  assert.doesNotMatch(body(),indicators);
  assert.match(body(),/Limpar filtros do IBGE/);
  assert.equal(ui.root.findByProps({className:"maono-reset-sectors"}).props.onClick,controls.clear);
  const csv=input("Pontos","csv",true);
  update([input("Brasil",IBGE_ID,false),csv,input("Outra","other",false)]);
  assert.equal(count(),"Filtros 1");
  assert.deepEqual(groups().map(text),["Pontos"]);
  assert.doesNotMatch(body(),/Brasil|IBGE|setores|domicílios|pessoas|Camada oculta/);
  assert.deepEqual(panel().props.filters.map(item=>item.index),[1]);
  click(ui.root.findByProps({className:"maono-filter-add-button"}));
  assert.match(body(),/Criar filtro/);
  assert.deepEqual(ui.root.findAllByType("select")[0].findAllByType("option").map(text),["csv"]);
  update([input("Brasil",IBGE_ID,true),csv]);
  assert.equal(count(),"Filtros 2");
  assert.deepEqual(panel().props.filters.map(item=>item.index),[1,-1]);
  assert.deepEqual(panel().props.filters[1].value,[300,600]);
  assert.doesNotMatch(body(),indicators);
  assert.match(body(),/Limpar filtros do IBGE/);
});

test("Painel estável durante a atualização e fora da área do mapa, sem cartão nem espaço reservado",t=>{
  const {ui,update,body,panel,groups,count,click}=mount(t);
  const layers=[input("Brasil",IBGE_ID,true)];
  update(layers);
  click(groups()[0]);
  const initial=body();
  const row=()=>ui.root.findByType(deps["./FilterRow.tsx"].default);
  const current=row();
  assert.equal(current.props.filter.id,sector.id);
  assert.equal(typeof panel().props.onFocusResults,"function");
  assert.equal(panel().props.onFocusSectors,undefined);
  for (const view of [{status:"updating"},ready]) {
    update(layers,view,true,{blank:true});
    assert.equal(count(),"Filtros 1");
    assert.equal(body(),initial);
    assert.doesNotMatch(body(),indicators);
    assert.equal(row(),current);
    assert.equal(groups()[0].props["aria-expanded"],true);
    assert.equal(panel().findAllByProps({className:"maono-sector-notice"}).length,0);
    assert.equal(panel().findAllByProps({className:"maono-sector-summary"}).length,0);
  }
  const styles=readFileSync(new URL("filters/advanced-filters.css",dir),"utf8");
  assert.doesNotMatch(styles,/\.maono-sector-(summary|focus|area)\b/);
  const source=readFileSync(new URL("FilterPanel.tsx",dir),"utf8");
  assert.doesNotMatch(source,/SectorAreaEditor|\.setArea\b/);
});

test("O recorte feito no mapa não adiciona controles, espaço ou regras ao painel de filtros",t=>{
  const {update,body,ui,click,groups,count,panel}=mount(t,[]);
  const layers=[input("Brasil",IBGE_ID,true)];
  for(const area of areas) {
    const selected={...controls,area,setArea(){assert.fail("O painel não deve alterar o recorte");}};
    const view={status:"ready",value:{...ready.value,analysis:area}};
    update(layers,view,true,{controls:selected});
    assert.equal(count(),"Filtros 1");
    assert.deepEqual(groups().map(text),["Brasil"]);
    assert.deepEqual(panel().props.filters.map(item=>item.index),[-1]);
    assert.match(body(),/Limpar filtros do IBGE/);
    assert.doesNotMatch(body(),indicators);
    assert.equal(selected.area,area);
  }
  click(ui.root.findByProps({className:"maono-filter-add-button"}));
  assert.match(body(),/Criar filtro/);
  assert.equal(count(),"Filtros 1");
  click(ui.root.findByProps({className:"maono-filter-add-button"}));
});

test("Limpar filtros do IBGE exige uma regra ou setores selecionados, mesmo quando há recorte espacial",t=>{
  const {update,body,ui,click,count}=mount(t,[]);
  const layers=[input("Brasil",IBGE_ID,true)];
  const reset=()=>ui.root.findAllByProps({className:"maono-reset-sectors"});
  let cleared=0;
  const clear=()=>{cleared++;};
  for(const area of areas) {
    const view={status:"ready",value:{...ready.value,analysis:area}};
    const selection={rules:[],area,clear,setArea(){assert.fail("A limpeza do recorte pertence ao mapa");}};
    for(const selectedIds of [undefined,[]]) {
      update(layers,view,true,{controls:{...selection,selectedIds}});
      assert.equal(count(),"Filtros 0");
      assert.match(body(),/Nenhum filtro configurado/);
      assert.doesNotMatch(body(),/Limpar filtros do IBGE/);
      assert.equal(reset().length,0);
    }
    const selectedIds=["310710905000001"];
    update(layers,view,true,{controls:{...selection,selectedIds}});
    assert.equal(count(),"Filtros 0");
    assert.match(body(),/Limpar filtros do IBGE/);
    assert.equal(reset().length,1);
    assert.equal(reset()[0].props.onClick,clear);
    click(reset()[0]);
    update([input("Brasil",IBGE_ID,false)],view,true,{controls:{...selection,selectedIds}});
    assert.doesNotMatch(body(),/Limpar filtros do IBGE/);
    assert.equal(reset().length,0);
  }
  assert.equal(cleared,areas.length);
});

test("O polígono do CSV fica no mapa e a única linha de atributo conserva o índice nativo",t=>{
  const polygon={
    id:"area-csv",type:"polygon",dataId:["csv"],layerId:["Pontos"],name:["Pontos"],
    enabled:true,fixedDomain:true,value:{type:"Feature",id:"desenho",properties:{filterId:"area-csv"},geometry},
  };
  const attribute=native("faixa","csv","Inteiro");
  const {ui,click,update,panel,groups,count,body}=mount(t,[polygon,attribute]);
  update([input("Pontos","csv",true)],{status:"idle"},false);
  assert.equal(count(),"Filtros 1");
  assert.deepEqual(groups().map(text),["Pontos"]);
  assert.deepEqual(panel().props.filters.map(f=>[f.id,f.index]),[["faixa",1]]);
  click(groups()[0]);
  const rows=ui.root.findAllByType(deps["./FilterRow.tsx"].default);
  assert.equal(rows.length,1);
  assert.equal(rows[0].props.filter.index,1);
  assert.match(body(),/Inteiro/);
  click(ui.root.findByProps({className:"maono-filter-row__open"}));
  assert.equal(ui.root.findByType(deps["./FilterDetailView.tsx"].default).props.filter.index,1);
  assert.deepEqual(snapshot.filters.map(f=>[f.type,f.enabled]),[["polygon",true],["range",true]]);
});

test("Consulta em somente leitura mantém o painel sem comandos de recorte",t=>{
  const {update,body}=mount(t);
  const edit=capabilities.editFilters;
  t.after(()=>{capabilities.editFilters=edit;});
  capabilities.editFilters=false;
  update([input("Brasil",IBGE_ID,true)]);
  assert.match(body(),/Somente leitura/);
  assert.doesNotMatch(body(),/Limpar filtros do IBGE|Adicionar Filtro/);
});

test("Uma única camada visível sustenta a base compartilhada e um filtro sincronizado",t=>{
  const {update,ui,click,groups,count,body}=mount(t,[native("sync",["other","csv"],["Valor","Inteiro"])]);
  const off=input("Brasil",IBGE_ID,false);
  const hidden=input("Cópia","csv",false);
  update([off,hidden,input("Pontos","csv",true),input("Outra","other",false)]);
  assert.equal(count(),"Filtros 1");
  click(groups()[0]);
  click(ui.root.findByProps({className:"maono-filter-row__open"}));
  assert.match(body(),/BasecsvPropriedadeInteiro/);
  assert.doesNotMatch(body(),/Baseother/);
  update([off,hidden]);
  assert.equal(count(),"Filtros 0");
  assert.match(body(),/Nenhuma camada visível/);
  assert.equal(ui.root.findByProps({className:"maono-filter-add-button"}).props.disabled,true);
});

test("Falhas, recorte vazio e município fora da UF continuam acessíveis sem o cartão",t=>{
  const {update,body,ui,click}=mount(t);
  const on=input("Brasil",IBGE_ID,true), off=input("Brasil",IBGE_ID,false);
  const empty={...ready,value:{...ready.value,summary:{count:0}}};
  const outside={...empty,value:{...empty.value,analysis:{mode:"territory",region:"3107109",categories:{uf:["ES"]}}}};
  const actions=[];
  const handlers={retry:()=>actions.push("retry"),reset:()=>actions.push("reset")};
  const button=label=>ui.root.findAllByType("button").find(b=>text(b)===label);
  update([],{status:"pending",stage:"drawing"},false);
  assert.doesNotMatch(body(),indicators);
  for(const [view,pattern] of [
    [{status:"interrupted"},/Tentar novamente/],
    [empty,/Nenhum setor atende/],
    [outside,/Nenhum município selecionado pertence às UFs/]]) {
    update([on],view,true,handlers);
    assert.match(body(),pattern);
    assert.doesNotMatch(body(),indicators);
    if(view.status==="interrupted") click(button("Tentar novamente"));
    if(view===empty) assert.doesNotMatch(body(),/UFs marcadas/);
    update([off],view);
    assert.doesNotMatch(body(),pattern);
  }
  update([],{status:"error",issue:"denied"},false,handlers);
  assert.match(body(),/Setores indisponíveis/);
  click(button("Fechar aviso"));
  assert.deepEqual(actions,["retry","reset"]);
});
