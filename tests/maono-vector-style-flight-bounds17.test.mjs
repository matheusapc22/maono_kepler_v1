import {test} from 'node:test';
import assert from 'node:assert/strict';
import {prepareTerritory, SelectionError} from '../src/pages/Kepler/components/maono-map-shell/territory-selection.ts';
import {territoryFocus} from '../src/pages/Kepler/components/maono-map-shell/ibge-id.ts';
import {IBGE_PILOT as entry} from '../functions/_lib/lab-tiles-catalog.js';

const {revision}=entry;
const prefix='/api/projects/map/lab-tiles/';
const bounds=[-37.4,-11.2,-37,-10.8];
const box=[-37.21,-11.02,-37.20,-11.01];
const units={populacao:'pessoas',domicilios:'domicílios',area_km2:'km²',densidade:'pessoas/km²'};
const metadata={dataset:'setores',revision,bounds,minzoom:0,maxzoom:18,spatial_rule:'intersects',source_layer:'setores',
  source:{organization:'IBGE',year:2022,catalog:'https://www.ibge.gov.br/estatisticas/sociais/trabalho/22827-censo-demografico-2022.html?edicao=41852&t=resultados'},
  categories:{situacao:['Urbana','Rural','Sem informação']},state_ttl_seconds:3600,notice:'Setores inteiros',
  regions:[{name:'Aracaju',code:'2800308',bounds},{name:'São Cristóvão',code:'2806701',bounds}],
  fields:Object.entries(units).map(([name,unit])=>({name,unit,label:name,min:0,max:2000,type:'number'}))};
const rule={dataIds:['ibge-se-01'],fieldNames:['populacao'],type:'range',enabled:true,value:[500,600]};

async function load(envelope,count=1,filtered=true) {
  const state_id='a'.repeat(32);
  const results={catalog:{ok:true,datasets:[entry]},metadata,
    states:{revision,state_id,expires_at:new Date(Date.now()+3600000).toISOString()},
    summary:{revision,state_id,count,...envelope,area_rule:'total',missing:{populacao:0},
      populacao:count?579:null,domicilios:count?100:null,area_km2:count?1:null,densidade:count?579:null},
    tilejson:{revision,state_id,name:'setores',attribution:'IBGE · Censo 2022',scheme:'xyz',tilejson:'3.0.0',bounds,minzoom:0,maxzoom:18,
      tiles:[prefix+'tiles/setores/{z}/{x}/{y}.mvt?revision='+revision+'&state_id='+state_id]}};
  const original=globalThis.fetch;
  globalThis.fetch=async path=>{
    assert.ok(path.startsWith(prefix));
    const key=path.slice(prefix.length).split('?')[0];
    return Response.json(results[key],{status:key==='states'?201:200,headers:{'Cache-Control':'no-store','X-Dataset-Revision':revision}});
  };
  try {
    return await prepareTerritory({status:'ready',slug:'map',generation:'qa',canFilter:true},entry,
      new AbortController().signal,()=>{},undefined,filtered?[rule]:[]);
  } finally { globalThis.fetch=original; }
}
test('Voo · extensão filtrada separada do domínio global e do TileJSON',async()=>{
  const value=await load({bounds:box});
  const focus=territoryFocus(value);
  assert.deepEqual(focus,{filtered:true,focusBounds:box});
  assert.notEqual(focus.focusBounds,value.summary.bounds);
  assert.deepEqual(value.metadata.bounds,bounds);
  assert.deepEqual(value.source.bounds,bounds);
});
test('Voo · resumos antigos permitem o domínio global apenas na consulta irrestrita',async()=>{
  const value=await load({},1363,false);
  assert.deepEqual(territoryFocus(value),{filtered:false,focusBounds:bounds});
  for(const predicate of [{region:'2800308'},{mode:'polygon'},{categories:{situacao:['Rural']}},
    {selected_ids:['280670105000129']},{filters:{populacao:{min:500,max:600}}}]) {
    assert.deepEqual(territoryFocus({...value,analysis:{...value.analysis,...predicate}}),{filtered:true,focusBounds:null});
  }
  assert.deepEqual(territoryFocus(await load({})),{filtered:true,focusBounds:null});
});
test('Voo · vazio e consulta em transição sem resíduos',async()=>{
  assert.deepEqual(territoryFocus(await load({bounds:null},0)),{filtered:true,focusBounds:null});
  assert.deepEqual(territoryFocus(null),{filtered:false,focusBounds:null});
});
test('Voo · envelope inválido, fora da publicação ou incompatível com a contagem',async()=>{
  const invalid=e=>e instanceof SelectionError && e.issue==='invalid';
  for(const b of [null,[],[-37.1,-11,-37.1,-10.9],[-37.2,-11,-37.3,-10.9],
    [-37.21,-10.9,-37.2,-11],[-37.42,-11,-37.1,-10.9],[-37.2,-11,-37,-10.7],['-37.3',-11,-37.1,-10.9]]) {
    await assert.rejects(load({bounds:b}),invalid);
  }
  await assert.rejects(load({bounds:box},0),invalid);
  await assert.rejects(load({bounds:box,extra:true}),invalid);
  assert.ok(await load({bounds:[-37.4000001,-11,-37.1,-10.9]}));
});
