import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import { createRequire } from "node:module";
import { prepareTerritoryView } from "../src/pages/Kepler/components/maono-map-shell/project-restore-view.ts";
import * as ids from "../src/pages/Kepler/components/maono-map-shell/ibge-id.ts";
import * as catalog from "../src/pages/Kepler/components/maono-map-shell/maono-catalog.ts";
import * as national from "../src/pages/Kepler/components/maono-map-shell/national.ts";
import * as navigation from "../src/pages/Kepler/engine-adapter/map-navigation.ts";
import * as presentation from "../src/pages/Kepler/components/maono-map-shell/project-presentation.ts";
const id = ids.IBGE_ID;
const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const example = () => JSON.parse(read("./fixtures/maps/maono-ibge-52.json"));
function local(saved) {
  const { layers, splitMaps } = structuredClone(saved.config.config.visState);
  return { layers, layerOrder: layers.map(row => row.id), splitMaps,
    datasets: Object.fromEntries(saved.datasets.map(row => [row.data.id, row.data])) };
}

test("a camada volta à posição original sem tocar nas outras nem na câmera", () => {
  const saved = example();
  const p = saved.maono.labTilesPresentation;
  p.index = 0;
  p.layer.visualChannels.colorField = { name:"populacao", type:"integer" };
  const vis = local(saved), before = structuredClone(vis);
  const plan = prepareTerritoryView(saved,vis);
  assert.deepEqual(plan.order,[p.layer.id,"points"]);
  assert.deepEqual(plan.layer, p.layer);
  assert.equal(plan.visible,true);
  p.layer.config.visConfig.opacity = 0;
  p.tooltip.length = 0;
  assert.equal(plan.layer.config.visConfig.opacity,0.6);
  assert.equal(plan.tooltip.length,5);
  assert.deepEqual(vis,before);
  vis.datasets[id] = {};
  assert.ok(plan.matches(vis));
  vis.layerOrder[0] = "replacement";
  assert.ok(!plan.matches(vis));
});
for (const [name, change] of [
  ["outra tabela", v => v.datasets.other = {}],
  ["tabela ausente", v => delete v.datasets["golden-points"]],
  ["ordem divergente", v => v.layerOrder.reverse().push("unknown")],
  ["colisão de camada", (v,p) => v.layers[0].id = p.layer.id],
  ["camada duplicada", v => v.layers[0].config.dataId = id],
  ["vista adicional", v => v.splitMaps.push({ layers:{} })],
]) test("recusa montagem com " + name, () => {
  const saved = example();
  const vis = local(saved);
  change(vis,saved.maono.labTilesPresentation);
  const before=structuredClone(vis);
  assert.throws(() => prepareTerritoryView(saved,vis));
  assert.deepEqual(vis,before);
});

