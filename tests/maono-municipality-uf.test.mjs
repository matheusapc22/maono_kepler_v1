// node --experimental-strip-types --test tests/maono-municipality-uf.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import React from 'react';
import renderer from 'react-test-renderer';
import ts from 'typescript';

process.env.MAONO_PROJETO_BR = '1';
const panel = new URL('../src/pages/Kepler/components/maono-layer-panel/',import.meta.url);
const load = file => import(new URL(file + '.ts',panel));
const values = await load('filters/municipality-values');
const { municipalityIndex, matchingMunicipalities, splitMunicipalities, municipalitySelectionLabel } = values;
const territory = await load('../maono-map-shell/territory-filters');
const { municipalities, stateCodes } = territory;
const sectors = await load('../maono-map-shell/sector-filters');
const domain = Object.keys(municipalities);
const metadata = { regions: domain.map(code=>({code})),categories:{uf:stateCodes} };
const mg = '3107109', es = '3201001', sp = '3550308';
const picks = (index,text) => matchingMunicipalities(index,text).map(item=>item.code);

test('O índice usa a união de UFs ativas, sem modificar os 5.570 códigos originais', () => {
  const source = Object.freeze([...domain]);
  for (const [ufs,total] of [[undefined,5570],[[],5570],[stateCodes,5570],[['MG'],853],
    [['SP'],645],[['MG','SP'],1498],[['SE'],75],[['DF'],1]]) {
    const index = municipalityIndex(source,ufs);
    assert.equal(index.length,total);
    assert.equal(new Set(picks(index,'')).size,total);
    if(ufs?.length) assert.ok(index.every(item=>ufs.includes(item.uf.toUpperCase())));
  }
  assert.deepEqual(source,domain);
  assert.deepEqual(municipalityIndex([mg,es,sp],['ES','MG']).map(item=>item.code),[es,mg]);
});

test('Nome, prefixo, código completo ou sigla fora do recorte não devolvem opções',()=>{
  const index = municipalityIndex(domain,['MG','SP']);
  assert.deepEqual(picks(index,'boa esperança'),[mg,'3506706']); // Boa Esperança do Sul, SP
  assert.deepEqual(picks(index,'mg boa esperanca'),[mg]);
  assert.deepEqual(picks(index,'Boa Esperança MG'),[mg]);
  assert.deepEqual(picks(index,'3107109'),[mg]);
  assert.ok(picks(index,'31').every(code=>code.startsWith('31')));
  assert.equal(picks(index,'sp').length,645);
  for(const text of ['ES','Boa Esperança ES','ES Boa Esperança',es,'32','Aracaju','2800308']) {
    assert.deepEqual(picks(index,text),[],text);
  }
});

test('Avisos do resumo distinguem cidades mantidas fora das UFs de opções disponíveis',()=>{
  const selected = Object.freeze([mg,es,sp]);
  assert.deepEqual(splitMunicipalities(selected,['ES']),{inside:[es],outside:[mg,sp]});
  assert.deepEqual(splitMunicipalities(selected,[]),{inside:selected,outside:[]});
  assert.equal(municipalitySelectionLabel([],['MG']),'Todos os municípios de MG');
  assert.equal(municipalitySelectionLabel([],['SP','MG']),'Todos os municípios das UFs');
  assert.equal(municipalitySelectionLabel(selected,['ES']),'1 no recorte · 2 fora das UFs');
  assert.equal(municipalitySelectionLabel([sp],['MG']),'0 no recorte · 1 fora das UFs');
  assert.equal(municipalitySelectionLabel([mg]),'Boa Esperança · MG');
});

