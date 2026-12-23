import test from "node:test";
import assert from "node:assert/strict";
import { checkPngAccess, pngSubject } from "../src/pages/Kepler/components/maono-map-shell/png-export.ts";
import { IBGE_REVISION as revision } from "../src/pages/Kepler/components/maono-map-shell/maono-catalog.ts";
import { IBGE_ID } from "../src/pages/Kepler/components/maono-map-shell/ibge-id.ts";

const target={organizationId:1,projectId:2,slug:"map",revision};
const body={allowed:true,organizationId:1,projectId:2,revision};
const idle={status:"idle"},absent={status:"absent"};
const points={"golden-points":{}};
function live(count=239){
  const meta={revision},mount="first",key="k";
  const subject={nativeDatasetId:IBGE_ID,mount,count,analysis:{dataset:"setores",revision}};
  const datasets={...points,[IBGE_ID]:{metadata:{maonoLab:subject}}};
  const choice={status:"ready",mount,key,input:{metadata:{...meta}}};
  const view={status:"ready",mount,value:{summary:{count,...meta,state_id:"a"},
    analysis:{...meta},metadata:{...meta},source:{...meta,state_id:"a"},expiresAt:2000}};
  return {datasets,choice,view};
}
const check=({datasets,choice,view},now=1500)=>pngSubject(datasets,{labTiles:{version:1}},choice,view,now);
test("apenas projetos locais com conteúdo entram na janela nativa",()=>{
  assert.deepEqual(pngSubject(points,undefined,absent,idle,0),{kind:"local",revision:"local"});
  for(const map of [undefined,{}, {...points,[IBGE_ID]:{}}])
    assert.equal(pngSubject(map,undefined,absent,idle,0),null);
  for(const ext of ["labTiles","labTilesPanel","labTilesPresentation"])
    assert.equal(pngSubject(points,{[ext]:null},absent,idle,0),null);
  for(const status of ["pending","unavailable"])
    assert.equal(pngSubject(points,undefined,{status},idle,0),null);
});
for (const count of [0,1,239,1363]) test("seleção confirmada de "+count+" setores exige a rota do IBGE",()=>{
  const model=live(count),original=structuredClone(model);
  const value=check(model);
  assert.deepEqual(value,{kind:"ibge",revision,count,expiresAt:2000,mount:"first",key:"k"});
  assert.deepEqual(model,original);
  assert(!JSON.stringify(value).includes("state_id"));
});
for(const [name,change] of [
  ["titular diferente",m=>m.view.mount="other"],["sem montagem",m=>delete m.datasets[IBGE_ID]],
  ["fonte de outra revisão",m=>m.view.value.source.revision="other"],
  ["regra de outra revisão",m=>m.choice.input.metadata.revision="other"],
  ["resumo de outra revisão",m=>m.view.value.summary.revision="other"],
  ["consulta antiga",m=>m.view.value.summary.state_id="b"],
  ["sem prazo",m=>m.view.value.expiresAt=NaN],
  ["resumo inválido",m=>m.view.value.summary.count=-1],
  ["contagens divergentes",m=>m.view.value.summary.count=100],
  ["filtro pendente",m=>m.choice.status="pending"],
  ["camada interrompida",m=>m.view.status="interrupted"],
  ["sem autorização",m=>m.choice.status="unavailable"],
])test("não permite captura com "+name,()=>{
  const model=live();change(model);assert.equal(check(model),null);
});
test("a validade termina no instante exato e não transforma a seleção em vazia",()=>{
  assert.equal(check(live(),2000),null);assert.equal(check(live(),2001),null);
});
const ok=(doc=body,cache="no-store")=>Response.json(doc,{headers:{"Cache-Control":cache}});
test("envia apenas projeto, organização e revisão com verificação em cada clique",async()=>{
  const signal=new AbortController().signal;
  let calls=0;
  const request=async(url,opts)=>{
    assert.equal(url,"/api/projects/map/lab-tiles/png?organizationId=1&projectId=2&revision="+revision);
    assert.deepEqual(opts,{signal,credentials:"same-origin",mode:"same-origin",cache:"no-store",redirect:"error"});
    return ++calls===1?ok():new Response(null,{status:403});
  };
  assert.equal(await checkPngAccess(target,signal,request),"ready");
  assert.equal(await checkPngAccess(target,signal,request),"denied");
  assert.equal(calls,2);
});
test("o controle local envia sua própria revisão e não aceita confirmação remota",async()=>{
  const signal=new AbortController().signal;
  const subject={...target,revision:"local"};
  assert.equal(await checkPngAccess(subject,signal,async()=>ok()),"failed");
  assert.equal(await checkPngAccess(subject,signal,async()=>ok({...body,revision:"local"})),"ready");
});
for(const [code,status] of [[401,"expired"],[403,"denied"],[404,"unavailable"],[409,"unavailable"],[503,"failed"]])
  test("trata HTTP "+code+" sem expor o corpo",async()=>{
    assert.equal(await checkPngAccess(target,new AbortController().signal,async()=>new Response("private",{status:code})),status);
  });
test("valida a forma, o escopo e a política de cache da confirmação",async()=>{
  const signal=new AbortController().signal;
  for(const doc of [{allowed:1},{projectId:3},{organizationId:2},{revision:"other"},{extra:"x"}])
    assert.equal(await checkPngAccess(target,signal,async()=>ok({...body,...doc})),"failed");
  assert.equal(await checkPngAccess(target,signal,async()=>ok(body,"public")),"failed");
  assert.equal(await checkPngAccess(target,signal,async()=>new Response("not-json")),"failed");
  assert.equal(await checkPngAccess(target,signal,async()=>{throw Error("offline")}),"failed");
});
test("não faz requisição para um destino inválido",async()=>{
  let calls=0;
  for(const change of [{slug:"../a"},{organizationId:0},{projectId:NaN},{revision:"outro"}])
    assert.equal(await checkPngAccess({...target,...change},new AbortController().signal,async()=>{calls++;return ok()}),"unavailable");
  assert.equal(calls,0);
});
test("resposta tardia após fechar o diálogo não libera a exportação",async()=>{
  const controller=new AbortController();
  const req=async()=>{controller.abort();return ok()};
  await assert.rejects(checkPngAccess(target,controller.signal,req),{name:"AbortError"});
});
