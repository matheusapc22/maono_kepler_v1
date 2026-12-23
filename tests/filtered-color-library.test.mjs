// node --experimental-strip-types --test tests/filtered-color-library.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { DatasetType, RemoteTileFormat } from '@kepler.gl/constants';
import { LayerClasses } from '@kepler.gl/layers';
import { colorView, MISSING_COLOR } from '../src/pages/Kepler/engine-adapter/color-classes.ts';
import { bindLibraryColorSelection } from '../src/pages/Kepler/engine-adapter/library-color-source.ts';
import { reconcileFilteredColors } from '../src/pages/Kepler/reducers/filtered-color-domains.ts';

const colors = ['#123456', '#185983', '#308481', '#76B447', '#F8CE51'];
const rgb = hex => [...Buffer.from(hex.slice(1), 'hex')];
const negative = {min: -9, max: -1, cuts: [-8, -6, -5, -2], counts: [2, 2, 2, 2, 2]};
const constant = {min: 0, max: 0, cuts: [], counts: [8]};

// As fontes não entregam linhas ao editor. O domínio do filtro é o da
// publicação, e as observações desenhadas em um tile são apenas uma parte.
function table(id) {
  return {
    id, type: DatasetType.VECTOR_TILE,
    fields: [{name:'Saldo', id:'Saldo', type:'real', fieldIdx:0, filterProps:{domain:[-1000,1000]}}],
    metadata: {remoteTileFormat:RemoteTileFormat.MVT, minZoom:0, maxZoom:18, tilesetDataUrl:''},
  };
}
function source(id, stats, state='ready', field='Saldo') {
  return bindLibraryColorSelection(table(id), {
    datasetId:id, state,
    fields:new Map([[field, {stats, title:'Saldo de '+id, unit:id==='Caixa' ? 'R$' : 't'}]]),
  });
}
function stateFor(...tables) {
  const datasets=Object.fromEntries(tables.map(t=>[t.id,t]));
  const layers=tables.map(({id,fields})=>{
    const layer=new LayerClasses.vectorTile({id:'mapa-'+id, label:id, dataId:id});
    layer.updateLayerConfig({colorField:fields[0], colorScale:id==='Caixa' ? 'quantile' : 'quantize'});
    layer.updateLayerVisConfig({filled:true,dynamicColor:false,
      colorRange:{name:'Teste', type:'sequential', category:'Custom', colors:[...colors]}});
    layer.updateLayerDomain(datasets);
    return layer;
  });
  const layerData=layers.map(layer=>layer.formatLayerData(datasets,undefined,{}));
  return {visState:{datasets,layers,layerData,filters:[],animationConfig:{}}};
}
function replace(state, next) {
  const vis=state.visState;
  const datasets={...vis.datasets,[next.id]:next};
  return reconcileFilteredColors({visState:{...vis,datasets}},state);
}
const view=(state,i=0)=>colorView(state.visState.layers[i].config.colorDomain);
function paint(state,i,Saldo) {
  const data=state.visState.layerData[i];
  const fill=data.getFillColorByZoom ? data.getFillColor(12) : data.getFillColor;
  return fill({type:'Feature',properties:{Saldo}}).slice(0,3);
}

test('Duas fontes vetoriais com Saldo usam estatísticas, unidades e cores independentes',()=>{
  const raw=stateFor(source('Caixa',negative),source('Estoque',{...negative,min:-10,max:10}));
  const state=reconcileFilteredColors(raw);
  const a=view(state).legend, b=view(state,1).legend;
  assert.deepEqual([a.field,a.title,a.unit,a.method],['Saldo','Saldo de Caixa','R$','quintile']);
  assert.deepEqual([b.field,b.title,b.unit,b.method],['Saldo','Saldo de Estoque','t','equal']);
  assert.deepEqual(a.bins.map(v=>v.lo),[-9,-8,-6,-5,-2]);
  assert.deepEqual(a.bins.map(v=>v.count),negative.counts);
  assert.deepEqual(b.bins.map(v=>v.lo),[-10,-6,-2,2,6]);
  for (const [i,legend] of [a,b].entries()) {
    legend.bins.forEach((bin,j)=>assert.deepEqual(paint(state,i,bin.lo),rgb(colors[j])));
    assert.deepEqual(paint(state,i,legend.max),rgb(colors.at(-1)));
    assert.deepEqual(paint(state,i,null),rgb(MISSING_COLOR));
  }
  assert.notDeepEqual(paint(state,0,-2),paint(state,1,-2));
  assert.deepEqual(raw.visState.datasets.Caixa.fields[0].filterProps.domain,[-1000,1000]);
  assert.equal(view(raw),undefined);
  assert.equal(reconcileFilteredColors(state),state);
});