// Render the actual chain from FilterPanel through FilterDetailView and
// FilterValueEditor. No map, server or timer is required for a UI selection.
const context=React.createContext(null);
const noop={default:()=>null};
const utils=await load('filters/filter-utils');
const domains=await load('filters/uf-domains');
const deps={
  react:{...React,useId:()=>'municipality-test',useDeferredValue:React.useDeferredValue??(value=>value)},
  '../../hooks/useKeplerState':{useKeplerState:()=>({layers:[]})},
  '../maono-map-shell/AddDataDockContext':{AddDataDockContext:context},
  '../maono-map-shell/sector-filters':sectors,
  '../maono-map-shell/territory-filters':territory,
  '../../maono-map-shell/territory-filters.ts':territory,
  '../../maono-map-shell/national.ts':await load('../maono-map-shell/national'),
  './filters/filter-groups.ts':await load('filters/filter-groups'),
  './filters/filter-utils.ts':utils,'./filter-utils.ts':utils,
  './filters/uf-domains.ts':domains,'./uf-domains.ts':domains,
  './useLibraryHistogram.ts':{useLibraryReader:()=>null, useLibraryHistogram:filter=>({source:'library',state:'error',bins:[],originalDomain:filter.domain})},
  '../NumericInput':{default:props=>React.createElement('input',props)},
  './FilterHistogram.tsx':{default:props=>React.createElement('figure',props)},
  './municipality-values.ts':values,'./filters/municipality-values.ts':values,
  './LayerPanelIcon.tsx':noop,'./PanelActionMenu.tsx':noop,'./SectorAreaEditor':noop,'./SectorTable.tsx':noop,
};
function component(file){
  const {outputText}=ts.transpileModule(readFileSync(new URL(file,panel),'utf8'),{
    fileName:file, compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React},
  });
  const exports={};
  compileFunction(outputText,['exports','require','React'])(exports,name=>deps[name],React);
  return exports;
}
deps['./MunicipalitySearch.tsx']=component('filters/MunicipalitySearch.tsx');
deps['./filters/FilterValueEditor.tsx']=component('filters/FilterValueEditor.tsx');
deps['./FilterDetailView.tsx']=component('FilterDetailView.tsx');
deps['./FilterRow.tsx']=component('FilterRow.tsx');
const FilterPanel=component('FilterPanel.tsx').default;
const text=node=>typeof node==='string' ? node : node.children.map(text).join('');
const ValueEditor=deps['./filters/FilterValueEditor.tsx'].default;
const population={fields:[{name:'populacao',min:0,max:10163}]};
test('A faixa acompanha as UFs sem escrever um limite estadual na definição do projeto', t=>{
  const changes=[];
  const show=(filter,activeUFs)=>React.createElement(ValueEditor,{filter,activeUFs,editable:true,onChange:next=>changes.push(next)});
  const rule=sectors.sectorRule(population,'populacao');
  const ui=renderer.create(show(rule,['MG']));
  t.after(()=>ui.unmount());
  const max=()=>ui.root.findAllByType('input')[1].props;
  const reset=()=>ui.root.findAllByType('button').find(b=>text(b)==='Limpar filtro').props;
  const graph=()=>ui.root.findByType('figure').props;
  assert.equal(max().maximum,2309);
  assert.equal(max().value,2309);
  assert.ok(reset().disabled);
  assert.deepEqual(graph().histogram.originalDomain,[0,2309]);
  ui.update(show(rule,['MG','SP']));
  assert.equal(max().value,4203);
  assert.equal(domains.scopedValueLabel(rule,['MG','SP']),'0 a 4.203');
  ui.update(show(rule,undefined));
  assert.equal(max().value,10163);
  assert.deepEqual(changes,[]);
  assert.deepEqual(rule.domain,[0,10163]);
  assert.deepEqual(sectors.activeRules([rule]),[]);
  const partial=sectors.sectorRule(population,'populacao',[100,3900]);
  ui.update(show(partial,['MG']));
  assert.deepEqual(graph().selectedRange,[100,2309]);
  assert.deepEqual(partial.value,[100,3900]);
  ui.update(show(partial,['SP']));
  assert.deepEqual(graph().selectedRange,[100,3900]);
  const outside=sectors.sectorRule(population,'populacao',[3000,4000]);
  ui.update(show(outside,['MG']));
  assert.match(text(ui.root),/fora das UFs/);
  assert.deepEqual(changes,[]);
  assert.equal(reset().disabled,false);
  reset().onClick();
  assert.deepEqual(changes,[[0,10163]]);
  assert.deepEqual(sectors.activeRules(sectors.editRules(population,[outside],outside.index,{value:changes[0]})),[]);
  assert.equal(domains.rangeInUFs({...rule,index:1},['MG']),null);
});

