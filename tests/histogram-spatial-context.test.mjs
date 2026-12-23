// node --experimental-strip-types --test tests/histogram-spatial-context.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { LayerClasses } from '@kepler.gl/layers';
import { processRowObject } from '@kepler.gl/processors';
import { KeplerTable, assignGpuChannel } from '@kepler.gl/table';
import { generatePolygonFilter, getDefaultFilter } from '@kepler.gl/utils';
import { createDatasetTableReader } from '../src/pages/Kepler/engine-adapter/dataset-table-reader.ts';
import { buildSmartFilterHistogram } from '../src/pages/Kepler/engine-adapter/filter-histogram-engine.ts';
import {
  compileOtherDatasetFilters, rowPassesHistogramRules,
} from '../src/pages/Kepler/engine-adapter/filter-rule-evaluator.ts';

const id = 'municipios';
const own = {
  dataId: [id], id: 'renda', type: 'range', name: ['renda'], value: [20, 30], domain: [10, 60],
  bins: [{ start: 10, end: 60, count: 6 }],
};
async function table() {
  const dataset = new KeplerTable({ info: { id }, color: [34, 149, 184] });
  const rows = [
    [1, 1, 7, 1, 10, 'A', false, 1],
    [2.5, 2.5, 1, 1, 20, 'B', false, null],
    [4, 4, 1, 1, 30, 'A', true, 2],
    [0, 3, 1, 1, 40, 'B', true, 2],
    [8, 2, 1, 1, 50, 'A', false, 1],
    [9, 9, 1, 1, 60, 'B', true, 2],
  ].map(([lng, lat, lng2, lat2, renda, grupo, ativo, nota]) =>
    ({ lng, lat, lng2, lat2, renda, grupo, ativo, nota }));
  await dataset.importData({ data: processRowObject(rows) });
  return dataset;
}

function points(layerId, offset = 0, dataId = id) {
  return new LayerClasses.point({
    id: layerId, dataId, label: 'Localização de ' + layerId,
    columns: {
      lng: { value: offset ? 'lng2' : 'lng', fieldIdx: offset },
      lat: { value: offset ? 'lat2' : 'lat', fieldIdx: offset + 1 },
    },
  });
}

function square(x, y, width) {
  return [[x, y], [x + width, y], [x + width, y + width], [x, y + width], [x, y]];
}
function area(layers, coordinates = [square(0, 0, 5), square(2, 2, 1).reverse()]) {
  return generatePolygonFilter(layers, {
    id: 'area', type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates },
  });
}

function evaluate(dataset, filters, layers = []) {
  const reader = createDatasetTableReader(dataset);
  const compiled = compileOtherDatasetFilters([own, ...filters], id, 0, reader, { dataset, layers });
  const matches = reader.allIndexes.filter(index => rowPassesHistogramRules(reader, index, compiled.rules));
  return { ...compiled, matches };
}
function plot(dataset, filters, layers) {
  const visState = { filters: [own, ...filters], datasets: { [id]: dataset }, layers };
  return buildSmartFilterHistogram({ demo: { keplerGl: { map: { visState } } } }, 0);
}

test('Polígono real do Kepler respeita buraco e borda e ignora somente a faixa editada', async () => {
  const dataset = await table();
  const layers = [points('origem')];
  const filter = area(layers);
  dataset.filterTable([filter], layers);
  const before = dataset.filteredIndex;
  assert.deepEqual(before, [0, 2]);
  const result = evaluate(dataset, [filter], layers);
  assert.equal(result.unsupported, false);
  assert.equal(result.cacheable, false);
  assert.deepEqual(result.matches, before);
  const chart = plot(dataset, [filter], layers);
  assert.equal(chart.observedCount, 2);
  assert.deepEqual(chart.observedDomain, [10, 30]);
  assert.equal(dataset.filteredIndex, before);
  assert.deepEqual(own.value, [20, 30]);
});

test('A mesma tabela reage à edição ou pausa da geometria e à troca de colunas da camada', async () => {
  const dataset = await table();
  const layers = [points('origem')];
  const first = area(layers);
  assert.deepEqual(plot(dataset, [first], layers).observedDomain, [10, 30]);
  const moved = { ...first, value: area(layers, [square(7, 1, 4)]).value };
  assert.deepEqual(plot(dataset, [moved], layers).observedDomain, [50, 50]);
  assert.equal(plot(dataset, [first], [points('origem', 2)]).observedCount, 5);
  assert.equal(plot(dataset, [{ ...first, enabled: false }], layers).observedCount, 6);
});

