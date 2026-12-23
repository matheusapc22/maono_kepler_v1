import {test} from 'node:test';
import assert from 'node:assert/strict';
import {selectionScope,prepareTerritory,SelectionError} from '../src/pages/Kepler/components/maono-map-shell/territory-selection.ts';
import {IBGE_PILOT as entry} from './fixtures/ibge-pilot.mjs';
const scope={status:'ready',slug:'map',generation:'qa'};
const {revision}=entry;
const base='/api/projects/map/lab-tiles/';
const bounds=[-37.4,-11.2,-37,-10.8];
const units={populacao:'pessoas',domicilios:'domicílios',area_km2:'km²',densidade:'pessoas/km²'};
const meta={dataset:'setores',revision,bounds,minzoom:0,maxzoom:18,spatial_rule:'intersects',source_layer:'setores',
  source:{organization:'IBGE',year:2022,catalog:'https://www.ibge.gov.br/estatisticas/sociais/trabalho/22827-censo-demografico-2022.html?edicao=41852&t=resultados'},
  categories:{situacao:['Urbana','Rural','Sem informação']},state_ttl_seconds:3600,notice:'Setores inteiros',
  regions:[{name:'Aracaju',code:'2800308',bounds},{name:'São Cristóvão',code:'2806701',bounds}],
  fields:Object.entries(units).map(([name,unit])=>({name,unit,label:name,min:0,max:10,type:'number'}))};
