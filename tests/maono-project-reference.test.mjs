import {test} from 'node:test';
import assert from 'node:assert/strict';
import {decodeReference, encodeReference, mergeReference, referenceKey} from '../src/pages/Kepler/components/maono-map-shell/project-reference.ts';
import {sectorRule} from '../src/pages/Kepler/components/maono-map-shell/sector-filters.ts';
import {getMaonoConfigForSave, loadPointClusterState, updatePointClusterLayerPolicy} from '../src/pages/Kepler/clustering/point-cluster-store.ts';

const revision='ibge2022-59b893faf81e3951';
const nativeDatasetId='ibge-se-01';
const bounds=[-37.4,-11.2,-37,-10.8];
const metadata={
  dataset:'setores',revision,bounds,minzoom:0,maxzoom:18,source_layer:'setores',spatial_rule:'intersects',
  state_ttl_seconds:3600,notice:'Setores inteiros',
  source:{organization:'IBGE',year:2022,catalog:'https://www.ibge.gov.br/estatisticas/sociais/trabalho/22827-censo-demografico-2022.html?edicao=41852&t=resultados'},
  regions:[{code:'2800308',name:'Aracaju',bounds},{code:'2806701',name:'São Cristóvão',bounds}],
  categories:{situacao:['Urbana','Rural','Sem informação']},
  fields:[
    ['populacao','pessoas',0,1624],['domicilios','domicílios',0,805],
    ['area_km2','km²',0.003243955057503,66.6931716098723],['densidade','pessoas/km²',0,77838.3807122173],
  ].map(([name,unit,min,max])=>({name,label:name,type:'number',unit,min,max})),
};
const territory={mode:'territory'};
const rule=(field,value,enabled=true)=>sectorRule(metadata,field,value,enabled);
const data=(rules=[],area=territory)=>({metadata,rules,area});
const copy=x=>JSON.parse(JSON.stringify(x));
const panelFields=rules=>rules.map(({fieldName:field,enabled})=>({field,enabled}));
const pop=()=>rule('populacao',[500,600]);

// The v1 example intentionally omits mode and has no panel extension.
function legacy(){
  return {labTiles:{version:1,datasets:[{nativeDatasetId,
    analysis:{dataset:'setores',revision,filters:{populacao:{min:500,max:600}},categories:{}},
    disabled:{categories:{situacao:['Rural']}},
  }]}};
}
function ready(saved,expected){
  const result=decodeReference(saved,metadata);
  assert.equal(result.status,'ready',result.reason);
  assert.deepEqual(result.rules,expected.rules);
  assert.deepEqual(result.area,expected.area);
  return result;
}
function unavailable(saved){
  const previous=copy(saved);
  const result=decodeReference(saved,metadata);
  assert.equal(result.status,'unavailable');
  assert.equal(typeof result.reason,'string');
  assert(result.reason.trim());
  assert(!Object.hasOwn(result,'rules'));
  assert.throws(()=>mergeReference(saved,data([pop()])));
  assert.deepEqual(saved,previous);
}
function roundTrip(input){
  const before=copy(input);
  const saved=copy(encodeReference(input));
  assert.deepEqual(input,before);
  const snapshot=copy(saved);
  ready(saved,input);
  assert.deepEqual(saved,snapshot);
  assert.equal(saved.labTiles.version,1);
  assert.equal(saved.labTiles.datasets.length,1);
  const [ref]=saved.labTiles.datasets;
  assert.equal(ref.nativeDatasetId,nativeDatasetId);
  assert.equal(ref.analysis.dataset,'setores');
  assert.equal(ref.analysis.revision,revision);
  return saved;
}

test('o piloto recusa UF ativa, desativada ou neutra sem descartar a referência original',()=>{
  const active=legacy();
  active.labTiles.datasets[0].analysis.categories.uf=['SE'];
  unavailable(active);
  const paused=legacy();
  paused.labTiles.datasets[0].disabled.categories.uf=['SE'];
  unavailable(paused);
  const neutral=encodeReference(data());
  neutral.labTilesPanel={version:1,nativeDatasetId,fields:[{field:'uf',enabled:true}]};
  unavailable(neutral);
});
test('projeto local sem referência permanece ausente',()=>{
  for(const maono of [undefined,{}, {outraExtensao:{version:2}}]){
    assert.deepEqual(decodeReference(maono,metadata),{status:'absent'});
  }
});

