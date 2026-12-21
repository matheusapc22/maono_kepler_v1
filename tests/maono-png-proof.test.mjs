import {test} from "node:test";
import assert from "node:assert/strict";
import {tilePlan,validProof,sendPng} from "../src/pages/Kepler/components/maono-map-shell/png-proof.ts";

const a={x:405,y:542,z:10},b={x:406,y:542,z:10};
const full={features:[{properties:{cd_setor:"280670105000129"}}]},blank={features:[]};
const tile=(index,content)=>({index,content,isLoaded:true});
function loaded(){
  const plan=tilePlan([a,b]);
  plan.receive(b,blank);plan.receive(a,full);
  return plan;
}
function proof(panel=0){
  const plan=loaded();
  plan.select([tile(b,blank),tile(a,full)]);
  return plan.confirm(panel,2);
}
test("a ordem de chegada não altera os blocos exigidos nem os vazios",()=>{
  const keys=["10/405/542","10/406/542"];
  assert.deepEqual(proof(),{panel:0,required:keys,received:keys,drawn:keys,empty:[keys[1]],frame:2});
});
test("um plano sem interseção precisa de confirmação explícita do painel",()=>{
  const plan=tilePlan([]);
  assert(!plan.ready());assert.throws(()=>plan.confirm(0,1));
  plan.select([]);assert(plan.ready());assert.deepEqual(plan.confirm(0,1).drawn,[]);
});
test("respostas completas não substituem os blocos desenhados",()=>{
  const plan=loaded();assert(!plan.ready());assert.throws(()=>plan.confirm(0,1));
});
test("mesma contagem não substitui identidade da resposta",()=>{
  const plan=loaded();assert.throws(()=>plan.select([tile(a,structuredClone(full)),tile(b,blank)]));
});
test("invalida descarte do conteúdo entre a seleção dos blocos e o desenho",()=>{
  const t=tile(a,full),plan=loaded();plan.select([t,tile(b,blank)]);assert(plan.ready());
  t.content=null;assert(!plan.ready());assert.throws(()=>plan.confirm(0,2));
});
test("recusa coordenadas repetidas no plano",()=>assert.throws(()=>tilePlan([a,a])));
for(const [key,index] of Object.entries({negativo:{...a,x:-1},fracionario:{...a,y:0.5},fora:{...a,x:1024},zoom:{...a,z:19},nulo:{...a,x:null}}))
  test("índice inválido em "+key,()=>assert.throws(()=>tilePlan([index])));
test("recusa resposta de outro enquadramento",()=>assert.throws(()=>tilePlan([a]).receive(b,full)));
test("recusa resposta duplicada",()=>assert.throws(()=>loaded().receive(a,full)));
test("objeto sem feições não é um bloco 204",()=>assert.throws(()=>tilePlan([a]).receive(a,{})));
for(const [label,tiles] of Object.entries({
  "vazio indevido":[], "faltante":[tile(a,full)], "duplicado":[tile(a,full),tile(a,full)],
  "ainda carregando":[tile(a,full),{...tile(b,blank),isLoaded:false}],
  "falha marcada como carregada":[tile(a,full),tile(b,null)],
  "excedente":[tile(b,blank),tile(a,full),tile({...a,y:543},blank)]
})) test("não congela quadro com bloco "+label,()=>assert.throws(()=>loaded().select(tiles)));
test("exige quadro novo após carregamento",()=>{
  const plan=loaded();plan.select([tile(a,full),tile(b,blank)]);assert.throws(()=>plan.confirm(0,0));
});
test("dois painéis exigem comprovação de ambas as câmeras",()=>{
  assert(validProof({panels:2},[proof(),proof(1)]));
  assert(!validProof({panels:2},[proof()]));assert(!validProof({panels:2},[proof(),proof()]));
});
const bytes=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=","base64");
function setup(){
  const owner=new AbortController(),log=[];
  const file=new Blob([bytes],{type:"image/png"});
  const job={signal:owner.signal,current:()=>true,frame:{width:1,height:1,panels:1},coverage:[proof()],
    encode:async()=>{log.push("encode");return file;},
    authorize:async()=>{log.push("check");return "ready";},
    deliver:blob=>{assert.equal(blob,file);log.push("click");}};
  return {owner,log,job,file};
}
test("confirma o acesso depois de codificar e só então entrega o arquivo",async()=>{
  const {job,log}=setup();assert.equal(await sendPng(job),"ready");assert.deepEqual(log,["encode","check","click"]);
});
for(const reason of ["failed","denied","expired","unavailable"])
  test("não baixa após resposta "+reason,async()=>{
    const {job,log}=setup();job.authorize=async()=>reason;
    assert.equal(await sendPng(job),reason);assert.deepEqual(log,["encode"]);
  });
for(const stage of ["antes","codificação","autorização"])
  test("descarta cancelamento em "+stage,async()=>{
    const {job,owner,log,file}=setup();
    if(stage==="antes")owner.abort();
    if(stage==="codificação")job.encode=async()=>{owner.abort();return file;};
    if(stage==="autorização")job.authorize=async()=>{owner.abort();return "ready";};
    assert.equal(await sendPng(job),"changed");assert(!log.includes("click"));
  });
for(const [label,mutate] of Object.entries({
  "câmera ou filtro":job=>job.current=()=>false,
  "bloco ausente":job=>job.coverage[0].drawn.pop(),
  "quadro antigo":job=>job.coverage[0].frame=0,
  "resposta estranha":job=>job.coverage[0].received[0]="10/1/1",
  "vazio estranho":job=>job.coverage[0].empty.push("9/0/1"),
  "painel":job=>job.coverage[0].panel=1
}))test("valida novamente antes do clique após mudança de "+label,async()=>{
  const {job,log}=setup();job.authorize=async()=>{mutate(job);return "ready";};
  assert.equal(await sendPng(job),"changed");assert.deepEqual(log,["encode"]);
});
for(const [label,update] of Object.entries({
  "tipo":job=>job.encode=async()=>new Blob([bytes],{type:"image/jpeg"}),
  "truncado":job=>job.encode=async()=>new Blob([bytes.slice(0,16)],{type:"image/png"}),
  "assinatura":job=>job.encode=async()=>new Blob([Buffer.alloc(48)],{type:"image/png"}),
  "largura":job=>job.frame.width=2,"altura":job=>job.frame.height=2
}))test("bloqueia PNG inválido por "+label,async()=>{
  const {job,log}=setup();update(job);await assert.rejects(sendPng(job),/PNG_/);
  assert(!log.includes("check"));assert(!log.includes("click"));
});
