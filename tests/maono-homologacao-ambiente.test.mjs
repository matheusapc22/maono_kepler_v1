import assert from 'node:assert/strict';
import { test } from 'node:test';
import { labEnvironment, labRequest, labOrganization, isHttpsOrigin } from '../functions/_lib/lab-tiles-environment.js';
import { labPageAllowed } from '../src/pages/Kepler/components/maono-map-shell/project-save-client.ts';

const app='https://mapas.hml.example.test', api='https://geo.hml.example.test';
const env=Object.freeze({MAONO_RUNTIME_ENV:'preview',MAONO_PREVIEW_MUTATIONS_ENABLED:'true',
 MAONO_PREVIEW_QA_ORG_ID:'1',LAB_TILES_MODE:'homologacao',LAB_TILES_ENABLED:'true',LAB_TILES_SAVE_ENABLED:'true',
 LAB_TILES_APP_ORIGIN:app,LAB_TILES_APPROVED_API_ORIGIN:api,LAB_TILES_ORIGIN:api,LAB_AUTH_AUDIENCE:'maono-homologacao',
 LAB_AUTH_KEYS_JSON:JSON.stringify({qa:'12'.repeat(32)}),LAB_AUTH_ACTIVE_KID:'qa'});
const request=(origin,options)=>new Request(origin+'/api/projects/map/lab-tiles/metadata',options);

test('o domínio aprovado vale apenas para um runtime e organização de teste explícitos',()=>{
 const policy=labRequest(env,request(app));
 assert.equal(policy.api,api);
 assert.equal(policy.write,true);
 assert(labOrganization(policy,1));
 assert(!labOrganization(policy,2));
 assert.equal(labEnvironment({}),null);
 for(const runtime of ['production','unknown','local','PREVIEW',' preview ','homologacao',undefined]){
    assert.equal(labRequest({...env,MAONO_RUNTIME_ENV:runtime},request(app)),null);
 }
});

for (const key of Object.keys(env).filter(k=>!['LAB_TILES_SAVE_ENABLED','MAONO_PREVIEW_MUTATIONS_ENABLED'].includes(k))){
 test('falha fechada na ausência de '+key,()=>{
    const copy={...env}; delete copy[key];
    assert.equal(labEnvironment(copy),null);
 });
}

test('rejeita configuração parcial ou inválida antes de procurar a sessão',()=>{
  for(const change of [
    {LAB_TILES_ENABLED:true},{LAB_TILES_ENABLED:'1'},{LAB_TILES_MODE:'preview'},
    {LAB_TILES_APPROVED_API_ORIGIN:app},{LAB_TILES_APP_ORIGIN:api},
    {LAB_AUTH_KEYS_JSON:'{'},{LAB_AUTH_KEYS_JSON:'{}'},{LAB_AUTH_ACTIVE_KID:'outra'},
    {LAB_AUTH_KEYS_JSON:'{"qa":"indefinida"}'},{LAB_AUTH_AUDIENCE:''},
    ...['0','-1','1.3','2e3','01','+1','9007199254740992'].map(v=>({MAONO_PREVIEW_QA_ORG_ID:v}))]){
       assert.equal(labEnvironment({...env,...change}),null);
    }
});

test('modo de consulta e chave de salvamento são independentes do controle nativo do Preview',()=>{
  assert.equal(labEnvironment({...env,LAB_TILES_SAVE_ENABLED:undefined}).write,false);
  const query=request(app,{method:'POST',headers:{Origin:app}});
  assert(labRequest({...env,LAB_TILES_SAVE_ENABLED:'false'},query));
  for (const value of ['false',undefined]){
    const readOnly={...env,MAONO_PREVIEW_MUTATIONS_ENABLED:value};
    assert.equal(labEnvironment(readOnly).write,false);
    assert.equal(labRequest(readOnly,query),null);
    assert(labRequest(readOnly,request(app)));
  }
});

test('a interface e o servidor concordam quanto às origens HTTPS de homologação',()=>{
 for (const value of [app,api,'https://app-2.example.test','https://qa.exemplo.com.br']){
   assert(isHttpsOrigin(value));
   assert(labPageAllowed(new URL(value).hostname,{mode:'homologacao',origin:value,appOrigin:value}));
 }
 const bad=['https://localhost','https://sub.localhost','https://api.internal','https://map.local','https://test',
  'https://127.0.0.1','https://[::1]','https://10.1.2.3','https://1.2.3.4','https://geo.example.test:443',
  'http://lab.example.test','https://geo.example.test/','https://mapas.hml.example.test:8788',
  'https://usuario@geo.example.test','https://exemplo.test?x','https://exemplo.test#a',
  'https://outro.test/a','https://maiUscula.test','https://.example.test','https://example.test.',
  'https://'+('x'.repeat(64))+'.test','https://*.example.test','https://dois..example.test','',null,undefined];
 for(const value of bad){
    assert.equal(isHttpsOrigin(value),false,String(value));
    assert.equal(labEnvironment({...env,LAB_TILES_ORIGIN:value,LAB_TILES_APPROVED_API_ORIGIN:value}),null);
    const host=String(value).split('://').at(-1).split('/')[0].split(':')[0];
    assert.equal(labPageAllowed(host,{mode:'homologacao',origin:value,appOrigin:value}),false,String(value));
 }
});

test('o navegador não escolhe o destino com cabeçalhos de encaminhamento',()=>{
 const headers={Host:'mapas.hml.example.test','X-Forwarded-Host':'mapas.hml.example.test',Origin:app};
 assert.equal(labRequest(env,request('https://outra.example.test',{headers})),null);
 assert.equal(labRequest(env,request(app,{headers:{'Sec-Fetch-Site':'cross-site'}})),null);
 assert.equal(labRequest(env,request(app,{headers:{Origin:api}})),null);
 for (const method of ['POST','PUT','PATCH','DELETE']){
    assert(!labRequest(env,request(app,{method})));
    assert(labRequest(env,request(app,{method,headers:{Origin:app}})));
 }
});

test('o modo local fica restrito ao computador local e não reutiliza o endereço remoto',()=>{
 const local={MAONO_RUNTIME_ENV:'local',LAB_TILES_ENABLED:'true',LAB_TILES_ORIGIN:'http://127.0.0.1:8100'};
 for(const host of ['localhost','127.0.0.1','[::1]']){
    assert.equal(labRequest(local,request('http://'+host+':8788')).api,local.LAB_TILES_ORIGIN);
 }
 assert.equal(labRequest(local,request(app)),null);
 for(const origin of [api,'http://127.0.0.1:65536','http://localhost:8000','http://127.0.0.1:8000/']){
    assert.equal(labEnvironment({...local,LAB_TILES_ORIGIN:origin}),null);
 }
 assert.equal(labEnvironment({...local,LAB_TILES_MODE:'homologacao'}),null);
});