test('a primeira gravação mantém os dados locais e dispensa complemento para a faixa simples',()=>{
  const prior={painelLocal:{camadas:['pontos']}};
  const merged=mergeReference(prior,data([pop()]));
  assert.deepEqual(prior,{painelLocal:{camadas:['pontos']}});
  assert.deepEqual(merged.painelLocal,prior.painelLocal);
  assert(!Object.hasOwn(merged,'labTilesPanel'));
  ready(copy(merged),data([pop()]));
  assert.deepEqual(mergeReference(undefined,data([pop()])),encodeReference(data([pop()])));
});

test('a gravação rejeita regra repetida, vínculo local, revisão incorreta e valores fora do domínio',()=>{
  for(const input of [
    data([pop(),pop()]),data([{...pop(),dataId:'csv',dataIds:['csv']}]),
    data([{...pop(),value:[580,500]}]),data([{...pop(),value:[500,1700]}]),
    {...data(),metadata:{...metadata,revision:'ibge2022-0000000000000000'}},
  ]) assert.throws(()=>encodeReference(input));
});

test('v1 da etapa 2.5 restaura a faixa inclusiva e a situação desativada',()=>{
  const saved=legacy(),before=copy(saved);
  const decoded=ready(saved,data([pop(),rule('situacao',['Rural'],false)]));
  const next=roundTrip(data(decoded.rules,decoded.area)).labTiles.datasets[0];
  assert.deepEqual(next.analysis.filters,before.labTiles.datasets[0].analysis.filters);
  assert.deepEqual(next.disabled.categories,{situacao:['Rural']});
  assert.equal(next.analysis.categories?.situacao,undefined);
  assert.deepEqual(saved,before);
});

test('seis campos preservam frações e município desativado sem restringir a região ativa',()=>{
  const rules=[rule('cd_mun',['2806701'],false),rule('domicilios',[150,250],false),pop(),
    rule('area_km2',[0.0123456789,1]),rule('situacao',['Rural','Sem informação']),rule('densidade',[1000.25,3000.75])];
  const {labTiles,labTilesPanel}=roundTrip(data(rules));
  assert.deepEqual(labTilesPanel,{version:1,nativeDatasetId,fields:panelFields(rules),inactiveRegion:'2806701'});
  const {analysis,disabled}=labTiles.datasets[0];
  assert.equal(analysis.region,undefined);
  assert.deepEqual(analysis.filters,{populacao:{min:500,max:600},area_km2:{min:0.0123456789,max:1},
    densidade:{min:1000.25,max:3000.75}});
  assert.deepEqual(analysis.categories,{situacao:['Rural','Sem informação']});
  assert.deepEqual(disabled.filters,{domicilios:{min:150,max:250}});
  assert.equal(disabled.region,undefined);
});

test('campos neutros e listas vazias retornam ao painel sem predicados de exclusão',()=>{
  const rules=[rule('situacao',[]),rule('cd_mun',[],false),rule('area_km2'),rule('populacao',undefined,false)];
  const {labTiles,labTilesPanel}=roundTrip(data(rules));
  assert.deepEqual(labTilesPanel.fields,panelFields(rules));
  assert.equal(labTilesPanel.inactiveRegion,undefined);
  const {analysis,disabled}=labTiles.datasets[0];
  assert.equal(analysis.region,undefined);
  for(const predicates of [analysis,disabled]){
    assert.deepEqual(predicates?.filters??{},{});
    assert.deepEqual(predicates?.categories??{},{});
  }
  roundTrip(data());
});

test('região ativa usa o código municipal textual e não reaproveita a região inativa',()=>{
  const previous=encodeReference(data([rule('cd_mun',['2800308'],false)]));
  const input=data([rule('cd_mun',['2806701'])]);
  const merged=mergeReference(previous,input);
  ready(copy(merged),input);
  assert.equal(merged.labTiles.datasets[0].analysis.region,'2806701');
  assert.equal(merged.labTilesPanel?.inactiveRegion,undefined);
  assert.equal(previous.labTilesPanel.inactiveRegion,'2800308');
});

