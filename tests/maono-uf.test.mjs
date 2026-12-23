// node --experimental-strip-types --test tests/maono-uf.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import React from 'react';
import renderer from 'react-test-renderer';
import ts from 'typescript';

process.env.MAONO_PROJETO_BR = '1';
const shell = new URL('../src/pages/Kepler/components/maono-map-shell/', import.meta.url);
const load = name => import(new URL(name + '.ts', shell));
const { compileSelection, municipalities, municipalitiesOutsideStates, units } = await load('territory-filters');
const { activeRules, editRules, ruleKey, sectorField, sectorRule } = await load('sector-filters');
const { encodeReference, decodeReference } = await load('project-reference');
const { territoryFocus } = await load('ibge-id');
const { prepareTerritory } = await load('territory-selection');
const { filterValueLabel } = await load('../maono-layer-panel/filters/filter-utils');
const codes = 'AC AL AM AP BA CE DF ES GO MA MG MS MT PA PB PE PI PR RJ RN RO RR RS SC SE SP TO'.split(' ');
const revision = 'ibge2022-0b2eb67dddcce10b';
const entry = {
  dataset: 'setores', revision, count: 468097, source: 'IBGE', year: 2022,
  label: 'IBGE · Censo 2022 · Setores censitários do Brasil',
  fields: ['cd_setor','cd_mun','nm_mun','uf','situacao','populacao','domicilios','area_km2','densidade'],
};
const scope = { status: 'ready', slug: 'map', generation: 'one', canFilter: true };
const bounds = [-74,-34,-28,6];
const metadata = {
  dataset: 'setores', revision, bounds, minzoom: 0, maxzoom: 18, spatial_rule: 'intersects', source_layer: 'setores',
  source: {organization:'IBGE',year:2022,catalog:'https://www.ibge.gov.br/estatisticas/sociais/trabalho/22827-censo-demografico-2022.html?edicao=41852&t=resultados'},
  categories: {situacao:['Urbana','Rural','Sem informação'],uf:codes.slice().reverse()},
  state_ttl_seconds: 3600, notice: 'Setores inteiros',
  regions: Object.entries(municipalities).map(([code,name]) => ({code,name,bounds})),
  fields: Object.entries(units).map(([name,unit]) => ({name,unit,label:name,min:0,max:5000,type:'number'})),
};
const area = {mode:'territory'};
const rule = (field, values, enabled = true) => sectorRule(metadata, field, values, enabled);
const saved = (rules, extra = {}) => encodeReference({metadata, area, rules, ...extra});
const reopen = doc => decodeReference(structuredClone(doc), metadata);
const query = rules => compileSelection(metadata, activeRules(rules)).analysis;
const city = rule('cd_mun',['3107109']);
const urban = rule('situacao',['Urbana']);

test('UF usa domínio próprio e combina com a situação e os municípios em qualquer ordem', () => {
  const states = rule('uf',['SP','MG']);
  assert.equal(states.index, -7);
  assert.equal(sectorField('uf').label, 'UF');
  assert.deepEqual(states.domain, codes);
  assert.deepEqual(states.value, ['MG','SP']);
  const both = [states, urban, city];
  assert.deepEqual(query(both).categories, {uf:['MG','SP'],situacao:['Urbana']});
  assert.equal(query(both).region, '3107109');
  assert.equal(ruleKey(entry,both), ruleKey(entry,[city, urban, rule('uf',['MG','SP'])]));
  const outside = editRules(metadata,both,states.index,{value:['ES']});
  assert.equal(municipalitiesOutsideStates(query(outside)),true);
  assert.equal(municipalitiesOutsideStates(query(both)),false);
  assert.equal(municipalitiesOutsideStates(query([rule('uf',['ES']),rule('cd_mun',['3107109','3201001'])])),false);
  assert.equal(query(outside).region,'3107109');
  const clear = editRules(metadata,outside,states.index,{value:[]});
  assert.deepEqual(query(clear),query([city,urban]));
  assert.deepEqual(query(editRules(metadata,both,states.index,'remove')),query(clear));
  assert.equal(filterValueLabel(rule('uf',[])), 'Todas as UFs');
  assert.equal(filterValueLabel(rule('uf',codes)), 'Todas as 27 UFs');
  assert.deepEqual(query([rule('uf',codes)]).categories, {uf:codes});
});

