import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import React from 'react';
import renderer from 'react-test-renderer';
import ts from 'typescript';
import { IBGE_PILOT as entry } from './fixtures/ibge-pilot.mjs';
import { encodeReference } from '../src/pages/Kepler/components/maono-map-shell/project-reference.ts';
import { SelectionError, selectionScope } from '../src/pages/Kepler/components/maono-map-shell/territory-selection.ts';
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
const controller = () => new AbortController().signal;

// Mount the actual hook, transport validation and confirmation logic. Keep the
// HTTP and drawing barriers deterministic so the test can interleave edits.
function editor(t, saved, options={}) {
  let current, draw, fail, state_id, denied = options.denied;
  const visits=[], attachments=[], mounts=[], queries=[];
  const bodies = [];
  const headers = {'Cache-Control':'no-store','X-Dataset-Revision':revision};
  t.mock.method(globalThis,'fetch',async (path,init)=>{
    const key = path.split('?')[0].split('/').at(-1);
    visits.push(key);
    assert.equal(init.cache,'no-store');
    if (denied) return Response.json({},{status:403});
    const status=await options.status?.(key,init,bodies.length);
    if(status)return Response.json({},{status});
    if (key==='states') {
      bodies.push(JSON.parse(init.body));
      state_id=String(bodies.length).padStart(32,'0');
    }
    const count = options.empty ? 0 : bodies.at(-1)?.selected_ids?.length || (bodies.at(-1)?.filters ? 239 : 1363);
    const value = {
      histogram:{revision,state_id,field:'populacao',contextual:true,ignored_filter:'populacao',
        interval_rule:'[min,max), com máximo final inclusivo',null_count:0,selected_range:{min:500,max:600},
        bins:[{min:550,max:550,count:239,selected:true}]},
      catalog:{ok:true,datasets:[entry]}, metadata,
      states:{revision,state_id,expires_at:options.ttl?.(key,bodies.length)??new Date(Date.now()+60000).toISOString()},
      summary:{revision,state_id,count,populacao:count?698369:null,domicilios:count?310723:null,area_km2:count?600:null,densidade:count?1163.9483:null,
        area_rule:'total',missing:{populacao:0}},
      tilejson:{revision,state_id,name:'setores',attribution:'IBGE · Censo 2022',scheme:'xyz',tilejson:'3.0.0',
        bounds,minzoom:0,maxzoom:18,tiles:[path.split('tilejson')[0]+'tiles/setores/{z}/{x}/{y}.mvt?revision='+revision+'&state_id='+state_id]},
    }[key];
    return Response.json(value,{headers,status:key==='states'?201:200});
  });
  const stubs = {
    ...modules,
    'react-redux':{useStore:()=>({})},
    './attach-territory':{snapshotTerritory(){return {editedStyle:1};},attachTerritory(_store,_value,_owner,ready,_fail,onRemove,_query,_viewport,original){
      attachments.push(original);
      draw=ready;
      mounts.push(_owner);queries.push(_query);fail=_fail;
      return {mount:'local-'+mounts.length, suspend(){}, replace(_next,_signal,done,error){draw=done; fail=error; queries.push(_signal);}};
    }},
  };
  const exports={};
  const document=new EventTarget();
  compileFunction(outputText,['exports','require','window','document'])(exports,k=>stubs[k],globalThis,document);
  function Host({context,slug,file=saved}){
    current=exports.useTerritorySelection(context,slug,file);
    return null;
  }
  const ui=renderer.create(React.createElement(Host,{context:scope,slug:'map'}));
  t.after(()=>ui.unmount());
  return {
    get live(){return current;}, bodies, visits, attachments,
    async settle(){await new Promise(resolve=>setImmediate(resolve));},
    get draw(){return draw;},
    get fail(){return fail;}, mounts, queries,
    revoke(value=true){denied=value;},
    hidden(value){
      document.hidden=value;
      document.visibilityState=value?'hidden':'visible';
      document.dispatchEvent(new Event('visibilitychange'));
    },
    context(context,slug=scope.slug,file=saved){ui.update(React.createElement(Host,{context,slug,file}));},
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

test('a organização do recibo tem que coincidir com a organização do editor',()=>{
  const context={allowed:true,mode:'editor',capabilities:{importData:true,createLayer:true},
    version:2,project:{id:9,slug:'map',configRevision:2},organization:{id:21}};
  const load={slug:'map',projectId:9,revision:2,organizationId:21};
  assert.ok(selectionScope(scope,context,load,'/projects/map/edit'));
  for(const id of [undefined,22])assert.equal(selectionScope(scope,{...context,organization:{id}},load,'/projects/map/edit'),null);
});

for(const [status,issue] of [[401,'expired'],[403,'denied'],[409,'incompatible']]){
  test('resposta '+status+' limpa a camada e o histograma aquecido sem descartar a edição',async t=>{
    const document=saved(), before=structuredClone(document);
    const app=editor(t,document,{status:k=>k==='table'?status:null});
    await app.settle(); app.draw();
    const cache=app.live.readings;
    assert.equal((await cache.histogram('populacao',controller())).total,239);
    assert.equal((await cache.histogram('populacao',controller())).total,239);
    assert.equal(app.visits.filter(k=>k==='histogram').length,1);
    app.live.controls.change(-6,['2800308']);
    const key=app.live.project.key;
    await assert.rejects(cache.page(0,controller()),{issue});
    assert.equal(app.live.view.issue,issue);
    assert.equal(app.live.controls,null);
    assert.equal(app.live.readings,null);
    assert.equal(app.live.mounted,false);
    assert.equal(app.mounts[0].aborted,true);
    assert.equal(app.queries[0].aborted,true);
    assert.equal(app.bodies.length,1);
    await assert.rejects(cache.histogram('populacao',controller()),{name:'AbortError'});
    app.live.remove();
    assert.deepEqual(app.live.project,{status:'unavailable',key});
    assert.deepEqual(document,before);
    // Explicit retry after a fresh grant. The last edition is still local.
    app.live.retry();await app.settle();app.draw();
    assert.equal(app.visits.filter(k=>k==='catalog').length,2);
    assert.deepEqual(app.attachments[1],{editedStyle:1});
    assert.deepEqual(app.live.controls.rules[0].value,['2800308']);
    assert.equal(app.live.project.key,key);
    assert.equal(app.live.restored,null);
    assert.equal(app.live.project.savedConfig,document);
    await app.live.readings.histogram('populacao',controller());
    assert.equal(app.visits.filter(k=>k==='histogram').length,2);
  });
}
for(const code of [404,410])test('consulta expirada '+code+' permite apenas uma renovação para tabela e mapa',async t=>{
  const app=editor(t,saved(),{status:k=>k==='table'?code:null});
  await app.settle();app.draw();
  const {readings,project}=app.live;
  const firstDraw=app.draw;
  const failures=await Promise.allSettled([readings.page(0,controller()),readings.page(200,controller())]);
  assert(failures.every(item=>item.status==='rejected'));
  await app.settle();
  assert.equal(app.bodies.length,2);assert.deepEqual(app.bodies[0],app.bodies[1]);
  assert.equal(app.queries[0].aborted,true); assert.equal(app.mounts[0].aborted,false);
  firstDraw();assert.equal(app.live.project.status,'pending');
  app.draw();assert.equal(app.live.project.key,project.key);
  app.fail(new SelectionError('stale'));
  await app.settle();
  assert.equal(app.live.project.status,'unavailable');
  assert.equal(app.live.view.issue,'stale');
  assert.equal(app.bodies.length,2);
  assert.equal(app.visits.filter(k=>k==='catalog').length,2);
  assert.equal(app.mounts[0].aborted,true);
});

test('a consulta vence entre o envio e a leitura da resposta de criação',async t=>{
  let tick=Date.now();
  t.mock.method(Date,'now',()=>tick);
  const app=editor(t,saved(),{ttl:(key,n)=>{
    if(key!=='states'||n>1)return;
    const date=new Date(tick+1);tick+=2;
    return date.toISOString();
  }});
  await app.settle(); app.draw();
  assert.equal(app.bodies.length,2);assert.deepEqual(app.bodies[0],app.bodies[1]);
  assert.equal(app.visits.filter(k=>k==='summary').length,1);
  app.fail(new SelectionError('stale'));await app.settle();
  assert.equal(app.live.project.status,'unavailable');
  assert.equal(app.bodies.length,2);
});

test('após acesso revogado, o catálogo interrompe a renovação antes de criar nova seleção',async t=>{
  const app=editor(t,saved());
  await app.settle();app.draw();
  app.revoke();app.fail(new SelectionError('stale'));await app.settle();
  assert.equal(app.live.view.issue,'denied');
  assert.equal(app.live.project.status,'unavailable');
  assert.equal(app.live.controls,null);
  assert.equal(app.bodies.length,1);
  assert.equal(app.visits.at(-1),'catalog');
});

for(const [target,slug] of [['organização','map'],['projeto','outro']]){
  for(const stage of ['catalog','metadata','states','summary','tilejson'])test('troca de '+target+' em '+stage+' descarta a resposta tardia',async t=>{
    const source=saved(), dest=saved(), late=Promise.withResolvers();
    let delayed=false, priorSignal;
    const app=editor(t,source,{async status(key,init){
      if(key===stage&&!delayed){delayed=true;priorSignal=init.signal;await late.promise;}
    }});
    await app.settle();
    assert.equal(delayed,true);assert.equal(app.live.project.status,'pending');
    const retired=app.live;
    app.context({...scope,generation:'two',slug},slug,dest);
    assert.equal(priorSignal.aborted,true);
    await app.settle();app.draw();
    const now=app.live.project;
    assert.equal(now.savedConfig,dest);
    late.resolve();await app.settle();
    retired.reset();retired.remove();retired.cancel();retired.retry();
    await app.settle();
    assert.equal(app.live.project,now);
    assert.equal(app.attachments.length,1);assert.equal(app.attachments[0],dest);
    assert.equal(app.mounts[0].aborted,false);
  });
}
test('troca de identidade com a mesma URL não aplica edições da identidade anterior',async t=>{
  const app=editor(t,saved());
  await app.settle();app.draw();
  app.live.controls.change(-6,['2800308']);
  const previous=app.live;
  app.context(null);app.context({...scope,generation:'new'});
  await app.settle();
  assert.equal(app.live.controls,null);
  assert.equal(app.live.project.status,'unavailable');
  assert.equal(app.live.canReopen,false);
  assert.equal(app.bodies.length,1);
  previous.retry();previous.remove();previous.reset();previous.controls.clear();
  assert.equal(app.live.project.status,'unavailable');
  assert.equal(app.bodies.length,1);
});
test('voltar ao mesmo contexto exige nova consulta e ignora comandos da visita anterior',async t=>{
  const app=editor(t,saved());
  await app.settle();app.draw();
  app.live.controls.change(-6,['2800308']);
  const previous=app.live, draw=app.draw, fail=app.fail;
  app.context(null);app.context(scope);await app.settle();
  draw(); assert.equal(app.live.project.status,'pending');
  app.draw();
  const now=app.live.project;
  assert.equal(now.status,'ready');assert.equal(app.live.restored,null);
  assert.deepEqual(app.live.controls.rules[0].value,['2800308']);
  assert.equal(app.mounts[0].aborted,true);
  assert.equal(app.bodies.length,2);
  fail(new SelectionError('denied'));
  previous.reset();previous.remove();previous.retry();previous.controls.clear();
  await app.settle(); assert.equal(app.live.project,now);
  assert.equal(app.bodies.length,2);
});
test('edição em consulta ainda pendente volta somente após nova autorização',async t=>{
  const app=editor(t,saved());
  await app.settle();app.draw();
  app.revoke();
  const pop=app.live.controls.rules[1].index;
  app.live.controls.change(pop,[540,580]);
  await app.settle();
  assert.equal(app.live.view.issue,'denied');assert.equal(app.live.controls,null);
  app.revoke(false); app.live.retry();await app.settle();app.draw();
  assert.deepEqual(app.bodies.at(-1).filters.populacao,{min:540,max:580});
  assert.deepEqual(app.live.controls.rules[1].value,[540,580]);
  assert.equal(app.live.restored,null);
});
