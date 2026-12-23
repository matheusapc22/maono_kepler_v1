import {test} from "node:test";
import assert from "node:assert/strict";
import {PNG_TIMEOUT_MS,pngAttempt,pngContext,pngDeadline} from "../src/pages/Kepler/components/maono-map-shell/png-cancellation.ts";
import {sendPng} from "../src/pages/Kepler/components/maono-map-shell/png-proof.ts";
import {checkPngAccess} from "../src/pages/Kepler/components/maono-map-shell/png-export.ts";

function fakeClock(start=0) {
  let seq=0;
  const tasks=new Map();
  const clock={
    time:start,
    now:()=>clock.time,
    schedule(callback,ms){tasks.set(++seq,{callback,due:clock.time+ms});return seq;},
    clear:id=>tasks.delete(id),
    pending:()=>tasks.size,
    tick(now){
      clock.time=now;
      for(const [id,task] of tasks)if(task.due<=now){tasks.delete(id);task.callback();}
    }
  };
  return clock;
}
test("a autorização e o desenho iniciais compartilham o mesmo prazo de 30 segundos",()=>{
  const before=performance.now(),end=pngDeadline();
  assert.equal(PNG_TIMEOUT_MS,30000);
  assert(before+30000<=end && end<=performance.now()+30000);
  const clock=fakeClock(9851),events=[];
  const owner=pngAttempt(30000,()=>events.push("timeout"),clock);
  owner.signal.addEventListener("abort",()=>events.push("abort"));
  clock.tick(29999);
  assert(owner.valid());assert(!owner.signal.aborted);
  clock.tick(30000);
  assert(!owner.valid());assert(owner.signal.aborted);
  assert.deepEqual(events,["abort","timeout"]);
  assert.equal(clock.pending(),0);
  owner.cancel();owner.finish();clock.tick(50000);
  assert.deepEqual(events,["abort","timeout"]);
});
test("o relógio vence a resposta tardia mesmo se o timer ainda não foi processado",()=>{
  const clock=fakeClock(100),events=[];
  const owner=pngAttempt(30100,()=>events.push("timeout"),clock);
  clock.time=30100;
  assert(!owner.valid());assert(owner.signal.aborted);
  clock.tick(31000);
  assert.deepEqual(events,["timeout"]);assert.equal(clock.pending(),0);
});
test("uma tentativa já vencida não inicia a captura",()=>{
  const clock=fakeClock(30001);
  let count=0;
  const owner=pngAttempt(30000,()=>count++,clock);
  assert(!owner.valid());assert.equal(count,1);
  assert(owner.signal.aborted);assert.equal(clock.pending(),0);
});
for(const action of ["cancel","finish"])test("limpa o timer ao sair por "+action,()=>{
  const clock=fakeClock();
  const owner=pngAttempt(30000,()=>assert.fail("prazo obsoleto"),clock);
  owner[action]();owner[action]();
  assert.equal(clock.pending(),0);
  assert.equal(owner.signal.aborted,action==="cancel");
  clock.tick(40000);
  assert(!owner.valid());
});
test("o prazo interrompe inclusive uma requisição de autorização em andamento",async()=>{
  const clock=fakeClock(),owner=pngAttempt(30000,()=>{},clock);
  const pending=checkPngAccess({slug:"map",organizationId:1,projectId:1,revision:"local"},owner.signal,
    (_,{signal})=>new Promise((_,reject)=>signal.addEventListener("abort",()=>reject(signal.reason),{once:true})));
  clock.tick(30000);
  await assert.rejects(pending,{name:"AbortError"});
  assert.equal(clock.pending(),0);
});
function fixture(){
  const map={
    mapState:{width:1376,height:900,longitude:-37.27,latitude:-10.99,zoom:10,pitch:0,bearing:0},
    visState:{layerOrder:["ibge","points"],layers:[],layerData:[],splitMaps:[],datasets:{ibge:{}},filters:[]},
    mapStyle:{styleType:"dark",backgroundColor:[1,2,3]},
  };
  const subject={kind:"ibge",revision:"v1",mount:"m",key:"R02",count:239,expiresAt:100000};
  const state={subject,project:"map",session:1,visible:true,root:{demo:{keplerGl:{map}}}};
  const current=pngContext(()=>state.root,subject,()=>state.subject,()=>state.project==="map" && state.session===1 && state.visible);
  return {map,state,current};
}
for(const [key,change] of Object.entries({
  câmera:({map})=>map.mapState.longitude+=.1,
  dimensão:({map})=>map.mapState.width-=1,
  ordem:({map})=>map.visState.layerOrder.reverse(),
  filtro:({map})=>map.visState.filters=[{enabled:true}],
  setores:({state})=>state.subject={...state.subject,key:"R03",count:1},
  "seleção de mesma contagem":({state})=>state.subject={...state.subject,key:"R02b"},
  "renovação da base":({state})=>state.subject={...state.subject,mount:"updated"},
  fundo:({map})=>map.mapStyle.backgroundColor=[4,5,6],
  projeto:({state})=>state.project="map2",
  sessão:({state})=>state.session++,
  aba:({state})=>state.visible=false,
  desmontagem:({state})=>state.root={},
}))test("invalida a tentativa na mudança de "+key,()=>{
  const fixture1=fixture();
  assert(fixture1.current());
  change(fixture1);
  assert(!fixture1.current());
});
test("retornar à mesma câmera não reativa a captura anterior",()=>{
  const {map,current}=fixture();
  map.mapState.zoom++;
  assert(!current());
  map.mapState.zoom--;
  assert(!current());
  assert(fixture().current());
});
test("mudanças no cursor não alteram a cena do PNG",()=>{
  const {map,current}=fixture();
  map.visState.hoverInfo={x:10,y:100};
  assert(current());
});
const file=new Blob([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=","base64")],{type:"image/png"});
function job(owner,delivered){
  return {signal:owner.signal,current:owner.valid,frame:{width:1,height:1,panels:1},
    coverage:[{panel:0,frame:1,required:[],received:[],drawn:[],empty:[]}],
    encode:async()=>file,authorize:async()=>"ready",deliver:f=>delivered.push(f)};
}
for(const stage of ["encode","authorize"])test("uma resposta tardia em "+stage+" não duplica o download da nova tentativa",async()=>{
  const clock=fakeClock(),delivered=[];
  const first=pngAttempt(30000,()=>{},clock);
  const started=Promise.withResolvers(),held=Promise.withResolvers();
  const running=sendPng({...job(first,delivered),[stage]:async()=>{
    started.resolve();
    await held.promise;
    return stage==="encode"?file:"ready";
  }});
  await started.promise;
  clock.tick(30000);
  const retry=pngAttempt(60000,()=>assert.fail("nova tentativa expirou"),clock);
  assert.equal(await sendPng(job(retry,delivered)),"ready");
  retry.finish();
  held.resolve();
  assert.equal(await running,"changed");
  assert.deepEqual(delivered,[file]);
  assert.equal(clock.pending(),0);
});
test("o clique final é recusado após 30 s mesmo que o servidor responda 200",async()=>{
  const clock=fakeClock(),delivered=[];
  const owner=pngAttempt(30000,()=>{},clock);
  const result=await sendPng({...job(owner,delivered),authorize:async()=>{clock.time=30005;return "ready";}});
  assert(owner.signal.aborted);
  assert.equal(result,"changed");assert.deepEqual(delivered,[]);
});