test('Carregamento, erro, campo ausente e recorte vazio descartam a escala anterior de uma só fonte',()=>{
  const initial=reconcileFilteredColors(stateFor(source('Caixa',negative),source('Estoque',constant)));
  let state=initial;
  for (const [next,expected] of [
    [source('Caixa',negative,'loading'),/Aguardando/],
    [source('Caixa',negative,'error'),/indisponível/],
    [source('Caixa',negative,'ready','Outro'),/indisponível/],
    [source('Caixa',null),/Nenhum valor válido/],
  ]) {
    const old=state;
    state=replace(old,next);
    assert.notEqual(view(state),view(old));
    assert.match(view(state).message,expected);
    assert.equal(view(state).legend,undefined);
    assert.deepEqual(state.visState.layers[0].config.colorDomain,[]);
    assert.deepEqual(paint(state,0,-2),rgb(MISSING_COLOR));
    assert.equal(view(state,1),view(initial,1));
    assert.equal(state.visState.layerData[1],initial.visState.layerData[1]);
  }
  const now=replace(state,source('Caixa',constant));
  for (const i of [0,1]) {
    const bins=view(now,i).legend.bins;
    assert.deepEqual(bins.map(b=>[b.lo,b.hi,b.color]),[[0,0,colors[2]]]);
    assert.deepEqual(paint(now,i,0),rgb(colors[2]));
  }
  assert.equal(view(now).legend.bins[0].count,8);
  assert.equal(view(initial).legend.min,-9);
  assert.deepEqual(paint(initial,0,-2),rgb(colors[4]));
});

test('Vínculo pertence à instância da tabela e copia as estatísticas autorizadas',()=>{
  const stats=structuredClone(negative);
  const fields=new Map([['Saldo',{stats}]]);
  const selection={datasetId:'Caixa',state:'ready',fields};
  const item=table('Caixa');
  assert.equal(bindLibraryColorSelection(item,selection),item);
  assert.throws(()=>bindLibraryColorSelection(item,selection),/MAONO_COLOR_SOURCE/);
  assert.throws(()=>bindLibraryColorSelection(table('Outra'),selection),/MAONO_COLOR_SOURCE/);
  const raw=stateFor(structuredClone(item));
  assert.equal(reconcileFilteredColors(raw),raw);
  fields.clear();
  stats.min=-100;
  stats.cuts[0]=-50;
  stats.counts[0]=42;
  const legend=view(reconcileFilteredColors(stateFor(item))).legend;
  assert.equal(legend.min,-9);
  assert.deepEqual(legend.bins.slice(1).map(b=>b.lo),negative.cuts);
  assert.deepEqual(legend.bins.map(b=>b.count),negative.counts);
});

test('A Biblioteca rejeita resumos inconsistentes antes de expor o domínio',()=>{
  for (const patch of [
    {min:NaN}, {max:Infinity}, {min:1}, {cuts:[-9,-6,-5,-2]},
    {cuts:[-8,-6,-6,-2]}, {cuts:[-8,-5,-6,-2]}, {cuts:[-8,-6,-5,0]},
    {cuts:[-8,-7,-6,-5,-2],counts:[1,1,1,1,1,1]},
    {counts:[2,2]}, {counts:[2,2,0,2,2]}, {counts:[2,2,1.5,2,2]},
  ]) assert.throws(()=>source('Caixa',{...negative,...patch}),/MAONO_COLOR_STATS/);
});