const square=(x,y)=>[[x,y],[x+0.01,y],[x+0.01,y+0.01],[x,y+0.01],[x,y]];
const one=square(-37.12,-10.98),two=square(-37.22,-10.95);
for(const [mode,geometry] of [
  ['viewport',{type:'Polygon',coordinates:[one]}],
  ['drawn',{type:'Polygon',coordinates:[one]}],
  ['drawn',{type:'MultiPolygon',coordinates:[[one],[two]]}],
]){
  test('recorte '+mode+' com '+geometry.type+' conserva coordenadas e interseção',()=>{
    const input=data([pop()],copy({mode,geometry}));
    const saved=roundTrip(input);
    const {analysis}=saved.labTiles.datasets[0];
    assert.equal(analysis.mode,mode);
    assert.equal(analysis.spatial_rule,'intersects');
    assert.deepEqual(analysis.geometry,geometry);
    const opened=ready(saved,input);
    opened.area.geometry.coordinates.length=0;
    assert.deepEqual(analysis.geometry,geometry);
    assert.deepEqual(input.area.geometry,geometry);
  });
}

test('o projeto guarda apenas os parâmetros estáveis, sem resultados ou dados de transporte',()=>{
  const input=data([pop()]);
  const saved=encodeReference(input);
  const json=JSON.stringify(saved);
  assert.doesNotMatch(json,/https?:|\/api\/|state_id|stateId|token|grant|cookie|tilesetDataUrl|tilejson|expiresAt|state_ttl|source_layer|histogram|summary|fieldNames|mount|maonoLab/i);
  assert(Object.keys(saved).every(key=>['labTiles','labTilesPanel'].includes(key)));
  const ref=saved.labTiles.datasets[0];
  input.rules[0].value[0]=505;
  assert.equal(ref.analysis.filters.populacao.min,500);
  const decoded=ready(saved,data([pop()]));
  decoded.rules[0].value[0]=599;
  assert.equal(ref.analysis.filters.populacao.min,500);
});

test('extensões locais e agrupamento de pontos sobrevivem a uma nova seleção do IBGE',t=>{
  const prior=getMaonoConfigForSave();
  t.after(()=>loadPointClusterState(prior));
  const old={outraExtensao:{versao:3,opcoes:['azul']},...legacy()};
  loadPointClusterState(old);
  updatePointClusterLayerPolicy('pontos',{enabled:true,clusterMaxZoom:9});
  const current=getMaonoConfigForSave();
  const before=copy(current);
  const input=data([rule('cd_mun',['2800308'],false),rule('populacao',[580,600])]);
  const merged=mergeReference(current,input);
  assert.notEqual(merged,current);
  assert.deepEqual(current,before);
  assert.deepEqual(merged.pointClustering,before.pointClustering);
  assert.deepEqual(merged.outraExtensao,old.outraExtensao);
  loadPointClusterState(copy(merged));
  updatePointClusterLayerPolicy('pontos',{clusterMaxZoom:11});
  const saved=getMaonoConfigForSave();
  assert.equal(saved.pointClustering.layers.pontos.clusterMaxZoom,11);
  assert.deepEqual(saved.labTiles,merged.labTiles);
  assert.deepEqual(saved.labTilesPanel,merged.labTilesPanel);
  ready(saved,input);
});

test('revisão indisponível atravessa o armazenamento local sem ser substituída',t=>{
  const prior=getMaonoConfigForSave();
  t.after(()=>loadPointClusterState(prior));
  const saved=legacy();
  saved.labTiles.datasets[0].analysis.revision='ibge2022-0000000000000000';
  const before=copy(saved);
  loadPointClusterState(saved);
  unavailable(getMaonoConfigForSave());
  assert.deepEqual(getMaonoConfigForSave(),before);
});

