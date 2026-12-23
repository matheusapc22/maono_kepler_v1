import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import React from "react";
import renderer from "react-test-renderer";
import ts from "typescript";
import { IBGE_PILOT as entry } from "./fixtures/ibge-pilot.mjs";
import { blocksProjectSave, composeProject } from "../src/pages/Kepler/components/maono-map-shell/project-composition.ts";
import { encodeReference, decodeReference } from "../src/pages/Kepler/components/maono-map-shell/project-reference.ts";
import { SECTOR_BREAKS } from "../src/pages/Kepler/components/maono-map-shell/sector-breaks.ts";
import { sectorRule, activeRules } from "../src/pages/Kepler/components/maono-map-shell/sector-filters.ts";
import { compileSelection, units } from "../src/pages/Kepler/components/maono-map-shell/territory-filters.ts";
import { IBGE_ID as id } from "../src/pages/Kepler/components/maono-map-shell/ibge-id.ts";

const require = createRequire(import.meta.url);
const actions = require("@kepler.gl/actions");
const { visStateUpdaters: up } = require("@kepler.gl/reducers");
const root = new URL("../src/pages/Kepler/components/maono-map-shell/", import.meta.url);
const real = {"./national.ts": await import(new URL("national.ts", root))};
for (const name of ["ibge-id", "project-restore-view", "project-presentation", "territory-selection",
  "sector-filters", "sector-area", "territory-filters", "project-selection", "bind-readings", "national", "maono-catalog"]) {
  real["./"+name] = await import(new URL(name+".ts", root));
}
const metadata = {
  dataset: "setores", revision: entry.revision, minzoom: 0, maxzoom: 18, bounds: [-37.4,-11.2,-37,-10.8],
  categories: {situacao:["Urbana","Rural","Sem informação"]},
  regions: [{name:"Aracaju",code:"2800308"},{name:"São Cristóvão",code:"2806701"}],
  fields: Object.entries(SECTOR_BREAKS).map(([name,{min,max}])=>({name,min,max,unit:units[name],type:"number"})),
};
const area = {mode:"territory"};
const scope = {status:"ready",slug:"map",generation:"one",canFilter:true};
const localFilter = {id:"local-only",dataId:["golden-points"],name:["valor"],value:[1,2]};
const settle = () => new Promise(resolve=>setImmediate(resolve));
const scripts = {};
for (const name of ["useTerritorySelection","attach-territory"]) {
  const {outputText} = ts.transpileModule(readFileSync(new URL(name+".ts",root),"utf8"),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  });
  scripts[name] = compileFunction(outputText,["exports","require","window","document"]);
}

// Exercise the React hook, attachment subscription, Kepler actions/reducers and
// project composition together. Only table arrival, drawing and HTTP are staged.
async function editor(t) {
  const saved = JSON.parse(readFileSync(new URL("./fixtures/maps/maono-ibge-52.json",import.meta.url)));
  const rules = [sectorRule(metadata,"cd_mun",["2800308"],false),sectorRule(metadata,"populacao",[500,600])];
  Object.assign(saved.maono,encodeReference({metadata,rules,area}),{other:{visible:true}});
  const before = structuredClone(saved);
  const local = structuredClone(saved.config.config.visState.layers[0]);
  const points = saved.datasets[0].data;
  const map = {mapState:{...saved.config.config.mapState,width:1200,height:650}, visState:{
    ...up.INITIAL_VIS_STATE, datasets:{[points.id]:points}, layers:[local], layerOrder:[local.id],
    layerData:[{}], filters:[localFilter],
  }};
  const listeners = new Set(), mounts = [], arrivals = [];
  const notify = () => { for (const fn of [...listeners]) fn(); };
  const store = {
    getState:()=>({demo:{keplerGl:{map}}}),
    subscribe(fn){listeners.add(fn);return ()=>listeners.delete(fn);},
    dispatch({name,args}) {
      if(name==="updateVisData"){
        const [table,opts]=args;
        arrivals.push(()=>{
          const ds={...table.info,fields:table.data.fields,metadata:table.metadata};
          map.visState={...map.visState,datasets:{...map.visState.datasets,[id]:ds}};
          if(opts.autoCreateLayers) {
            const layer={id:"new-"+mounts.length,type:"vectorTile",config:{dataId:id,isVisible:true,color:[34,173,164]},
              isLayerHovered:()=>false};
            map.visState={...map.visState,layers:[local,layer],layerOrder:[local.id,layer.id],layerData:[{},{}]};
          }
          notify();
        });
      } else if(name==="updateMap") map.mapState={...map.mapState,...args[0]};
      else {
        map.visState=up[name+"Updater"](map.visState,actions[name](...args));
        notify();
      }
    },
  };
  const doc=new EventTarget();
  doc.querySelector=()=>null;
  const imports={
    ...real, react:React, "react-redux":{useStore:()=>store},
    "@deck.gl/core":require("@deck.gl/core"),
    "@kepler.gl/constants":require("@kepler.gl/constants"),
    "@kepler.gl/schemas":require("@kepler.gl/schemas"),
    "@kepler.gl/actions":new Proxy({wrapTo:(_,action)=>action},{
      get:(module,name)=>module[name] ?? ((...args)=>({name,args})),
    }),
    "./MaonoVectorTileLayer":{connectSource:(mount,value,query,draw,fail,blank)=>mounts.push({mount,value,query,draw,fail,blank})},
    "./territory-selection":{...real["./territory-selection"],
      async prepareTerritory(_scope,e,_signal,_stage,_renewal,_rules,_area,_ids,reopen) {
        const restored=reopen && decodeReference(reopen.maono,metadata);
        const analysis=compileSelection(metadata,activeRules(restored?.rules??[]),area).analysis;
        return {entry:e??entry,metadata,analysis,restored,expiresAt:Date.now()+60000,summary:{count:analysis.filters?239:1363}};
      }},
  };
  const attach={}, hooks={};
  const browser={setTimeout:(fn,ms)=>setTimeout(fn,ms).unref(),clearTimeout};
  scripts["attach-territory"](attach,k=>imports[k],browser,doc);
  imports["./attach-territory"]=attach;
  scripts.useTerritorySelection(hooks,k=>imports[k],browser,doc);
  let live;
  function Host(){live=hooks.useTerritorySelection(scope,scope.slug,saved);return null;}
  const ui=renderer.create(React.createElement(Host));
  t.after(()=>{ui.unmount();assert.deepEqual(saved,before);});
  await settle();
  arrivals.shift()();
  mounts[0].draw();
  assert.equal(live.project.status,"ready");
  assert.equal(live.view.value.summary.count,239);
  return {map, mounts, saved, points, local, get live(){return live;},
    arrive:()=>arrivals.shift()(),
    remove:()=>store.dispatch({name:"removeLayer",args:[saved.maono.labTilesPresentation.layer.id]}),
    visible(value){doc.hidden=!value;doc.visibilityState=value?"visible":"hidden";doc.dispatchEvent(new Event("visibilitychange"));},
    serialized() {
      return composeProject(map,live.readProject(),saved.maono,({visState:v})=>({
        datasets:Object.values(v.datasets).map(data=>({data})),
        config:{visState:{layers:structuredClone(v.layers.map(({id,type,config})=>({id,type,config}))),
          filters:structuredClone(v.filters)}},
      }));
    },
  };
}

