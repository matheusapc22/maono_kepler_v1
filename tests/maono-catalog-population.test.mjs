import {test} from 'node:test';
import assert from 'node:assert/strict';
import {populationDomain,populationFilter,populationRules,POPULATION_INDEX} from '../src/pages/Kepler/components/maono-map-shell/population-filter.ts';
import {compileSelection} from '../src/pages/Kepler/components/maono-map-shell/territory-filters.ts';
const domain=[0,1900],range=[500,600],query=filter=>compileSelection({dataset:'setores',revision:'piloto'},populationRules(filter)).analysis;
test('a faixa usa metadados de população, sem ler linhas locais',()=>{
  assert.deepEqual(populationDomain({metadata:{fields:[{name:'domicilios',min:1,max:10},{name:'populacao',min:0,max:1900}]}}),domain);
  assert.throws(()=>populationDomain({metadata:{fields:[]}}));
});
test('mesma identidade da condição e índice apartado de CSV e GeoJSON',()=>{
  const a=populationFilter(domain,range),b=populationFilter(domain,[580,600]);
  assert.equal(a.id,b.id);assert.deepEqual(a.dataIds,['ibge-se-01']);assert.equal(a.index,POPULATION_INDEX);
  assert(a.index<0);assert.equal(a.type,'range');assert.equal(a.step,1);
  assert.deepEqual(query(a).filters,{populacao:{min:500,max:600}});
  assert.deepEqual(query(b).filters,{populacao:{min:580,max:600}});
});
test('criar, desativar, limpar ou remover recupera o território inteiro',()=>{
  const all={dataset:'setores',revision:'piloto',mode:'territory'};
  const off=populationFilter(domain,range,false);
  for(const v of [off,null,populationFilter(domain)])assert.deepEqual(query(v),all);
  assert.deepEqual(query(populationFilter(domain,off.value,true)).filters,{populacao:{min:500,max:600}});
});
test('limites iguais válidos, valores fora do domínio e frações recusados',()=>{
  assert.equal(query(populationFilter(domain,[0,0])).filters.populacao.max,0);
  for(const v of [[0,2000],[1,0],[-1,0],[0.1,1],[0,null],['1',3],[500],[0,600,900]])assert.throws(()=>populationFilter(domain,v));
});
test('a consulta não muda ao editar o rascunho',()=>{
  const v=[500,600],filter=populationFilter(domain,v);v[0]=580;
  assert.equal(query(filter).filters.populacao.min,500);
});
