import {test} from "node:test";
import assert from "node:assert/strict";
import {compileSelection} from "../src/pages/Kepler/components/maono-map-shell/territory-filters.ts";
import {IBGE_ID} from "../src/pages/Kepler/components/maono-map-shell/ibge-id.ts";
import {sectorField} from "../src/pages/Kepler/components/maono-map-shell/sector-filters.ts";
import {IBGE_PILOT as entry} from "./fixtures/ibge-pilot.mjs";
const base={dataset:"setores",revision:entry.revision,mode:"territory"};
const compile=(...rules)=>compileSelection(entry,rules);
const rule=(field,value,enabled=true)=>({dataIds:[IBGE_ID],fieldNames:[field],type:["situacao","cd_mun"].includes(field)?"multiSelect":"range",enabled,value});
const pop=rule("populacao",[500,600]),rural=rule("situacao",["Rural"]);
test("no piloto não há UF no editor nem na consulta",()=>{
  assert.equal(sectorField("uf"),null);
  for (const enabled of [false,true]) {
    assert.throws(()=>compile({...rule("uf",["SE"],enabled),type:"multiSelect"}),TypeError);
  }
});
test("zero, frações, igualdade e os quatro intervalos inclusivos",()=>{
  const keys=["populacao","domicilios","area_km2","densidade"];
  const vals=[[0,0],[1,100],[0.05,0.1],[45.1,45.2]];
  const result=compile(...keys.map((k,i)=>rule(k,vals[i])));
  assert.deepEqual(result.analysis,{...base,filters:Object.fromEntries(keys.map((k,i)=>[k,{min:vals[i][0],max:vals[i][1]}]))});
});
test("a limpeza de categorias omite a chave e preserva a faixa",()=>{
  assert.deepEqual(compile(pop,rule("situacao",[])),compile(pop));
  assert.deepEqual(compile(rule("situacao",[])).analysis,base);
});
test("regras desativadas não vão ao servidor e podem ser reativadas",()=>{
  const off={...rural,enabled:false};
  assert.deepEqual(compile(pop,off),{analysis:compile(pop).analysis,disabled:{categories:{situacao:["Rural"]}}});
  assert.deepEqual(compile({...pop,enabled:false},rural),{analysis:compile(rural).analysis,disabled:{filters:{populacao:{min:500,max:600}}}});
  assert.deepEqual(compile(pop,{...off,enabled:true}),compile(pop,rural));
});
test("município usa código de sete dígitos e situação admite múltiplas escolhas",()=>{
  const r=rule("cd_mun",["2806701"]);
  assert.deepEqual(compile(r,rule("situacao",["Rural","Urbana"])).analysis,{...base,region:"2806701",categories:{situacao:["Urbana","Rural"]}});
  assert.deepEqual(compile({...r,enabled:false}),{analysis:base,disabled:{},inactiveRegion:"2806701"});
  assert.deepEqual(compile(rule("cd_mun",[])).analysis,base);
});
test("o editor mantém a autoria das regras e a consulta copia valores",()=>{
  const rules=structuredClone([pop,rural]);
  const result=compile(...rules);
  rules[0].value[0]=100;rules[1].value.pop();
  assert.deepEqual(result,compile(pop,rural));
});
test("regras CSV e GeoJSON não afetam a seleção e permanecem intactas",()=>{
  const other=["csv","geojson"].map(id=>({...pop,dataIds:[id],value:[1,1]}));
  const copy=structuredClone(other);
  assert.deepEqual(compile(other[0],pop,other[1]),compile(pop));
  assert.deepEqual(other,copy);
});
for(const [name,bad] of [
  ["faixa duplicada",[pop,pop]],["camada compartilhada",[{...pop,dataIds:[IBGE_ID,"csv"]}]],
  ["indicador suspenso",[rule("renda_media",[0,20])]],["tipo errado",[{...pop,type:"select"}]],
  ["categoria desconhecida",[rule("situacao",["rural"])]],["repetição",[rule("situacao",["Rural","Rural"])]],
  ["dois municípios",[rule("cd_mun",["2806701","2800308"])]],["município numérico",[rule("cd_mun",[2800308])]],
  ["ordem",[rule("populacao",[600,500])]],["nulo",[rule("populacao",[null,10])]],
  ["texto",[rule("populacao",["0",2])]],["NaN",[rule("populacao",[NaN,2])]],["infinito",[rule("populacao",[1,Infinity])]]
])test("recusa "+name,()=>assert.throws(()=>compile(...bad),TypeError));