// Run the actual editor attachment against the installed Kepler layer,
// schema and action reducers. Simulate only arrival of a table and tiles.
const require = createRequire(import.meta.url);
const ts = require("typescript");
const source = read("../src/pages/Kepler/components/maono-map-shell/attach-territory.ts");
const { outputText } = ts.transpileModule(source,{compilerOptions:{
  target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,
}});
function mount(saved, count = 239) {
  const actions = require("@kepler.gl/actions");
  const { visStateUpdaters: up } = require("@kepler.gl/reducers");
  const camera = saved.config.config.mapState;
  const vis = local(saved);
  const map = { mapState:camera, visState:{...up.INITIAL_VIS_STATE,...vis,layerData:vis.layers.map(()=>({}))} };
  const listeners = new Set(), errors = [];
  let drawing, pending, ready = 0;
  const store = {
    getState:()=>({demo:{keplerGl:{map}}}),
    subscribe:fn=>{listeners.add(fn);return ()=>listeners.delete(fn);},
    dispatch({name,args}) {
      if(name==="updateVisData") {
        pending=args[0];
        assert.deepEqual(args[1],{autoCreateLayers:false,autoCreateTooltips:false,centerMap:false});
        return;
      }
      assert.notEqual(name,"updateMap");
      map.visState=up[name+"Updater"](map.visState,actions[name](...args));
      for(const fn of [...listeners]) fn();
    },
  };
  const imports = {
    "@deck.gl/core":{},
    "@kepler.gl/actions":new Proxy({wrapTo:(_,action)=>action},{
      get:(module,name)=>module[name] ?? ((...args)=>({name,args})),
    }),
    "@kepler.gl/constants":require("@kepler.gl/constants"),
    "@kepler.gl/schemas":require("@kepler.gl/schemas"),
    "./ibge-id":ids,"./project-restore-view":{prepareTerritoryView},"./project-presentation":presentation,
    "./MaonoVectorTileLayer":{connectSource:(_m,_v,_s,callback)=>{drawing=callback;}},
    "./territory-selection":{SelectionError:Error},
    "./maono-catalog":catalog,"./national":national,"../../engine-adapter/map-navigation":navigation,
  };
  const exports = {};
  compileFunction(outputText,["exports","require","window"])(exports,k=>imports[k],{setTimeout(){}});
  const owner=new AbortController();
  const value={analysis:{dataset:"setores"},summary:{count},metadata:{fields:[{name:"populacao",min:0,max:1624}]}};
  exports.attachTerritory(store,value,owner.signal,()=>ready++,err=>errors.push(err),
    ()=>assert.fail("remoção inesperada"),owner.signal,()=>{},saved);
  return {map,get ready(){return ready;}, errors, draw:()=>drawing(), abort:()=>owner.abort(),
    arrive(){
      const ds = {...pending.info, fields:pending.data.fields, metadata:pending.metadata};
      map.visState={...map.visState,datasets:{...map.visState.datasets,[id]:ds}};
      for(const fn of [...listeners]) fn();
    },
    snapshot:()=>exports.snapshotTerritory(store),
  };
}
for (const mode of ["dividido","oculto","vazio","sem pontos","duas vistas ocultas"]) {
  test("Kepler restaura IBGE " + mode,async()=>{
    const saved=example();
    const {visState:vis,mapState:camera}=saved.config.config;
    const p=saved.maono.labTilesPresentation;
    if(mode==="oculto")p.layer.config.isVisible=false;
    if(mode==="sem pontos"){
      saved.datasets=[];vis.layers=[];p.index=0;vis.interactionConfig.tooltip.fieldsToShow={};
    }
    if(mode==="dividido"||mode==="duas vistas ocultas"){
      vis.splitMaps=[{layers:{points:true}},{layers:{points:false}}];
      p.split=[mode==="dividido",false];
      camera.isSplit=true;
      camera.splitMapViewports=[{longitude:-37},{longitude:-37.2}];
    }
    const before=structuredClone(saved);
    const binding=mount(saved,mode==="vazio"?0:239);
    assert.equal(binding.ready,0);
    binding.arrive();
    await Promise.resolve();
    if(binding.errors.length)throw binding.errors[0];
    const state=binding.map.visState;
    assert.equal(state.layers.length,vis.layers.length+1);
    const layer=state.layers.find(l=>l.id===p.layer.id);
    assert.equal(layer.config.uniqueIdField,"cd_setor");
    assert.equal(layer.config.visConfig.opacity,0.6);
    assert.equal(layer.config.isVisible,p.layer.config.isVisible);
    assert.equal(state.layerOrder[p.index],p.layer.id);
    assert.deepEqual(state.interactionConfig.tooltip.config.fieldsToShow[id],p.tooltip);
    assert.deepEqual(state.splitMaps.map(view=>view.layers[p.layer.id]),p.split);
    assert.deepEqual(binding.map.mapState,before.config.config.mapState);
    assert.equal(binding.ready,["dividido","sem pontos"].includes(mode)?0:1);
    binding.draw();binding.draw();
    assert.equal(binding.ready,1);
    assert.deepEqual(saved,before);
    if(mode==="sem pontos")assert.deepEqual(binding.snapshot().maono.labTilesPresentation,p);
  });
}
test("cancelar antes da chegada tardia não cria camada",async()=>{
  const binding=mount(example());
  binding.abort();
  binding.arrive();
  await Promise.resolve();
  assert.equal(binding.ready,0);
  assert.equal(binding.map.visState.layers.length,1);
  assert.equal(binding.map.visState.datasets[id],undefined);
});
test("preserva a escala de contorno inativa e as entradas ausentes nas telas divididas",async()=>{
  for (const visible of [true,false]) {
    const saved=example();
    const {visState:vis,mapState:camera}=saved.config.config;
    saved.datasets=[];
    vis.layers=[];
    vis.interactionConfig.tooltip.fieldsToShow={};
    vis.splitMaps=[{layers:{}},{layers:{}}];
    camera.isSplit=true;
    const p=saved.maono.labTilesPresentation;
    p.index=0;
    p.split=[null,false];
    p.layer.config.isVisible=visible;
    const binding=mount(saved);
    binding.arrive();
    await Promise.resolve();
    if(binding.errors.length)throw binding.errors[0];
    assert.equal(binding.ready,1);
    const restored=binding.snapshot().maono.labTilesPresentation;
    assert.equal(restored.layer.visualChannels.strokeColorScale,"quantile");
    assert.deepEqual(restored,p);
  }
});
test("Kepler resolve o canal de cor pela coluna autorizada, mantendo estilo e ordem",async()=>{
  const saved=example();
  const p=saved.maono.labTilesPresentation;
  p.index=0;
  p.layer.visualChannels.colorField={name:"populacao",type:"integer"};
  p.layer.config.visConfig.opacity=0.42;
  const binding=mount(saved);
  binding.arrive();
  await Promise.resolve();
  if(binding.errors.length)throw binding.errors[0];
  const vis=binding.map.visState;
  const layer=vis.layers.find(l=>l.id===p.layer.id);
  assert.equal(layer.config.colorField.name,"populacao");
  assert.equal(layer.config.visConfig.opacity,0.42);
  assert.deepEqual(vis.layerOrder,[layer.id,"points"]);
});
test("troca de ordem durante a criação da tabela preserva o estado local e cancela a montagem",async()=>{
  const binding=mount(example());
  const local=binding.map.visState.datasets["golden-points"];
  binding.map.visState.layerOrder=["different"];
  binding.arrive();
  await Promise.resolve();
  assert.equal(binding.errors.length,1);
  assert.equal(binding.map.visState.datasets["golden-points"],local);
  assert.equal(binding.map.visState.datasets[id],undefined);
  assert.equal(binding.map.visState.layers.length,1);
  assert.equal(binding.ready,0);
});