function fixture(t,alter=()=>{},filtered=false){
  const orig=globalThis.fetch,calls=[];
  let n=0;
  t.after(()=>{globalThis.fetch=orig});
  globalThis.fetch=async(path,init)=>{
    assert.equal(init.mode,'same-origin');assert.equal(init.credentials,'same-origin');assert.equal(init.redirect,'error');
    assert.equal(init.cache,'no-store');assert.ok(path.startsWith(base));
    const [key,q]=path.slice(base.length).split('?');calls.push(key);
    if(key==='states'){
      n++;assert.equal(init.method,'POST');assert.equal(init.headers['Content-Type'],'application/json');
      assert.deepEqual(JSON.parse(init.body),{dataset:'setores',revision,mode:'territory',
        ...(filtered?{filters:{populacao:{min:580,max:600}}}:{})});
    }else assert.equal(init.body,undefined);
    const id=String(n).padStart(32,'0');
    if(key==='summary'||key==='tilejson')assert.equal(q,'state_id='+id+(key==='tilejson'?'&revision='+revision:''));
    const data=structuredClone({catalog:{ok:true,datasets:[entry]},metadata:meta,
      states:{revision,state_id:id,expires_at:new Date(Date.now()+3600000).toISOString()},
      summary:{revision,state_id:id,count:1363,populacao:698369,domicilios:310723,area_km2:600,densidade:1163.9483,area_rule:'total',missing:{populacao:0}},
      tilejson:{revision,state_id:id,name:'setores',attribution:'IBGE · Censo 2022',scheme:'xyz',tilejson:'3.0.0',bounds,minzoom:0,maxzoom:18,
        tiles:[base+'tiles/setores/{z}/{x}/{y}.mvt?revision='+revision+'&state_id='+id]}}[key]);
    const headers={'Cache-Control':'no-store','X-Dataset-Revision':revision};
    const status=alter(key,data,n,headers)??(key==='states'?201:200);
    return Response.json(data,{headers,status});
  };
  return calls;
}
const run=(ctrl=new AbortController())=>prepareTerritory(scope,entry,ctrl.signal,()=>{});
const fail=issue=>e=>e instanceof SelectionError&&e.issue===issue;
test('o piloto não aceita metadados com a categoria nacional de UF', async t=>{
  const calls=fixture(t,(key,data)=>{
    if(key==='metadata') data.categories.uf=['SE'];
  });
  await assert.rejects(run(),fail('invalid'));
  assert.deepEqual(calls,['catalog','metadata']);
});
test('só prepara a edição atual, hidratada e autorizada',()=>{
  const ctx={mode:'editor',allowed:true,capabilities:{importData:true,createLayer:true},version:3,project:{id:1,slug:'map',configRevision:3}};
  const load={slug:'map',projectId:1,revision:3};
  const ready=(ctx2={},load2=load,p='/projects/map/edit')=>selectionScope(scope,{...ctx,...ctx2},load2,p);
  assert.ok(ready());
  for(const input of [[{mode:'viewer'}],[{allowed:false}],[{capabilities:{createLayer:true}}],[{capabilities:{importData:true}}],[{},null],[{version:4}],[{}, {...load,projectId:23}],[{},load,'/projects/map/review/1']])assert.equal(ready(...input),null);
});
test('a ação revalida o catálogo e confirma totais e fonte com a mesma seleção',async t=>{
  const calls=fixture(t);const v=await run();
  assert.deepEqual(calls,['catalog','metadata','states','summary','tilejson']);
  assert.equal(v.summary.count,1363);assert.equal(v.source.state_id,v.summary.state_id);
});
test('renova apenas uma vez e refaz o par inteiro',async t=>{
  const calls=fixture(t,(key,_,n)=>n===1&&key==='summary'?410:undefined);
  const v=await run();assert.equal(v.summary.state_id.at(-1),'2');assert.equal(v.source.state_id,v.summary.state_id);
  assert.equal(calls.length,10);
});
test('duas leituras vencidas não criam uma sequência de renovações',async t=>{
  const calls=fixture(t,k=>['summary','tilejson'].includes(k)?404:undefined);
  await assert.rejects(run(),fail('stale'));assert.equal(calls.length,10);
});
test('acesso revogado impede segunda criação',async t=>{
  const calls=fixture(t,(k,_,n)=>k==='summary'||(k==='catalog'&&n===1)?404:undefined);
  await assert.rejects(run(),fail('denied'));assert.equal(calls.filter(x=>x==='states').length,1);
});
test('cancelar na conferência impede criação',async t=>{
  const ctrl=new AbortController();const calls=fixture(t,k=>{if(k==='metadata')ctrl.abort()});
  await assert.rejects(run(ctrl),{name:'AbortError'});assert.deepEqual(calls,['catalog','metadata']);
});
for(const [name,key,edit,issue='invalid'] of [
  ['ano','metadata',d=>{d.source.year=2023}],['unidade','metadata',d=>{d.fields[0].unit='%' }],['município','metadata',d=>{d.regions.pop()}],
  ['revisão','metadata',d=>{d.revision='outra'},'incompatible'],['validade','states',d=>{d.expires_at='2001-01-01T00:00:00Z'},'stale'],
  ['id','states',d=>{d.state_id='inválido'}],['contagem','summary',d=>{d.count=0}],['vínculo','summary',d=>{d.state_id='a'.repeat(32)}],
  ['fonte externa','tilejson',d=>{d.tiles[0]='https://example.invalid/'+d.tiles[0]}],['crédito','tilejson',d=>{d.attribution=''}],
  ['limites','tilejson',d=>{d.bounds[0]=-43}],['revisão no cabeçalho','tilejson',(_,h)=>{delete h['X-Dataset-Revision']},'incompatible'],
  ['sessão','states',()=>401,'expired'],['permissão','metadata',()=>403,'denied'],['conflito','summary',()=>409,'incompatible'],
  ['limite','summary',()=>429,'busy'],['indisponibilidade','metadata',()=>503,'failed']
])test('rejeita divergência ou falha em '+name,async t=>{
  const calls=fixture(t,(k,d,_,h)=>k===key?edit(d,h):undefined);
  await assert.rejects(run(),fail(issue));assert.equal(calls.filter(x=>x==='states').length,key==='metadata'?0:1);
});

for (const [denied,code,issue] of [['summary',401,'expired'],['tilejson',403,'denied']]){
  test('recusa de '+denied+' prevalece sobre falha simultânea',async t=>{
    fixture(t,key=>key===denied?code:['summary','tilejson'].includes(key)?503:undefined);
    await assert.rejects(run(),fail(issue));
  });
  test('recusa de '+denied+' interrompe a outra leitura pendente',async t=>{
    fixture(t,key=>key===denied?code:undefined);
    const send=globalThis.fetch;
    let aborted=false;
    globalThis.fetch=(url,init)=>url.includes(denied==='summary'?'tilejson?':'summary?')
      ?new Promise((_,reject)=>init.signal.addEventListener('abort',()=>{aborted=true;reject(init.signal.reason)}))
      :send(url,init);
    await assert.rejects(run(),fail(issue));assert.ok(aborted);
  });
}
test('expiração entre as leituras leva a uma única nova seleção',async t=>{
  let tick=Date.now();
  t.mock.method(Date,'now',()=>tick);
  const calls=fixture(t,(k,_,n)=>{if(k==='tilejson'&&n===1)tick+=3601000});
  const v=await run();
  assert.equal(v.summary.state_id.at(-1),'2');assert.equal(calls.length,10);
});

