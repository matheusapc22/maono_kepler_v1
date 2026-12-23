import test from "node:test";
import assert from "node:assert/strict";
import {loadSectorTile, tileUrl} from "../src/pages/Kepler/components/maono-map-shell/ibge-tiles.ts";
import {ibgeRef, IBGE_ID, hasIbge} from "../src/pages/Kepler/components/maono-map-shell/ibge-id.ts";
const template="/api/projects/teste/lab-tiles/tiles/setores/{z}/{x}/{y}.mvt?revision=pilot&state_id=abc";
const index={x:1624,y:2173,z:12};
const selection={source:{tiles:[template],revision:"pilot",state_id:"abc"},expiresAt:Date.now()+100000};
test("o vínculo temporário exige a referência estável e o tipo de base",()=>{
  const marker={nativeDatasetId:IBGE_ID,count:1363,analysis:{dataset:"setores"}};
  const table={metadata:{maonoLab:marker}};
  assert.equal(ibgeRef(table),marker);
  assert.ok(hasIbge({[IBGE_ID]:table}));
  assert.ok(!hasIbge({[IBGE_ID]:{}}));assert.ok(!hasIbge(null));
  assert.ok(!hasIbge({a:table}));
});
test("grade XYZ respeita a origem, os eixos e os limites do piloto",()=>{
  assert.match(tileUrl(template,index),/setores\/12\/1624\/2173\.mvt\?revision=pilot&state_id=abc$/);
  for(const invalid of [{x:-1},{z:19},{y:4096},{x:2.3},{z:-1}])assert.throws(()=>tileUrl(template,{...index,...invalid}));
  for(const z of [0,18])assert.ok(tileUrl(template,{z,x:0,y:2**z-1}));
});
function simulate(t,status=204,extra={}){
  let n=0;
  t.mock.method(globalThis,'fetch',async(path,init)=>{
    n++;
    assert.equal(path,tileUrl(template,index));
    assert.equal(init.mode,'same-origin');assert.equal(init.credentials,'same-origin');
    assert.equal(init.cache,'no-store');assert.equal(init.redirect,'error');
    return new Response(null,{status,headers:{'Cache-Control':'no-store','X-State-Id':'abc',
      'X-Dataset-Revision':'pilot','X-Feature-Count':'0','Content-Type':'application/vnd.mapbox-vector-tile',...extra}});
  });
  return ()=>n;
}
const run=(value=selection,signal=new AbortController().signal)=>loadSectorTile(value,{index},signal);
test("tile vazio é válido e não troca o resumo territorial",async t=>{
  const n=simulate(t);const data=await run();
  assert.deepEqual(data.features,[]);assert.equal(n(),1);
});
for(const [name,status,headers,issue] of [
  ['estado divergente',204,{'X-State-Id':'xyz'},'invalid'],
  ['revisão divergente',204,{'X-Dataset-Revision':'old'},'invalid'],
  ['tipo incorreto',204,{'Content-Type':'text/html'},'invalid'],
  ['contagem divergente',204,{'X-Feature-Count':'3'},'invalid'],
  ['cache impróprio',204,{'Cache-Control':'public'},'invalid'],
  ['tamanho excessivo',200,{'Content-Length':'4194305'},'invalid'],
  ['MVT sem corpo',200,{},'invalid'],
  ['sessão encerrada',401,{},'expired'],['acesso revogado',403,{},'denied'],
  ['expiração',410,{},'stale'],['conflito',409,{},'incompatible'],['indisponibilidade',503,{},'failed']
])test('interrompe a leitura em caso de '+name,async t=>{
  simulate(t,status,headers);await assert.rejects(run(),e=>e.issue===issue);
});
test("fontes removidas ou vencidas não consultam a API",async t=>{
  const n=simulate(t);
  await assert.rejects(run({...selection,expiresAt:1}),e=>e.issue==='stale');
  await assert.rejects(run(selection,AbortSignal.abort()),e=>e.name==='AbortError');
  assert.equal(n(),0);
});
