import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import React from 'react';
import renderer from 'react-test-renderer';
import ts from 'typescript';
import { IBGE_PILOT as entry } from './fixtures/ibge-pilot.mjs';
import { encodeReference } from '../src/pages/Kepler/components/maono-map-shell/project-reference.ts';
import { prepareTerritory } from '../src/pages/Kepler/components/maono-map-shell/territory-selection.ts';
import { sectorRule } from '../src/pages/Kepler/components/maono-map-shell/sector-filters.ts';

const folder = new URL('../src/pages/Kepler/components/maono-map-shell/', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(new URL('useTerritorySelection.ts', folder), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const modules = { react: React, './national.ts': await import(new URL('national.ts', folder)) };
for (const file of ['territory-selection','sector-filters','sector-area','territory-filters','project-selection','bind-readings']) {
  modules['./'+file] = await import(new URL(file+'.ts',folder));
}
const { revision } = entry;
const scope = { status:'ready', slug:'map', generation:'one', canFilter:true };
const area = { mode:'territory' };
const bounds = [-37.4,-11.2,-37,-10.8];
const metadata = {
  dataset:'setores',revision,bounds,minzoom:0,maxzoom:18,spatial_rule:'intersects',source_layer:'setores',
  source:{organization:'IBGE',year:2022,catalog:'https://www.ibge.gov.br/estatisticas/sociais/trabalho/22827-censo-demografico-2022.html?edicao=41852&t=resultados'},
  categories:{situacao:['Urbana','Rural','Sem informação']},state_ttl_seconds:3600,notice:'Setores inteiros',
  regions:[{name:'Aracaju',code:'2800308',bounds},{name:'São Cristóvão',code:'2806701',bounds}],
  fields:[['populacao','pessoas'],['domicilios','domicílios'],['area_km2','km²'],['densidade','pessoas/km²']]
    .map(([name,unit])=>({name,unit,label:name,min:0,max:1624,type:'number'})),
};
const data = { metadata, rules:[], area };
const ids = ['280030805000001','280030805000002'];

// Mount the actual hook, transport validation and confirmation logic. Keep the
// HTTP and drawing barriers deterministic so the test can interleave edits.
function editor(t, saved, options={}) {
  let current, draw, removed, state_id, denied = options.denied;
  const visits=[], attachments=[];
  const bodies = [];
  const headers = {'Cache-Control':'no-store','X-Dataset-Revision':revision};
  t.mock.method(globalThis,'fetch',async (path,init)=>{
    const key = path.split('?')[0].split('/').at(-1);
    visits.push(key);
    if (denied) return Response.json({},{status:403});
    if (key==='states') {
      bodies.push(JSON.parse(init.body));
      state_id=String(bodies.length).padStart(32,'0');
    }
    const count = options.empty ? 0 : bodies.at(-1)?.selected_ids?.length || (bodies.at(-1)?.filters ? 239 : 1363);
    const value = {
      catalog:{ok:true,datasets:[entry]}, metadata,
      states:{revision,state_id,expires_at:new Date(Date.now()+60000).toISOString()},
      summary:{revision,state_id,count,populacao:count?698369:null,domicilios:count?310723:null,area_km2:count?600:null,densidade:count?1163.9483:null,
        area_rule:'total',missing:{populacao:0}},
      tilejson:{revision,state_id,name:'setores',attribution:'IBGE · Censo 2022',scheme:'xyz',tilejson:'3.0.0',
        bounds,minzoom:0,maxzoom:18,tiles:['/api/projects/map/lab-tiles/tiles/setores/{z}/{x}/{y}.mvt?revision='+revision+'&state_id='+state_id]},
    }[key];
    return Response.json(value,{headers,status:key==='states'?201:200});
  });
  const stubs = {
    ...modules,
    'react-redux':{useStore:()=>({})},
    './attach-territory':{snapshotTerritory(){return {editedStyle:1};},attachTerritory(_store,_value,_owner,ready,_fail,onRemove,_query,_viewport,original){
      attachments.push(original);
      draw=ready;
      removed=onRemove;
      return {mount:'local', suspend(){}, replace(_next,_signal,done){draw=done;}};
    }},
  };
  const exports={};
  const document=new EventTarget();
  compileFunction(outputText,['exports','require','window','document'])(exports,k=>stubs[k],globalThis,document);
  function Host({context,slug}){
    current=exports.useTerritorySelection(context,slug,saved);
    return null;
  }
  const ui=renderer.create(React.createElement(Host,{context:scope,slug:'map'}));
  t.after(()=>ui.unmount());
  return {
    get live(){return current;}, bodies, visits, attachments,
    async settle(){await new Promise(resolve=>setImmediate(resolve));},
    get draw(){return draw;},
    revoke(){denied=true;},
    remove(explicit){removed(explicit);},
    hidden(value){
      document.hidden=value;
      document.visibilityState=value?'hidden':'visible';
      document.dispatchEvent(new Event('visibilitychange'));
    },
    context(context,slug){ui.update(React.createElement(Host,{context,slug}));},
  };
}

function saved(options={}) {
  const rules=[
    sectorRule(metadata,'cd_mun',['2806701'],false),
    sectorRule(metadata,'populacao',[500,600]),
    sectorRule(metadata,'situacao',['Rural'],false),
  ];
  return {maono:{...encodeReference({...data,rules,...options}),labTilesPresentation:{version:1}},
    config:{latitude:-10.99},datasets:[]};
}

test('reabre pela autorização nova, preservando o vínculo, a ordem e as regras suspensas',async t=>{
  const original=saved();
  const before=structuredClone(original);
  const app=editor(t,original);
  await app.settle();
  assert.deepEqual(app.visits,['catalog','metadata','states','summary','tilejson']);
  assert.equal(app.live.restored,null);
  assert.equal(app.live.project.status,'pending');
  assert.equal(app.attachments[0],original);
  app.draw();
  assert.equal(app.live.project.status,'ready');
  assert.equal(app.live.readProject().savedConfig,original);
  assert.equal(app.live.restored.savedConfig,original);
  assert.equal(app.live.restored.key,app.live.project.key);
  assert.deepEqual(app.live.controls.rules.map(r=>[r.fieldName,r.value,r.enabled]),[
    ['cd_mun',['2806701'],false],['populacao',[500,600],true],['situacao',['Rural'],false],
  ]);
  assert.deepEqual(app.bodies,[{dataset:'setores',revision,mode:'territory',filters:{populacao:{min:500,max:600}}}]);
  const first=app.live.restored;
  app.live.controls.change(-6,['2800308']);
  assert.equal(app.live.restored,first);
  assert.notEqual(app.live.project.key,first.key);
  assert.equal(app.live.project.savedConfig,original);
  app.live.remove();
  assert.equal(app.live.project.status,'removed');
  assert.equal(app.live.project.savedConfig,original);
  assert.equal(app.live.restored,null);
  app.hidden(true);app.hidden(false);await app.settle();
  assert.equal(app.bodies.length,1);
  assert.deepEqual(original,before);
});

test('ocultar elimina a montagem; o retorno exige nova autorização e retém edições sem marcar limpo',async t=>{
  const original=saved();
  const app=editor(t,original);
  await app.settle();app.draw();
  app.live.controls.change(-6,['2800308']);
  const key=app.live.project.key;
  app.hidden(true);
  assert.equal(app.live.controls,null);
  assert.equal(app.live.readings,null);
  assert.equal(app.live.restored,null);
  app.hidden(false);await app.settle();
  assert.deepEqual(app.attachments[1],{editedStyle:1});
  assert.equal(app.visits.filter(k=>k==='catalog').length,2);
  app.draw();
  assert.equal(app.live.restored,null);
  assert.equal(app.live.project.key,key);
  assert.equal(app.live.project.savedConfig,original);
  assert.deepEqual(app.live.controls.rules[0].value,['2800308']);
});

test('perda de acesso na volta à aba não permite apagar a referência indisponível',async t=>{
  const original=saved();
  const app=editor(t,original);
  await app.settle();app.draw();
  app.hidden(true);app.revoke();app.hidden(false);await app.settle();
  assert.equal(app.live.view.issue,'denied');
  assert.equal(app.live.project.status,'unavailable');
  assert.equal(app.live.controls,null);
  app.live.remove();
  assert.equal(app.live.project.status,'unavailable');
  assert.equal(app.bodies.length,1);
});

test('consulta vazia reabre com o polígono e os códigos exatos sem ampliar a consulta',async t=>{
  const area={mode:'drawn',geometry:{type:'Polygon',coordinates:[[[-37.3,-11.1],[-37.2,-11.1],[-37.2,-11],[-37.3,-11.1]]]}};
  const original=saved({area,selectedIds:ids});
  const app=editor(t,original,{empty:true});
  await app.settle();app.draw();
  assert.equal(app.live.view.value.summary.count,0);
  assert.deepEqual(app.live.controls.area,area);
  assert.deepEqual(app.live.controls.selectedIds,ids);
  assert.deepEqual(app.bodies[0].selected_ids,ids);
  assert.deepEqual(app.bodies[0].geometry,area.geometry);
});

for(const [name,edit] of [
  ['revisão indisponível',d=>d.maono.labTiles.datasets[0].analysis.revision='outra'],
  ['referência ausente',d=>delete d.maono.labTiles],
  ['predicado incompatível',d=>d.maono.labTiles.datasets[0].analysis.filters.populacao.max_exclusive=true],
])test(name+' bloqueia a criação e mantém o arquivo',async t=>{
  const original=saved();edit(original);
  const before=structuredClone(original);
  const app=editor(t,original);await app.settle();
  assert.deepEqual(app.visits,['catalog','metadata']);
  assert.equal(app.live.project.status,'unavailable');
  assert.equal(app.live.controls,null);
  assert.equal(app.live.restored,null);
  app.live.remove();
  assert.equal(app.live.project.status,'unavailable');
  assert.deepEqual(original,before);
});

test('filtros salvos exigem autorização mesmo quando suspensos',async t=>{
  editor(t,undefined);
  const maono=encodeReference({...data,rules:[sectorRule(metadata,'cd_mun',['2800308'],false)]});
  await assert.rejects(prepareTerritory({...scope,canFilter:false},null,new AbortController().signal,()=>{},
    undefined,[],area,undefined,{maono}),{issue:'denied'});
});