test('Reabre UF ativa, pausada e neutra com outras categorias, cidades, polígono e IDs', () => {
  const geometry = {type:'Polygon',coordinates:[[[-46,-22],[-45,-22],[-45,-21],[-46,-21],[-46,-22]]]};
  const extra = {area:{mode:'drawn',geometry},selectedIds:['310710905000001']};
  for (const enabled of [true,false]) for (const states of [[],['MG'],['MG','SP'],codes]) {
    const rules = [rule('uf',states,enabled),rule('cd_mun',['3107109','3201001'],!enabled),
      rule('situacao',['Rural'],!enabled),rule('populacao',[50,400])];
    const doc = saved(rules,extra);
    const item = doc.labTiles.datasets[0];
    assert.deepEqual(item.analysis.categories?.uf,enabled && states.length ? states : undefined);
    assert.deepEqual(item.disabled?.categories?.uf,!enabled && states.length ? states : undefined);
    assert.deepEqual(item.analysis.categories?.situacao,!enabled ? ['Rural'] : undefined);
    const back = reopen(doc);
    assert.equal(back.status, 'ready');
    assert.deepEqual(back.rules,rules);
    assert.deepEqual(back.area,extra.area);
    assert.deepEqual(back.selectedIds,extra.selectedIds);
    assert.deepEqual(saved(back.rules,extra),doc);
  }
  const legacy = saved([city,urban]);
  assert.deepEqual(reopen(legacy).rules,[city,urban]);
  assert.deepEqual(saved(reopen(legacy).rules),legacy);
  assert.equal(query([rule('uf',['MG'],false)]).categories, undefined);
  assert.deepEqual(saved([rule('uf',['MG'],false),rule('situacao',['Rural'],false)]).labTiles.datasets[0].disabled.categories,
    {uf:['MG'],situacao:['Rural']});
});

test('Rejeita UF inválida, repetida, categoria vazia salva, domínio incompleto e duplicidade de regra', () => {
  const states = rule('uf',['MG']);
  for (const values of [['SP','SP'],['sp'],['XX'],['31'],[undefined],[31],codes.concat('MG')]) {
    assert.throws(()=>rule('uf',values));
    assert.throws(()=>compileSelection(metadata,[{...states,value:values}]));
  }
  for (const values of [[],['ZZ'],['MG','MG'],null,'SP']) {
    const doc=saved([states]);
    doc.labTiles.datasets[0].analysis.categories.uf=values;
    assert.equal(reopen(doc).status,'unavailable');
  }
  for (const uf of [undefined,codes.slice(1),codes.slice(1).concat('TO')]) {
    assert.throws(()=>sectorRule({...metadata,categories:{...metadata.categories,uf}},'uf',['MG']));
  }
  const clash=saved([states]);
  clash.labTiles.datasets[0].disabled={categories:{uf:['SP']}};
  assert.equal(reopen(clash).status,'unavailable');
  assert.throws(()=>compileSelection(metadata,[states,states]));
});

// Like the other hook tests, render the component in memory without a browser.
function component(file, modules = {}, document) {
  const {outputText} = ts.transpileModule(readFileSync(new URL(file,shell),'utf8'), {
    fileName: file, compilerOptions: {module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React},
  });
  const exports = {};
  compileFunction(outputText,['exports','require','window','document','React'])(
    exports,name=>name === 'react' ? React : modules[name],globalThis,document,React);
  return exports;
}

test('O editor React permite marcar, desmarcar, selecionar as 27 siglas e limpar', t => {
  const Editor = component('../maono-layer-panel/filters/StateFilterEditor.tsx').default;
  let current = [];
  function Host() {
    const [value,change] = React.useState(current);
    return React.createElement(Editor,{domain:codes,value,onChange:next=>{current=next;change(next);}});
  }
  const ui = renderer.create(React.createElement(Host));
  t.after(()=>ui.unmount());
  const checkbox = code => ui.root.findByProps({type:'checkbox',value:code}).props;
  const button = text => ui.root.findAllByType('button').find(node=>node.children.join('')===text).props;
  assert.deepEqual(ui.root.findAllByType('input').map(node=>node.props.value),codes);
  checkbox('SP').onChange();
  checkbox('MG').onChange();
  assert.deepEqual(current,['MG','SP']);
  assert.equal(checkbox('SP').checked,true);
  checkbox('SP').onChange();
  assert.deepEqual(current,['MG']);
  button('Selecionar todas as UFs').onClick();
  assert.deepEqual(current,codes);
  button('Limpar seleção').onClick();
  assert.deepEqual(current,[]);
  assert.equal(checkbox('MG').checked,false);
});

function api(t, alter = () => {}) {
  const bodies=[];
  const requests=[];
  const headers={'Cache-Control':'no-store','X-Dataset-Revision':revision};
  t.mock.method(globalThis,'fetch', async (path,init) => {
    const key=path.split('?')[0].split('/').at(-1);
    requests.push(path);
    if (key==='states') bodies.push(JSON.parse(init.body));
    const state_id=String(bodies.length).padStart(32,'0');
    const a=bodies.at(-1);
    const count=a?.categories?.uf ? (municipalitiesOutsideStates(a) ? 0 : 51387) : entry.count;
    const classes=count ? Object.fromEntries(Object.keys(units).map(name=>[name,{min:0,max:50,cuts:[],counts:[count]}])) : null;
    const value={
      catalog:{ok:true,datasets:[entry]},metadata,
      states:{revision,state_id,expires_at:new Date(Date.now()+60000).toISOString()},
      summary:{revision,state_id,count,populacao:count?20539989:null,domicilios:count?9575825:null,
        area_km2:count?1000:null,densidade:count?20539.989:null,area_rule:'total',missing:{populacao:0},
        bounds:count?[-51,-23,-39,-14]:null,...(path.includes('classes=1')?{classes}:{})},
      tilejson:{revision,state_id,name:'setores',attribution:'IBGE · Censo 2022',scheme:'xyz',tilejson:'3.0.0',
        bounds,minzoom:0,maxzoom:18,tiles:['/api/projects/map/lab-tiles/tiles/setores/{z}/{x}/{y}.mvt?revision='+revision+'&state_id='+state_id]},
    }[key];
    const result=structuredClone(value);
    alter(key,result);
    return Response.json(result,{headers,status:key==='states'?201:200});
  });
  return {bodies,requests};
}
const prepare = rules => prepareTerritory(scope,entry,new AbortController().signal,()=>{},{used:false},rules);