test('Polígono multibase intersecta as camadas locais e respeita o campo sincronizado da segunda base', async () => {
  const dataset = await table();
  const layers = [points('externa', 0, 'outra'), points('origem'), points('destino', 2)];
  const filter = area(layers);
  dataset.filterTable([filter], layers);
  const category = {
    type: 'multiSelect', value: ['A'], dataId: ['outra', id], name: ['setor', 'grupo'], fieldIdx: [2, 5],
  };
  const result = evaluate(dataset, [filter, category], layers);
  assert.deepEqual(dataset.filteredIndex, [2]);
  assert.deepEqual(result.matches, [2]);
  assert.equal(result.unsupported, false);
  assert.deepEqual(evaluate(dataset, [category]).matches, [0, 2, 4]);
  assert.deepEqual(evaluate(dataset, [{ ...category, fieldIdx: undefined }]).matches, [0, 2, 4]);
  assert.deepEqual(evaluate(dataset, [filter, { ...category, value: ['B'] }], layers).matches, []);
});

test('Filtro GPU com intervalo completo ainda rejeita células nulas como o mapa', async () => {
  const dataset = await table();
  const gpu = assignGpuChannel({
    ...getDefaultFilter({ dataId: id }), ...dataset.getColumnFilterProps('nota'),
    id: 'nota', name: ['nota'], fieldIdx: [7], enabled: true,
  }, []);
  assert.equal(gpu.gpu, true);
  assert.deepEqual(gpu.value, gpu.domain);
  dataset.filterTable([gpu], []);
  const at = dataset.gpuFilter.filterValueAccessor(dataset.dataContainer)();
  const expected = dataset.filteredIndex.filter(index => at({ index }).every((value, channel) => {
    const [low, high] = dataset.gpuFilter.filterRange[channel];
    return value >= low && value <= high;
  }));
  assert.deepEqual(expected, [0, 2, 3, 4, 5]);
  assert.deepEqual(evaluate(dataset, [gpu]).matches, expected);
  assert.deepEqual(evaluate(dataset, [{ ...gpu, enabled: false }]).matches, dataset.allIndexes);
});

test('Valores vazios, intervalo neutro, regra pausada e filtro de outra base não restringem as linhas', async () => {
  const dataset = await table();
  const filters = [
    { dataId: [id], type: 'multiSelect', name: ['grupo'], value: [] },
    { dataId: [id], type: 'range', name: ['nota'], value: [1, 2], domain: [1, 2] },
    { dataId: [id], type: 'range', name: ['nota'], value: [] },
    { dataId: [id], type: 'polygon', enabled: false },
    { dataId: ['outra'], type: 'desconhecido' },
    { dataId: [id], type: null },
  ];
  const result = evaluate(dataset, filters);
  assert.deepEqual(result.matches, dataset.allIndexes);
  assert.equal(result.rules.length, 0);
  assert.equal(result.cacheable, true);
  assert.equal(result.unsupported, false);
  const select = { dataId: [id], type: 'select', name: ['ativo'], value: false };
  assert.deepEqual(evaluate(dataset, [select]).matches, [0, 1, 4]);
  assert.notEqual(evaluate(dataset, [select]).signature, evaluate(dataset, [{ ...select, value: true }]).signature);
});

test('Categorias mantêm o tipo e o filtro temporal respeita os valores convertidos pelo Kepler', () => {
  const dataset = {
    fields: [{ name: 'data', filterProps: { mappedValue: [1000, 2000, 3000] } }, { name: 'código' }],
    allData: [['D1', 2], ['D2', '2'], ['D3', '2']],
  };
  const filters = [
    { dataId: [id], type: 'multiSelect', name: ['código'], value: ['2'] },
    { dataId: [id], type: 'timeRange', name: ['data'], value: [1000, 2000] },
  ];
  assert.deepEqual(evaluate(dataset, filters).matches, [1]);
  assert.deepEqual(evaluate(dataset, [filters[0]]).matches, [1, 2]);
});

test('Filtros incompatíveis e falhas do acessor nativo nunca resultam em contexto parcial ou global silencioso', async () => {
  const dataset = await table();
  const layer = points('origem');
  const filter = area([layer]);
  for (const active of [
    { dataId: [id], type: 'futuro', value: 'A' },
    { dataId: [id], type: 'multiSelect', name: ['ausente'], value: ['A'] },
    filter,
  ]) {
    assert.equal(evaluate(dataset, [active]).unsupported, true);
    assert.equal(plot(dataset, [active], []).quality, 'fallback');
  }
  const getPosition = layer.getPositionAccessor;
  layer.getPositionAccessor = container => {
    const original = getPosition(container);
    return row => {
      if (row.index === 3) throw new Error('acessor indisponível');
      return original(row);
    };
  };
  assert.equal(evaluate(dataset, [filter], [layer]).unsupported, true);
  assert.equal(plot(dataset, [filter], [layer]).quality, 'fallback');
});