test('Situação territorial restringe as opções por UF e permite remover uma seleção incompatível', t=>{
  const changes=[];
  const filter=sectors.sectorRule({categories:{situacao:territory.situations}},'situacao',['Sem informação']);
  const show=activeUFs=>React.createElement(ValueEditor,{filter,activeUFs,editable:true,onChange:next=>changes.push(next)});
  const ui=renderer.create(show(['AC','RO']));
  t.after(()=>ui.unmount());
  const groups=()=>ui.root.findByProps({className:'maono-filter-category__options'});
  assert.equal(groups().findAllByType('input').length,2);
  assert.doesNotMatch(text(groups()),/Sem informação/);
  assert.match(text(ui.root),/Sem informação · fora das UFs/);
  ui.update(show(['AC','MG']));
  assert.equal(groups().findAllByType('input').length,3);
  assert.match(text(groups()),/Sem informação/);
  assert.deepEqual(changes,[]);
  ui.update(show(['AC']));
  ui.root.findAllByType('button').find(b=>text(b)==='Remover do filtro').props.onClick();
  assert.deepEqual(changes,[[]]);
  assert.deepEqual(domains.situationsInUFs({...filter,index:0},['AC']),territory.situations);
});
function editor(t,cities,uf) {
  let current=cities,scope=uf,ui;
  const changes=[];
  function render() {
    const city=sectors.sectorRule(metadata,'cd_mun',current);
    const rules=scope ? [city,sectors.sectorRule(metadata,'uf',scope.codes,scope.enabled)] : [city];
    const selection={mounted:true,view:{status:'updating'},controls:{area:{mode:'territory'},rules}};
    const props={editable:true,filters:rules,remoteId:city.dataId,
      datasets:[{id:city.dataId,label:'IBGE',fields:[]}],sidebarAccents:new Map(),
      onChangeValue(index,next){assert.equal(index,city.index);changes.push(next);current=next;render();}};
    const tree=React.createElement(context.Provider,{value:{selection}},React.createElement(FilterPanel,props));
    if(ui) ui.update(tree);
    else ui=renderer.create(tree);
  }
  render();
  t.after(()=>ui.unmount());
  ui.root.findByProps({className:'maono-filter-group__toggle'}).props.onClick();
  ui.root.findAllByProps({className:'maono-filter-row__open'})[0].props.onClick();
  const root=()=>ui.root.findByProps({className:'maono-filter-editor maono-municipality'});
  const search=()=>root().findByProps({type:'search'}).props;
  const results=()=>root().findByProps({'aria-label':'Municípios encontrados'});
  return {
    changes,get value(){return current;},get summary(){return text(root().findByProps({role:'status'}));},
    get matches(){return results().findAllByProps({type:'checkbox'}).map(node=>node.props.value);},
    get outside(){return root().findAllByProps({className:'maono-municipality__outside'}).map(text).join('');},
    setScope(next){scope=next;render();},
    type(value){search().onChange({target:{value}});},
    enter(){search().onKeyDown({key:'Enter',preventDefault(){}});},
    click(label){const button=root().findAllByType('button').find(node=>(node.props['aria-label']??text(node))===label);
      assert.ok(button,label);assert.ok(!button.props.disabled);button.props.onClick();},
  };
}

test('A edição atual chega ao editor durante a carga e reinicia a página ao trocar ou pausar a UF',t=>{
  const app=editor(t,[mg,es],{codes:['MG']});
  assert.match(app.summary,/853 municípios1 de 107/);
  app.click('Próxima');
  assert.match(app.summary,/2 de 107/);
  app.setScope({codes:['SP']});
  assert.match(app.summary,/645 municípios1 de 81/);
  assert.ok(app.matches.every(code=>code.startsWith('35')));
  app.setScope({codes:['SP','MG']});
  assert.match(app.summary,/1\.498 municípios1 de 188/);
  app.setScope({codes:['MG'],enabled:false});
  assert.match(app.summary,/5\.570 municípios1 de 697/);
  assert.equal(app.outside,'');
  for(const scope of [{codes:[]},undefined]) {
    app.setScope({codes:['DF']});
    assert.equal(app.summary,'1 município');
    app.setScope(scope);
    assert.match(app.summary,/5\.570 municípios1 de 697/);
  }
  assert.deepEqual(app.changes,[]);
  assert.deepEqual(app.value,[mg,es]);
});

test('A busca e Enter continuam no recorte sem apagar os municípios ocultos',t=>{
  const app=editor(t,[es,sp],{codes:['MG']});
  assert.match(app.outside,/2 fora das UFs selecionadas/);
  app.type(es);
  app.enter();
  assert.deepEqual(app.matches,[]);
  assert.equal(app.changes.length,0);
  app.type('boa esperanca');
  assert.deepEqual(app.matches,[mg]);
  app.enter();
  assert.deepEqual(app.value,[es,sp,mg]);
  app.click('Remover Boa Esperança · ES');
  assert.deepEqual([...app.value].sort(),[mg,sp]);
  assert.match(app.outside,/1 fora das UFs selecionadas/);
  app.setScope({codes:['MG','SP']});
  assert.equal(app.outside,'');
  assert.deepEqual([...app.value].sort(),[mg,sp]);
  app.click('Limpar seleção');
  assert.deepEqual(app.value,[]);
});

test('A revisão, as páginas e a remoção em lote separam as escolhas dentro e fora das UFs',t=>{
  const inside=domain.filter(code=>code.startsWith('31')).slice(0,5);
  const outside=domain.filter(code=>code.startsWith('35')).slice(0,7);
  const app=editor(t,[...inside,...outside],{codes:['MG']});
  app.click('+2 · Ver seleção');
  assert.equal(app.summary,'5 municípios');
  assert.deepEqual([...app.matches].sort(),inside);
  assert.match(app.outside,/7 fora das UFs selecionadas/);
  app.click('Ver próximos fora das UFs');
  assert.match(app.outside,/2 de 3/);
  assert.deepEqual([...app.matches].sort(),inside);
  app.click('Remover todos os municípios fora das UFs selecionadas');
  assert.deepEqual(app.value,inside);
  assert.equal(app.outside,'');
  app.click('Voltar à lista completa');
  assert.match(app.summary,/853 municípios1 de 107/);
});
