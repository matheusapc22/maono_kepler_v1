// node --experimental-strip-types --test tests/filtered-color-layers.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { LayerClasses } from '@kepler.gl/layers';
import { processGeojson, processRowObject } from '@kepler.gl/processors';
import { assignGpuChannel, copyTableAndUpdate, KeplerTable } from '@kepler.gl/table';
import { getDefaultFilter } from '@kepler.gl/utils';

import { colorView } from '../src/pages/Kepler/engine-adapter/color-classes.ts';
import { reconcileFilteredColors } from '../src/pages/Kepler/reducers/filtered-color-domains.ts';

const id = 'municipios';
const fill = ['#193D73', '#28648A', '#388994', '#4CAF89', '#89D565'];
const line = ['#6B114A', '#9A2149', '#C63746', '#E66B51', '#FFA061'];
const rows = [-500, 10, 11, 11, 13, 14, 20, 23, 42, 60, 60, 1200, 35, 59].map((valor, i) => ({
  lng: -45 + i / 100, lat: -21, regiao: i < 12 ? 'Norte' : 'Sul', valor, saldo: (40 - valor) / 8,
}));
const rgb = color => color.slice(1).match(/../g).map(hex => parseInt(hex, 16));
const palette = colors => ({ name: 'Teste', type: 'sequential', category: 'Custom', colors: [...colors] });

function dataFor(type) {
  if (type === 'point') return processRowObject(structuredClone(rows));
  return processGeojson({
    type: 'FeatureCollection',
    features: rows.map(({ lng: x, lat: y, ...properties }) => ({
      type: 'Feature', properties,
      geometry: { type: 'Polygon', coordinates: [[
        [x, y], [x + .005, y], [x + .005, y + .005], [x, y + .005], [x, y],
      ]] },
    })),
  });
}

function nativeFilter(table, name, value) {
  const filter = {
    ...getDefaultFilter({ dataId: id }), ...table.getColumnFilterProps(name),
    id: 'filtro-' + name, name: [name], fieldIdx: [table.fields.findIndex(f => f.name === name)],
    value, enabled: true,
  };
  return filter.gpu ? assignGpuChannel(filter, []) : filter;
}

async function makeState(type, { method = 'quantize', range = [10, 60], region = 'Norte' } = {}) {
  const table = new KeplerTable({ info: { id }, color: [30, 120, 200] });
  await table.importData({ data: dataFor(type) });
  const filters = [nativeFilter(table, 'valor', range), nativeFilter(table, 'regiao', [region])];
  assert.equal(filters[0].gpu, true);
  assert.equal(filters[1].type, 'multiSelect');
  const column = name => ({ value: name, fieldIdx: table.fields.findIndex(f => f.name === name) });
  const columns = type === 'point' ? { lng: column('lng'), lat: column('lat') } : { geojson: column('_geojson') };
  const layer = new LayerClasses[type]({ id: type + '-real', dataId: id, columns });
  const datasets = { [id]: table };
  table.filterTable(filters, [layer]);
  layer.updateLayerConfig({
    colorField: table.fields.find(f => f.name === 'valor'), colorScale: method,
    strokeColorField: table.fields.find(f => f.name === 'saldo'), strokeColorScale: 'quantile',
  });
  layer.updateLayerVisConfig({
    filled: true, [type === 'point' ? 'outline' : 'stroked']: true,
    colorRange: palette(fill), strokeColorRange: palette(line),
  });
  layer.updateLayerDomain(datasets);
  const data = layer.formatLayerData(datasets, undefined, {});
  return { visState: { datasets, filters, layers: [layer], layerData: [data], animationConfig: {} } };
}

function copyLayer(layer) {
  return Object.assign(Object.create(Object.getPrototypeOf(layer)), layer, { config: { ...layer.config } });
}

function refilter(state, range, region) {
  const vis = state.visState;
  const filters = [{ ...vis.filters[0], value: range }, { ...vis.filters[1], value: [region] }];
  const table = copyTableAndUpdate(vis.datasets[id]);
  const datasets = { [id]: table };
  const layer = copyLayer(vis.layers[0]);
  table.filterTable(filters, [layer]);
  layer.updateLayerDomain(datasets, true);
  const nextData = layer.formatLayerData(datasets, vis.layerData[0], vis.animationConfig);
  const visState = { ...vis, filters, datasets, layers: [layer], layerData: [nextData] };
  return reconcileFilteredColors({ visState }, state);
}

// Use the native Deck accessors and GPU thresholds. The CPU index still
// includes the two outliers of the selected category.
function visible({ visState: { layerData: [data], datasets } }) {
  const limits = datasets[id].gpuFilter.filterRange;
  return data.data.filter(item => data.getFilterValue(item).every((v, channel) =>
    v >= limits[channel][0] && v <= limits[channel][1]));
}
const rowFor = item => rows[item.index ?? item.properties.index];
const view = (state, channel = 'color') => colorView(state.visState.layers[0].config[channel + 'Domain']);