function removed(app) {
  assert.equal(app.live.project.status,"removed");
  assert.equal(app.live.project.savedConfig,app.saved);
  assert.equal(app.live.controls,null);
  assert.equal(app.live.readings,null);
  assert.equal(app.live.restored,null);
  assert.equal(app.live.mounted,false);
  assert.equal(app.live.blank,false);
  assert.deepEqual(app.map.visState.layerOrder,[app.local.id]);
  assert.equal(app.map.visState.datasets[id],undefined);
  assert.equal(app.map.visState.datasets[app.points.id],app.points);
  assert.equal(app.map.visState.filters[0],localFilter);
  assert.equal(app.map.visState.interactionConfig.tooltip.config.fieldsToShow[id],undefined);
  assert.ok(!blocksProjectSave(app.map,app.live.project,app.saved.maono,true));
  const clean=app.serialized();
  assert.deepEqual(clean.maono,{other:{visible:true}});
  assert.deepEqual(clean.config.visState.filters,[localFilter]);
  assert.deepEqual(clean.datasets,[{data:app.points}]);
}

for (const menu of ["Camadas","Dados Maõno"]) test("Extra 1.5 • remover via "+menu+" e reinserir sem recuperar filtros ou estilo antigos",async t=>{
  const app=await editor(t);
  const old=app.mounts[0], controls=app.live.controls;
  old.blank(true);
  if(menu==="Camadas") app.remove(); else app.live.remove();
  removed(app);
  assert.ok(old.query.aborted);
  await app.live.add(entry);
  assert.equal(app.live.project.status,"pending");
  assert.ok(blocksProjectSave(app.map,app.live.project,app.saved.maono,true));
  assert.equal(app.live.reopening,false);
  app.arrive();
  const next=app.mounts[1];
  next.draw();
  old.draw();
  old.blank(true);
  controls.clear();
  assert.ok(!app.live.blank);
  assert.notEqual(next.mount,old.mount);
  assert.equal(app.live.view.value.summary.count,1363);
  assert.deepEqual(app.live.controls.rules,[]);
  assert.equal(app.live.restored,null);
  const fresh=app.serialized();
  assert.equal(fresh.maono.labTilesPanel,undefined);
  assert.deepEqual(fresh.maono.labTiles.datasets[0].analysis,{dataset:"setores",revision:entry.revision,mode:"territory"});
  assert.deepEqual(fresh.maono.other,{visible:true});
  assert.equal(fresh.maono.labTilesPresentation.layer.id,"new-2");
  assert.deepEqual(fresh.maono.labTilesPresentation.layer.config.color,[34,173,164]);
  assert.deepEqual(fresh.config.visState.filters,[localFilter]);
});

for (const cause of ["cancelar","ocultar a aba","falhar no desenho"]) test("Extra 1.5 • "+cause+" durante a reinserção mantém a remoção explícita",async t=>{
  const app=await editor(t);
  app.remove();
  await app.live.add(entry);
  const candidate=app.mounts[1];
  if(cause==="cancelar") app.live.cancel();
  if(cause==="ocultar a aba") {app.visible(false);app.visible(true);}
  if(cause==="falhar no desenho") candidate.fail(new Error("tile"));
  assert.ok(candidate.query.aborted);
  app.arrive();
  candidate.draw();
  await settle();
  removed(app);
  assert.equal(app.mounts.length,2);
  await app.live.add(entry);
  app.arrive();
  app.mounts.at(-1).draw();
  assert.equal(app.live.view.value.summary.count,1363);
  assert.equal(app.live.project.status,"ready");
});

test("Extra 1.5 • perder a tabela sem excluir a camada não autoriza apagar o vínculo salvo",async t=>{
  const app=await editor(t);
  delete app.map.visState.datasets[id];
  app.remove();
  assert.equal(app.live.project.status,"unavailable");
  assert.ok(blocksProjectSave(app.map,app.live.project,app.saved.maono,true));
  assert.throws(()=>app.serialized());
});