test('Só UF pede classes e limites reais, e uma interseção vazia não recorre aos limites municipais',async t=>{
  const remote=api(t);
  const value=await prepare([rule('uf',['MG'])]);
  assert.deepEqual(remote.bodies[0].categories,{uf:['MG']});
  assert.ok(remote.requests.some(path=>path.includes('summary?') && path.endsWith('&classes=1')));
  assert.deepEqual(territoryFocus(value),{filtered:true,focusBounds:[-51,-23,-39,-14]});
  const empty=await prepare([rule('uf',['ES']),city]);
  assert.equal(empty.summary.classes,null);
  assert.deepEqual(territoryFocus(empty),{filtered:true,focusBounds:null});
});

test('Valida os 27 códigos nos metadados antes da consulta e exige limites da seleção de UF',async t=>{
  let invalid='metadata';
  const remote=api(t,(key,data)=>{
    if (invalid===key && key==='metadata') data.categories.uf[0]=data.categories.uf[1];
    if (invalid===key && key==='summary') delete data.bounds;
  });
  const run=()=>prepare([rule('uf',['MG'])]);
  await assert.rejects(run,error=>error.issue==='invalid');
  assert.equal(remote.bodies.length,0);
  invalid='summary';
  await assert.rejects(run,error=>error.issue==='invalid');
  assert.equal(remote.bodies.length,1);
});

test('O hook confirma o voo da última UF, preserva pausas e dispensa voo na reabertura e sem resultados',async t=>{
  const remote=api(t);
  const stub={'react-redux':{useStore:()=>({})},'./national.ts':await load('national')};
  for(const file of ['territory-selection','sector-filters','sector-area','territory-filters','project-selection','bind-readings']) {
    stub['./'+file]=await load(file);
  }
  let current, before=0;
  const frames=[];
  stub['./attach-territory']={
    snapshotTerritory(){return {};},
    attachTerritory(_store,value,_owner,done) {
      frames.push({value,done});
      return { mount:'active', suspend(){}, replace(value,signal,done,_err,_view,focus) {
        frames.push({value,done,signal,focus});
      }};
    },
  };
  const doc=new EventTarget();
  const {useTerritorySelection}=component('useTerritorySelection.ts',stub,doc);
  const config={maono:saved([rule('uf',['MG']),city])};
  function Host(){current=useTerritorySelection(scope,'map',config,()=>before++);return null;}
  const ui=renderer.create(React.createElement(Host));
  t.after(()=>ui.unmount());
  const settle=async()=>{await new Promise(resolve=>setImmediate(resolve));};
  await settle();
  frames.at(-1).done();
  assert.equal(current.focusRequest,null);
  assert.equal(before,0);
  assert.equal(current.project.status,'ready');
  const index=current.controls.rules.find(row=>row.fieldName==='uf').index;
  current.controls.change(index,['SP']);
  await settle();
  const previous=frames.at(-1);
  current.controls.change(index,['SP','MG']);
  await settle();
  assert.equal(previous.signal.aborted,true);
  previous.done();
  assert.equal(current.focusRequest,null);
  assert.equal(frames.at(-1).focus,true);
  frames.at(-1).done();
  assert.equal(current.focusRequest,1);
  assert.deepEqual(remote.bodies.at(-1).categories,{uf:['MG','SP']});
  current.controls.change(index,['ES']);
  await settle();
  frames.at(-1).done();
  assert.equal(current.view.value.summary.count,0);
  assert.equal(current.focusRequest,null);
  current.controls.toggle(index,false);
  await settle();
  frames.at(-1).done();
  assert.equal(current.focusRequest,2);
  assert.equal(remote.bodies.at(-1).region,'3107109');
  assert.equal(remote.bodies.at(-1).categories,undefined);
  current.controls.change(index,['DF']);
  assert.equal(before,4);
  assert.equal(remote.bodies.length,5);
  const snapshot=encodeReference(current.project.input);
  assert.deepEqual(snapshot.labTiles.datasets[0].disabled.categories,{uf:['DF']});
  current.controls.clear();
  await settle();
  frames.at(-1).done();
  assert.equal(current.focusRequest,3);
  assert.equal(current.controls.rules.length,0);
  assert.deepEqual(remote.bodies.at(-1),{dataset:'setores',revision,mode:'territory'});
  current.controls.clear();
  assert.equal(before,5);
});
