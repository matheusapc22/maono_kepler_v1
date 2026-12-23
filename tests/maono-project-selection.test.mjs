import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import React from 'react';
import renderer from 'react-test-renderer';
import ts from 'typescript';
import { IBGE_PILOT as entry } from './fixtures/ibge-pilot.mjs';
import { decodeReference, encodeReference, referenceKey } from '../src/pages/Kepler/components/maono-map-shell/project-reference.ts';
import { prepareTerritory } from '../src/pages/Kepler/components/maono-map-shell/territory-selection.ts';
import { confirmedProject } from '../src/pages/Kepler/components/maono-map-shell/project-selection.ts';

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

test('códigos explícitos são copiados, ordenados, preservados e distintos de resultados',()=>{
  const input = { ...data, selectedIds:ids.toReversed() };
  const saved = encodeReference(input);
  assert.deepEqual(saved.labTiles.datasets[0].analysis.selected_ids, ids);
  assert.deepEqual(input.selectedIds, ids.toReversed());
  assert.equal(referenceKey(input), referenceKey({...data,selectedIds:ids}));
  assert.notEqual(referenceKey(input), referenceKey(data));
  assert.deepEqual(decodeReference(saved,metadata).selectedIds, ids);
  assert.deepEqual(decodeReference(encodeReference({...data,selectedIds:[]}),metadata).selectedIds, []);
  assert.equal('selected_ids' in encodeReference(data).labTiles.datasets[0].analysis,false);
});

test('códigos inválidos, repetidos ou acima do limite bloqueiam o arquivo inteiro',()=>{
  const max = Array.from({length:2000},(_,i)=>String(i).padStart(15,'0'));
  assert.equal(decodeReference(encodeReference({...data,selectedIds:max}),metadata).selectedIds.length,2000);
  for (const list of [ids[0], [1], ['28003080500000'], ['٢٨٠٠٣٠٨٠٥٠٠٠٠٠١'], [ids[0],ids[0]], [...max,ids[1]], null]) {
    assert.throws(()=>encodeReference({...data,selectedIds:list}));
    const saved=encodeReference(data);
    saved.labTiles.datasets[0].analysis.selected_ids=list;
    assert.equal(decodeReference(saved,metadata).status,'unavailable');
  }
});

test('uma confirmação com consulta diferente ou sem proprietário é recusada',()=>{
  const analysis=encodeReference(data).labTiles.datasets[0].analysis;
  assert.throws(()=>confirmedProject(data,'',analysis));
  assert.throws(()=>confirmedProject({...data,selectedIds:ids},'mount',analysis));
  assert.throws(()=>confirmedProject(data,'mount',{...analysis,region:'2800308'}));
});

