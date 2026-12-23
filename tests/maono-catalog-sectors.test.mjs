import { test } from "node:test";
import assert from "node:assert/strict";
import { sectorRule, sectorField, activeRules, ruleKey, editRules } from "../src/pages/Kepler/components/maono-map-shell/sector-filters.ts";
const entry = {dataset:"setores",revision:"teste"};
const meta = {
  fields:[["populacao",0,1624],["domicilios",0,805],["area_km2",0.003243955057503,66.6931716098723],["densidade",0,77838.3807122173]]
    .map(([name,min,max]) => ({name,min,max})),
  regions:[{code:"2800308"},{code:"2806701"}],
  categories:{situacao:["Urbana","Rural","Sem informação"]},
};
const names=[...meta.fields.map(f=>f.name),"situacao","cd_mun"];
const make=(name,value)=>sectorRule(meta,name,value);
const query=rules=>JSON.parse(ruleKey(entry,rules));
const pop=make("populacao",[500,600]), rural=make("situacao",["Rural"]), city=make("cd_mun",["2800308"]);
test("seis índices reservados e independentes da ordem de criação",()=>{
  const rules=names.map(n=>make(n));
  assert.equal(new Set(rules.map(r=>r.id)).size,6);
  assert.equal(new Set(rules.map(r=>r.index)).size,6);
  assert(rules.every(r=>r.index<0 && sectorField(r.fieldName).index===r.index));
  assert.equal(activeRules(rules).length,0);
  assert.deepEqual(query(rules),query([]));
  assert.throws(()=>query([pop,pop]));
  for(const name of ["constructor","nm_mun","cd_setor","__proto__"]) assert.throws(()=>make(name));
});
test("R02 a R05 e R07 combinam, editam e removem sem alterar o original",()=>{
  const start=[pop,rural];
  const narrow=editRules(meta,start,pop.index,{value:[580,600]});
  assert.deepEqual(query(start).filters.populacao,{min:500,max:600});
  assert.deepEqual(query(narrow),{...entry,mode:"territory",filters:{populacao:{min:580,max:600}},categories:{situacao:["Rural"]}});
  assert.deepEqual(query(editRules(meta,narrow,pop.index,"remove")),query([rural]));
  assert.deepEqual(query(editRules(meta,narrow,rural.index,"remove")).filters.populacao,{min:580,max:600});
  assert.throws(()=>editRules(meta,narrow,0,"remove"));
});
test("desativar, editar e reativar mantém os demais valores e as identidades",()=>{
  const a=[city,pop,rural];
  for (const r of a) {
    const off=editRules(meta,a,r.index,{enabled:false});
    assert.deepEqual(query(off),query(a.filter(x=>x!==r)));
    assert.deepEqual(editRules(meta,off,r.index,{enabled:true}),a);
  }
  const b=editRules(meta,editRules(meta,a,pop.index,{enabled:false}),pop.index,{value:[580,600]});
  assert.equal(query(b).filters,undefined);
  assert.deepEqual(query(editRules(meta,b,pop.index,{enabled:true})).filters.populacao,{min:580,max:600});
});
test("área e densidade preservam frações, unidades e os extremos originais",()=>{
  const area=make("area_km2",[0.01,1]), dens=make("densidade",[1000.25,3000.75]);
  assert.deepEqual(query([area,dens]).filters,{area_km2:{min:0.01,max:1},densidade:{min:1000.25,max:3000.75}});
  assert.deepEqual(make("area_km2").domain,[0.003243955057503,66.6931716098723]);
  assert.throws(()=>make("area_km2",[0,1]));
  assert.throws(()=>make("densidade",[0,Infinity]));
});
test("domicílios e população exigem inteiros no domínio",()=>{
  for(const name of ["populacao","domicilios"]){
    for(const range of [[0.5,1],[-1,2],[15,4],[0,9000],[null,5],["0",1]]) assert.throws(()=>make(name,range));
    assert.deepEqual(query([make(name,[1,1])]).filters[name],{min:1,max:1});
  }
});
test("lista de situações autorizadas e código municipal exclusivo",()=>{
  for(const value of [["Outro"],["Rural","Rural"],[null]]) assert.throws(()=>make("situacao",value));
  for(const value of [["2800308","2806701"],[2800308],["Aracaju"]]) assert.throws(()=>make("cd_mun",value));
  assert.deepEqual(query([make("situacao",["Rural","Urbana"]),city]).categories.situacao,["Urbana","Rural"]);
  assert.deepEqual(query([city]).region,"2800308");
  assert.equal(query([make("cd_mun",[])]).region,undefined);
  assert.deepEqual(query([make("situacao",["Sem informação"])]).categories.situacao,["Sem informação"]);
  assert.throws(()=>sectorRule({...meta,regions:[]},"cd_mun",["2800308"]));
});
test("seis condições simultâneas geram uma análise sem índices nem rótulos do painel",()=>{
  const all=[pop,make("domicilios",[150,250]),make("area_km2",[0.01,1]),make("densidade",[1000,30000]),city,rural];
  assert.deepEqual(query(all),{...entry,mode:"territory",region:"2800308",categories:{situacao:["Rural"]},
    filters:{populacao:{min:500,max:600},domicilios:{min:150,max:250},area_km2:{min:0.01,max:1},densidade:{min:1000,max:30000}}});
});