function check(state, channel, field, method, paletteColors, boundaries) {
  const { legend } = view(state, channel);
  const items = visible(state);
  const accessor = state.visState.layerData[0][channel === 'color' ? 'getFillColor' : 'getLineColor'];
  assert.equal(legend.field, field);
  assert.equal(legend.method, method);
  assert.equal(legend.min, boundaries[0]);
  assert.equal(legend.max, boundaries.at(-1));
  assert.match(legend.scopeLabel, new RegExp('^' + items.length + ' registro'));
  assert.deepEqual(legend.bins.map(bin => bin.color), paletteColors);
  assert.deepEqual(legend.bins.map(bin => bin.lo), boundaries.slice(0, -1));
  assert.deepEqual(legend.bins.map(bin => bin.hi), boundaries.slice(1));
  for (const [index, bin] of legend.bins.entries()) {
    assert.ok(bin.label.length);
    const members = items.filter(item => {
      const v = rowFor(item)[field];
      return v >= bin.lo && (v < bin.hi || (index === legend.bins.length - 1 && v === bin.hi));
    });
    if (method === 'quintile') assert.equal(bin.count, members.length);
    for (const item of members) {
      assert.deepEqual(accessor(item).slice(0, 3), rgb(bin.color), field + ' = ' + rowFor(item)[field]);
    }
  }
}

for (const type of ['point', 'geojson']) {
  test(type + ' aplica faixa GPU própria e categoria à legenda e à cor do preenchimento e contorno', async () => {
    const raw = await makeState(type);
    const state = reconcileFilteredColors(raw);
    assert.equal(raw.visState.datasets[id].filteredIndex.length, 12);
    assert.deepEqual(visible(state).map(item => rowFor(item).valor), [10, 11, 11, 13, 14, 20, 23, 42, 60, 60]);
    check(state, 'color', 'valor', 'equal', fill, [10, 20, 30, 40, 50, 60]);
    // The lower quintile is tied at the minimum, leaving four distinct classes.
    check(state, 'strokeColor', 'saldo', 'quintile', [line[0], line[1], line[3], line[4]], [-2.5, 2.125, 3.25, 3.625, 3.75]);
    assert.equal(state.visState.filters, raw.visState.filters);
    assert.deepEqual(raw.visState.filters[0].domain, [-500, 1200]);
    assert.equal(state.visState.layerData[0].data, raw.visState.layerData[0].data);
    assert.equal(state.visState.layerData[0].getFilterValue, raw.visState.layerData[0].getFilterValue);
    assert.equal(view(raw), undefined);
    assert.equal(reconcileFilteredColors(state), state);
  });

  test(type + ' mantém os empates nos quintis e a legenda acompanha a nova paleta', async () => {
    const state = reconcileFilteredColors(await makeState(type, { method: 'quantile' }));
    const cuts = [10, 11, 13, 20, 42, 60];
    check(state, 'color', 'valor', 'quintile', fill, cuts);
    assert.deepEqual(view(state).legend.bins.map(bin => bin.count), [1, 2, 2, 2, 3]);
    const next = copyLayer(state.visState.layers[0]);
    next.updateLayerVisConfig({ colorRange: palette(line) });
    const changed = reconcileFilteredColors({ visState: { ...state.visState, layers: [next] } }, state);
    check(changed, 'color', 'valor', 'quintile', line, cuts);
    check(state, 'color', 'valor', 'quintile', fill, cuts);
    assert.notEqual(view(changed), view(state));
    assert.equal(view(changed, 'strokeColor'), view(state, 'strokeColor'));
  });

  test(type + ' recalcula os quintis ao mudar a região e ao reaplicar a faixa no mesmo conjunto', async () => {
    const north = reconcileFilteredColors(await makeState(type, { method: 'quantile' }));
    const south = refilter(north, [10, 60], 'Sul');
    assert.equal(south.visState.datasets[id].dataContainer, north.visState.datasets[id].dataContainer);
    assert.deepEqual(visible(south).map(item => rowFor(item).valor), [35, 59]);
    check(south, 'color', 'valor', 'quintile', [fill[0], fill[4]], [35, 59, 59]);
    const one = refilter(south, [35, 40], 'Sul');
    assert.deepEqual(visible(one).map(item => rowFor(item).valor), [35]);
    check(one, 'color', 'valor', 'quintile', [fill[2]], [35, 35]);
    const restored = refilter(one, [10, 60], 'Norte');
    check(restored, 'color', 'valor', 'quintile', fill, [10, 11, 13, 20, 42, 60]);
    assert.deepEqual(view(restored), view(north));
    assert.equal(view(south).legend.max, 59);
  });
}

test('Uma faixa constante tem uma cor e uma seleção sem registros não reaproveita a legenda', async () => {
  const raw = await makeState('point', { range: [60, 60] });
  const state = reconcileFilteredColors(raw);
  assert.equal(visible(state).length, 2);
  check(state, 'color', 'valor', 'equal', [fill[2]], [60, 60]);
  const empty = refilter(state, [60, 60], 'Sul');
  assert.equal(visible(empty).length, 0);
  for (const channel of ['color', 'strokeColor']) {
    assert.equal(view(empty, channel).legend, undefined);
    assert.match(view(empty, channel).message, /nenhum/i);
  }
  assert.equal(view(state).legend.min, 60);
});