for(const key of ['metadata','states','summary','tilejson']){
  test('não aceita campos extras em '+key,async t=>{
    fixture(t,(k,d)=>{if(k===key)d.extra='incompatível'});
    await assert.rejects(run(),fail('invalid'));
  });
}
test('rejeita indicador não previsto no município',async t=>{
  fixture(t,(k,d)=>{if(k==='metadata')d.regions[0].extra=123});
  await assert.rejects(run(),fail('invalid'));
});

test('a renovação de MVT e resumo compartilha a única recriação autorizada',async t=>{
  const calls=fixture(t,key=>key==='summary'?410:undefined);
  const renewal={used:true};
  await assert.rejects(prepareTerritory(scope,entry,new AbortController().signal,()=>{},renewal),fail('stale'));
  assert.deepEqual(calls,['catalog','metadata','states','summary','tilejson']);
});
test('a nova autorização para MVT interrompe a leitura se o catálogo recusar acesso',async t=>{
  const calls=fixture(t,key=>key==='catalog'?404:undefined);
  await assert.rejects(prepareTerritory(scope,entry,new AbortController().signal,()=>{},{used:true}),fail('denied'));
  assert.deepEqual(calls,['catalog']);
});
test('a renovação do resumo consome também a tentativa da camada',async t=>{
  const calls=fixture(t,(key,_,n)=>n===1&&key==='summary'?410:undefined);
  const renewal={used:false};
  const value=await prepareTerritory(scope,entry,new AbortController().signal,()=>{},renewal);
  assert.equal(renewal.used,true);
  assert.equal(calls.filter(k=>k==='states').length,2);
  assert.equal(value.source.state_id,value.summary.state_id);
});

const filteredScope={...scope,canFilter:true};
const filter={dataIds:['ibge-se-01'],fieldNames:['populacao'],type:'range',enabled:true,value:[580,600]};
const filtered=(rules=[filter])=>prepareTerritory(filteredScope,entry,new AbortController().signal,()=>{},{used:false},rules);
test('edição de filtros exige permissão antes do primeiro pedido',async t=>{
  const calls=fixture(t);
  await assert.rejects(prepareTerritory(scope,entry,new AbortController().signal,()=>{},undefined,[filter]),fail('denied'));
  await assert.rejects(filtered([{...filter,value:[2,1]}]),fail('invalid'));
  assert.deepEqual(calls,[]);
});
test('renovação preserva a consulta original mesmo se o controle já mudou',async t=>{
  const rule=structuredClone(filter);
  const calls=fixture(t,(key,d,n)=>{
    if(key==='metadata')rule.value[0]=90;
    if(key==='summary'){if(n===1)return 410;d.count=40}
  },true);
  const selected=await filtered([rule]);
  assert.equal(selected.summary.count,40);
  assert.equal(selected.analysis.filters.populacao.min,580);
  assert.equal(calls.filter(x=>x==='states').length,2);
});
for(const [name,count,empty,ok] of [
  ['vazio legítimo',0,true,true],['falso vazio',0,false,false],['somas ausentes',40,true,false],
  ['excede o catálogo',1364,false,false],['negativo',-1,false,false],['fracionário',2.5,false,false]
])test('resumo filtrado · '+name, async t=>{
  fixture(t,(key,d)=>{
    if(key==='summary'){
      d.count=count;
      if(empty)Object.assign(d,{populacao:null,domicilios:null,area_km2:null,densidade:null});
    }
  },true);
  if(ok)assert.equal((await filtered()).summary.count,0);
  else await assert.rejects(filtered(),fail('invalid'));
});