for(const [name,change] of [
  ['versão desconhecida',(_,v)=>{v.version=2}],
  ['outro conjunto',d=>{d.analysis.dataset='outra_base'}],
  ['código nativo divergente',d=>{d.nativeDatasetId='ibge-se-02'}],
  ['código de setor incompleto',d=>{d.analysis.selected_ids=['28003080500000']}],
  ['limite máximo exclusivo',d=>{d.analysis.filters.populacao.max_exclusive=true}],
  ['faixa incompleta',d=>{delete d.analysis.filters.populacao.min}],
  ['predicado de domínio inteiro explícito',d=>{d.analysis.filters.populacao={min:0,max:1624}}],
  ['situação explicitamente vazia',d=>{d.analysis.categories.situacao=[];delete d.disabled}],
  ['renda suspensa',d=>{d.analysis.filters.renda_media={min:1,max:2}}],
  ['estado transitório',d=>{d.analysis.state_id='a'.repeat(32)}],
  ['filtro duplicado entre ativos e inativos',d=>{d.disabled.filters=copy(d.analysis.filters)}],
  ['geometria aberta',d=>{Object.assign(d.analysis,{mode:'drawn',spatial_rule:'intersects',
    geometry:{type:'Polygon',coordinates:[one.slice(0,3)]}})}],
]){
  test(name+' fica indisponível e impede sobrescrita',()=>{
    const saved=legacy();
    change(saved.labTiles.datasets[0],saved.labTiles);
    unavailable(saved);
  });
}

test('o complemento do painel não pode divergir da definição do conjunto',()=>{
  const base=encodeReference(data([pop(),rule('cd_mun',['2806701'],false)]));
  unavailable({labTilesPanel:base.labTilesPanel});
  for(const change of [
    p=>{p.version=2},p=>{p.nativeDatasetId='outra-base'},p=>{p.fields.push(copy(p.fields[0]))},
    p=>{p.fields.shift()},
    p=>{p.inactiveRegion='0000000'},p=>{p.fields.find(f=>f.field==='populacao').enabled=false},
  ]){
    const candidate=copy(base);
    change(candidate.labTilesPanel);
    unavailable(candidate);
  }
});

test('chave de edição ignora a renovação e detecta alterações de uma regra suspensa',()=>{
  const base=data([pop(), rule('cd_mun',['2800308'],false)]);
  const updated={...base, metadata:{...metadata,state_ttl_seconds:60}, generation:7, count:239, mount:'outro'};
  assert.equal(referenceKey(base),referenceKey(updated));
  const edited=data([pop(),rule('cd_mun',['2806701'],false)]);
  assert.deepEqual(encodeReference(edited).labTiles,encodeReference(base).labTiles);
  assert.notEqual(referenceKey(edited),referenceKey(base));
  assert.notEqual(referenceKey(edited),referenceKey(data([pop()])));
  assert.notEqual(referenceKey(edited),referenceKey(data(edited.rules.slice().reverse())));
});

test('a gravação recusa dados locais, regras repetidas, área ausente e catálogo divergente',()=>{
  const base=data([pop()]);
  for(const input of [
    data([pop(),pop()]), data([{...pop(),dataId:'golden-points'}]),
    data([{...pop(),fieldNames:['domicilios']}]), data([{...pop(),value:[0,Infinity]}]),
    {...base,area:undefined},{...base,metadata:{...metadata,revision:'outra'}}
  ])assert.throws(()=>encodeReference(input));
});

test('remover o último campo suspenso limpa só o complemento do painel',()=>{
  const current=mergeReference({outraExtensao:{ok:true}},data([rule('cd_mun',['2800308'],false)]));
  assert(current.labTilesPanel);
  const next=mergeReference(current,data([pop()]));
  assert(!Object.hasOwn(next,'labTilesPanel'));
  assert.deepEqual(next.outraExtensao,current.outraExtensao);
  ready(next,data([pop()]));
});

test('referências incompletas não podem virar seleções mais amplas',()=>{
  for(const mutate of [
    d=>d.datasets.push(copy(d.datasets[0])),
    d=>delete d.datasets[0].analysis.filters.populacao.max,
    d=>d.datasets[0].analysis.filters.populacao={min:0,max:1624},
    d=>d.datasets[0].analysis.filters.populacao={min:600,max:500},
    d=>d.datasets[0].analysis.filters.populacao={min:0,max:9999},
    d=>d.datasets[0].analysis.mode='drawn',
    d=>d.datasets[0].analysis.spatial_rule='contains',
    d=>d.datasets[0].analysis.url='/consulta',
    d=>d.datasets[0].disabled.region='2800308',
    d=>d.datasets[0].disabled.categories.situacao.push('Rural'),
    d=>d.datasets[0].disabled.filters={area_km2:{min:0.01,max:1,token:'exemplo'}}
  ]){
    const current=legacy();mutate(current.labTiles);unavailable(current);
  }
  unavailable({labTilesPanel:{version:1,nativeDatasetId,fields:[]}});
});
