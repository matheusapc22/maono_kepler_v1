import test from 'node:test';
import assert from 'node:assert/strict';
import {catalogScope, readCatalog, matchesQuery} from '../src/pages/Kepler/components/maono-map-shell/maono-catalog.ts';
import {IBGE_PILOT as base} from '../functions/_lib/lab-tiles-catalog.js';

const session={authenticated:true,user:{id:1},health:'healthy',activeOrganization:{id:3},loading:false,switchingOrganization:false};
const map={mode:'editor',capabilities:{importData:true},project:{id:5,slug:'qa'},organization:{id:'3'},allowed:true,version:4};
const ready=(s={},p={},slug='qa',logout=false)=>catalogScope(true,{...session,...s},{...map,...p},slug,logout);
test('o acesso local exige ator, organização, projeto salvo e permissão de importar',()=>{
  assert.equal(catalogScope(false,session,map,'qa',false).status,'off');
  assert.equal(ready().status,'ready');
  assert.equal(ready({},{mode:'create',project:null}).status,'draft');
  for(const s of [{user:null},{authenticated:false},{activeOrganization:null},{health:'degraded'},{loading:true},{switchingOrganization:true},{activeOrganization:{id:4}}])assert.equal(ready(s).status,'blocked');
  for(const c of [{mode:'viewer'},{capabilities:{importData:false}},{allowed:false},{project:null},{organization:null}])assert.equal(ready({},c).status,'blocked');
  assert.equal(ready({}, {},'outro').status,'blocked');
  assert.equal(ready({}, {},'qa',true).status,'blocked');
  for(const c of [ready({user:{id:7}}),ready({},{version:8}),ready({},{project:{...map.project,id:6}})])assert.notEqual(c.generation,ready().generation);
});
test('busca local ignora acentos, caixa e ordem das palavras',()=>{
  for(const value of ['sao cristovao','Aracaju','2022 IBGE','  POPULACAO  ','densidade','setores'])assert(matchesQuery(base,value));
  assert(!matchesQuery(base,'fora do recorte'));
});
test('somente o slug viaja e os retornos divergentes não exibem ficha',async t=>{
  let status=200,body={ok:true,datasets:[base]};
  const ctrl=new AbortController();
  const request=()=>readCatalog('qa',ctrl.signal);
  const real=globalThis.fetch;
  t.after(()=>{globalThis.fetch=real});
  globalThis.fetch=async(url,opts)=>{
    assert.equal(url,'/api/projects/qa/lab-tiles/catalog');
    assert.deepEqual(opts,{signal:ctrl.signal,credentials:'same-origin',mode:'same-origin',cache:'no-store',redirect:'error'});
    return Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
  };
  assert.deepEqual((await request()).entry,base);
  for(const [code,expected] of [[401,'expired'],[403,'denied'],[404,'denied'],[409,'incompatible'],[429,'busy'],[503,'failed']]){
    status=code;
    assert.deepEqual(await request(),{status:expected});
  }
  status=200;
  body={ok:true,datasets:[]};
  assert.deepEqual(await request(),{status:'empty'});
  for(const datasets of [[base,base],[{...base,fields:[...base.fields,'renda_media']}],[{...base,revision:'antiga'}],[{...base,url:'indevida'}],[{...base,count:0}],[null]]){
    body={ok:true,datasets};assert.deepEqual(await request(),{status:'incompatible'});
  }
});