// Mount the actual hook, transport validation and confirmation logic. Keep the
// HTTP and drawing barriers deterministic so the test can interleave edits.
function editor(t) {
  let current, draw, removed, state_id, denied = false;
  const bodies = [];
  const headers = {'Cache-Control':'no-store','X-Dataset-Revision':revision};
  t.mock.method(globalThis,'fetch',async (path,init)=>{
    const key = path.split('?')[0].split('/').at(-1);
    if (denied) return Response.json({},{status:403});
    if (key==='states') {
      bodies.push(JSON.parse(init.body));
      state_id=String(bodies.length).padStart(32,'0');
    }
    const count = bodies.at(-1)?.selected_ids?.length || (bodies.at(-1)?.filters ? 239 : 1363);
    const value = {
      catalog:{ok:true,datasets:[entry]}, metadata,
      states:{revision,state_id,expires_at:new Date(Date.now()+60000).toISOString()},
      summary:{revision,state_id,count,populacao:698369,domicilios:310723,area_km2:600,densidade:1163.9483,
        area_rule:'total',missing:{populacao:0}},
      tilejson:{revision,state_id,name:'setores',attribution:'IBGE · Censo 2022',scheme:'xyz',tilejson:'3.0.0',
        bounds,minzoom:0,maxzoom:18,tiles:['/api/projects/map/lab-tiles/tiles/setores/{z}/{x}/{y}.mvt?revision='+revision+'&state_id='+state_id]},
    }[key];
    return Response.json(value,{headers,status:key==='states'?201:200});
  });
  const stubs = {
    ...modules,
    'react-redux':{useStore:()=>({})},
    './attach-territory':{attachTerritory(_store,_value,_owner,ready,_fail,onRemove){
      draw=ready;
      removed=onRemove;
      return {mount:'local', suspend(){}, replace(_next,_signal,done){draw=done;}};
    }},
  };
  const exports={};
  const document=new EventTarget();
  compileFunction(outputText,['exports','require','window','document'])(exports,k=>stubs[k],globalThis,document);
  function Host({context,slug}){
    current=exports.useTerritorySelection(context,slug);
    return null;
  }
  const ui=renderer.create(React.createElement(Host,{context:scope,slug:'map'}));
  t.after(()=>ui.unmount());
  return {
    get live(){ return current; }, bodies,
    async add(){await current.add(entry);assert.equal(current.project.status,'pending');draw();},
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

test('o desenho é a barreira de confirmação e editar município suspenso dispensa nova consulta',async t=>{
  const app=editor(t);
  const read=app.live.readProject;
  assert.equal(read().status,'absent');
  await app.add();
  const initial=read();
  assert.equal(initial.status,'ready');
  assert.doesNotMatch(JSON.stringify(initial.input),/state_id|catalog|source_layer|state_ttl|mount|tiles|expires_at/);
  const pop=app.live.controls.create('populacao');
  const mun=app.live.controls.create('cd_mun');
  app.live.controls.toggle(mun,false);
  app.live.controls.change(pop,[500,600]);
  assert.equal(read().status,'pending');
  app.live.controls.change(mun,['2800308']);
  await app.settle();
  assert.equal(read().status,'pending');
  assert.equal(app.bodies.at(-1).region,undefined);
  app.draw();
  const old=read();
  assert.equal(old.status,'ready');
  assert.deepEqual(old.input.rules[1].value,['2800308']);
  app.live.controls.change(mun,['2806701']);
  assert.equal(app.bodies.length,2);
  assert.notEqual(old.key,read().key);
  assert.deepEqual(old.input.rules[1].value,['2800308']);
  assert.deepEqual(read().input.rules[1].value,['2806701']);
  assert.deepEqual(read(),app.live.project);
  assert.equal(initial.input.rules.length,0);
});

test('renovar mantém a chave, e confirmação obsoleta não autoriza uma composição incompleta',async t=>{
  const app=editor(t);
  await app.add();
  const key=app.live.project.key;
  const stale=app.draw;
  app.live.retry();
  stale();
  assert.deepEqual(app.live.project,{status:'pending',key});
  await app.settle();
  app.draw();
  assert.equal(app.live.project.key,key);
  assert.equal(app.live.project.status,'ready');
  app.revoke();
  app.live.retry();
  await app.settle();
  assert.deepEqual(app.live.project,{status:'unavailable',key});
  assert.equal(app.live.mounted,false);
  app.live.reset();
  assert.equal(app.live.project.status,'unavailable');
});

test('perder a base e mudar a autorização não equivale a removê-la; outro projeto começa independente',async t=>{
  const app=editor(t);
  await app.add();
  app.remove(false);
  assert.equal(app.live.project.status,'unavailable');
  app.context(null,'map');
  app.context({...scope,generation:'other'},'map');
  assert.equal(app.live.project.status,'unavailable');
  app.context({...scope,slug:'next',generation:'next'},'next');
  assert.deepEqual(app.live.project,{status:'absent'});
});

test('remoção explícita no catálogo ou pelo painel de camadas é independente de falhas',async t=>{
  const app=editor(t);
  await app.add();
  app.live.remove();
  assert.deepEqual(app.live.project,{status:'removed'});
  await app.add();
  app.remove(true);
  assert.deepEqual(app.live.project,{status:'removed'});
});

test('trocar um projeto por um rascunho descarta a montagem sem bloquear o novo mapa',async t=>{
  const app=editor(t);
  await app.add();
  app.context(null,undefined);
  assert.deepEqual(app.live.project,{status:'absent'});
  assert.equal(app.live.mounted,false);
});

test('ocultar libera os dados e exige remoção explícita antes de salvar somente o mapa local',async t=>{
  const app=editor(t);
  await app.add();
  app.hidden(true);
  assert.equal(app.live.project.status,'unavailable');
  assert.equal(app.live.readings,null);
  assert.equal(app.live.controls,null);
  assert.equal(app.live.mounted,false);
  app.hidden(false);
  assert.equal(app.bodies.length,1);
  assert.equal(app.live.project.status,'unavailable');
  app.live.remove();
  assert.deepEqual(app.live.project,{status:'removed'});
});

test('aplica códigos somente com permissão, preserva a lista na renovação e limpa a restrição',async t=>{
  const app=editor(t);
  await assert.rejects(prepareTerritory({...scope,canFilter:false},entry,new AbortController().signal,()=>{},
    undefined,[],area,ids),{issue:'denied'});
  assert.equal(app.bodies.length,0);
  await app.add();
  assert.equal(app.live.controls.setSelectedIds(['incorreto']),false);
  assert.equal(app.live.controls.setSelectedIds(ids.toReversed()),true);
  await app.settle();
  app.draw();
  assert.deepEqual(app.bodies.at(-1).selected_ids,ids);
  assert.deepEqual(app.live.project.input.selectedIds,ids);
  const key=app.live.project.key;
  app.live.retry();
  await app.settle();
  app.draw();
  assert.equal(app.live.project.key,key);
  app.live.controls.clear();
  await app.settle();
  app.draw();
  assert.deepEqual(app.bodies.at(-1).selected_ids,[]);
  assert.equal(app.live.view.value.summary.count,1363);
});
