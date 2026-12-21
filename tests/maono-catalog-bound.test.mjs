import test from 'node:test';
import assert from 'node:assert/strict';
import {bindReadings} from '../src/pages/Kepler/components/maono-map-shell/bind-readings.ts';
const id='a'.repeat(32), revision='ibge2022-59b893faf81e3951';
function fixture(){
 const owner=new AbortController(),issues=[];
 const metadata={dataset:'setores',revision,fields:[{name:'populacao',min:0,max:1624}]};
 const value={summary:{revision,state_id:id,count:0},metadata,analysis:{revision,dataset:'setores'},
  source:{revision,state_id:id,tiles:['/api/projects/teste/lab-tiles/tiles/setores/{z}/{x}/{y}.mvt?revision='+revision+'&state_id='+id]},
  expiresAt:Date.now()+60000};
 const api=bindReadings('teste',value,owner.signal,err=>{issues.push(err.issue);owner.abort()});
 return {owner,issues,value,api};
}
const signal=()=>new AbortController().signal;
function reply(status){
 const body={state_id:id,revision,field:'populacao',contextual:true,ignored_filter:'populacao',null_count:0,
   interval_rule:'[min,max), com máximo final inclusivo',selected_range:{},bins:[]};
 return Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Dataset-Revision':revision}});
}
test('reutiliza somente a distribuição concluída da seleção atual e descarta ao sair',async t=>{
 const mock=t.mock.method(globalThis,'fetch',async()=>reply(200));
 const first=fixture();
 for(let i=0;i<2;i++)assert.deepEqual(await first.api.histogram('populacao',signal()),{total:0,bins:[]});
 assert.equal(mock.mock.callCount(),1);
 first.owner.abort();
 await assert.rejects(first.api.histogram('populacao',signal()),{name:'AbortError'});
 await fixture().api.histogram('populacao',signal());
 assert.equal(mock.mock.callCount(),2);
});
test('a troca de projeto cancela até respostas que chegam depois da saída',async t=>{
 const wait=Promise.withResolvers();
 const {api,owner,issues}=fixture();
 t.mock.method(globalThis,'fetch',()=>wait.promise);
 const reads=[api.page(0,signal()),api.histogram('populacao',signal())];
 owner.abort();wait.resolve(reply(401));
 for(const read of reads)await assert.rejects(read,{name:'AbortError'});
 assert.deepEqual(issues,[]);
});
test('um 503 não invalida o mapa nem armazena a falha',async t=>{
 let n=0;
 t.mock.method(globalThis,'fetch',async()=>reply(++n===1?503:200));
 const {api,issues}=fixture();
 await assert.rejects(api.histogram('populacao',signal()),{issue:'failed'});
 await api.histogram('populacao',signal());
 assert.deepEqual(issues,[]);assert.equal(n,2);
});
test('o dono recebe uma única invalidação diante de dois retornos de expiração',async t=>{
 t.mock.method(globalThis,'fetch',async()=>reply(410));
 const {api,issues}=fixture();
 const result=await Promise.allSettled([api.page(0,signal()),api.histogram('populacao',signal())]);
 assert(result.every(r=>r.status==='rejected'));assert.deepEqual(issues,['stale']);
});
test('fechar a tabela cancela sua página e preserva a distribuição',async t=>{
 const wait=Promise.withResolvers();
 const {api,owner,issues}=fixture(),page=new AbortController();
 t.mock.method(globalThis,'fetch',url=>url.includes('/table?')?wait.promise:Promise.resolve(reply(200)));
 const read=api.page(0,page.signal);page.abort();wait.resolve(reply(410));
 await assert.rejects(read,{name:'AbortError'});
 assert.equal(owner.signal.aborted,false);
 assert.deepEqual(await api.histogram('populacao',signal()),{total:0,bins:[]});
 assert.deepEqual(issues,[]);
});
